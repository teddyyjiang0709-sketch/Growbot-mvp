// 每日 23:59 cron 主入口（Vercel Cron 调用）
//
// 严格按用户产品规则编排：
//   1) 拉板块快照（Tushare 申万一级 + 东财兜底）→ 写全局缓存（cache:sectors:latest）
//   2) 拉一次大盘指数 + 当前可用的 swL1（避免每个用户重复抓）
//   3) 遍历所有用户 uid：
//        a) 读 profile / positions / kolOpinions
//        b) 对每个 position 刷新 currentNav（T-1 最新净值）
//        c) 调 buildBriefForUid → LLM 生成 → 写库
//   4) 返回耗时 / 用户数 / 失败数
//
// 路径：
//   GET  /api/cron/daily         → 读"上次 cron 执行报告"（用于 healthcheck）
//   GET  /api/cron/daily?run=1   → 真正触发（cron 走这条，需 Authorization: Bearer $CRON_SECRET）
//   POST /api/cron/daily         → 等同 ?run=1（手动触发，同样需 secret）
//
// 安全：生产环境必须带 secret；本地 dev 跳过

import { NextResponse } from "next/server";
import { getMarketSnapshot } from "@/lib/providers/marketProvider";
import { fetchTushareSWL1Snapshots, getTushareFillStatus, isTushareEnabled } from "@/lib/scrapers/tushare";
import { getFundQuote } from "@/lib/providers/fundProvider";
import { store, type StoreData, type FundPosition } from "@/lib/store";
import { buildBriefForUid, type SharedMarketData } from "@/lib/briefBuilder";
import { getGlobal, setGlobal } from "@/lib/globalCache";
import { lastCompletedTradingDay } from "@/lib/tradingCalendar";

export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Vercel 函数最长执行时间：30 用户 × 15s LLM ≈ 7.5 分钟，留 buffer */
export const maxDuration = 600;

const REPORT_KEY = "cron:daily:lastReport";

interface RunReport {
  startedAt: string;
  finishedAt: string;
  dataAsOf: string;
  durationMs: number;
  userCount: number;
  briefsGenerated: number;
  briefsReused: number;
  briefsFailed: number;
  navsRefreshed: number;
  errors: string[];
}

function authorized(req: Request): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  const auth = req.headers.get("authorization") ?? "";
  return !!process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
}

/**
 * 刷新单个 position 的 currentNav + previousNav。
 *
 * ⚠ 重要：**previousNav 必须来自 fundProvider 返回的 q.previousNav**（即 pingzhongdata
 *   T-2 真实收盘净值），而不能用本地存的"旧 currentNav"——后者也是 T-1，会导致
 *   `今日涨跌 = currentNav - previousNav = 0`，UI 显示"今日盈亏 0"的 bug。
 *
 * 不抛异常，失败时保留旧值。
 */
async function refreshOnePosition(p: FundPosition): Promise<{ updated: boolean; pos: FundPosition }> {
  try {
    const q = await getFundQuote(p.code);
    if (q && Number.isFinite(q.nav) && q.nav > 0) {
      return {
        updated: true,
        pos: {
          ...p,
          name: p.name || q.name,
          // 真实 T-2 净值（fundProvider 已经从 pingzhongdata 序列里挑好）；
          // q.previousNav 为空时降级到旧值，至少不破坏数据
          previousNav: q.previousNav && q.previousNav > 0 ? q.previousNav : p.previousNav,
          currentNav: q.nav,
          navDate: q.date || p.navDate,
          updatedAt: new Date().toISOString(),
        },
      };
    }
  } catch (e) {
    console.warn(`[cron] 刷新基金 ${p.code} 净值失败:`, (e as Error).message);
  }
  return { updated: false, pos: p };
}

/**
 * 等待 Tushare sw_daily 后台填充到至少 N 个行业（sw_daily 是 10 次/分钟硬限，
 * 31 个完整填充需要约 3.6 分钟）。
 *
 * 在 cron 触发后立即开始填，每 10s 轮询一次，超时返回当前状态。
 * 保证简报里"板块分析"用的是申万一级 31 行业，而不是兜底的东财概念板块（防水材料/肉鸡养殖等）。
 */
async function waitTushareReady(minCount = 29, maxWaitMs = 5 * 60 * 1000): Promise<void> {
  if (!isTushareEnabled()) return;
  // 启动后台填充（cache-first 函数，第一次调用触发 ensureBackgroundFill）
  await fetchTushareSWL1Snapshots();
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const s = getTushareFillStatus();
    if (s.cached >= minCount) {
      console.log(`[cron] Tushare 就绪：${s.cached}/${s.total} 行业已填充`);
      return;
    }
    if (!s.filling && s.cached < minCount) {
      // 填充已停但未到 minCount，可能限流或失败，再触发一次
      console.warn(`[cron] Tushare 填充已停但仅有 ${s.cached}/${s.total}，重新触发`);
      await fetchTushareSWL1Snapshots();
    }
    await new Promise((r) => setTimeout(r, 10_000));
  }
  const final = getTushareFillStatus();
  console.warn(`[cron] Tushare 等待超时（${maxWaitMs / 1000}s），仅有 ${final.cached}/${final.total}，继续`);
}

async function runDailyCron(): Promise<RunReport> {
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  const report: RunReport = {
    startedAt,
    finishedAt: "",
    dataAsOf: lastCompletedTradingDay(),
    durationMs: 0,
    userCount: 0,
    briefsGenerated: 0,
    briefsReused: 0,
    briefsFailed: 0,
    navsRefreshed: 0,
    errors: [],
  };

  // ---- 步骤 1a：等 Tushare 申万一级缓存填满（≥29/31 即可）----
  // 不等就 fallback 到东财概念板块（防水材料/肉鸡养殖等），与 dashboard 板块卡不同源
  await waitTushareReady(29);

  // ---- 步骤 1b：拉共享数据（所有用户复用） ----
  const [marketRes, swL1Res] = await Promise.allSettled([
    getMarketSnapshot(true),
    isTushareEnabled() ? fetchTushareSWL1Snapshots() : Promise.resolve([]),
  ]);
  const market = marketRes.status === "fulfilled" ? marketRes.value : null;
  const swL1 = swL1Res.status === "fulfilled" ? swL1Res.value : [];
  if (marketRes.status === "rejected") report.errors.push(`market: ${(marketRes.reason as Error).message}`);
  if (swL1Res.status === "rejected") report.errors.push(`tushare: ${(swL1Res.reason as Error).message}`);

  const shared: SharedMarketData = {
    indices: market?.indices ?? [],
    swL1,
    emSectors: (market?.sectors ?? []).map((s) => ({ name: s.name, changePct: s.changePct, peTtm: s.peTtm })),
    marketSource: market?.source ?? "unknown",
  };
  if (swL1.length > 0) report.dataAsOf = swL1[0].asOf;

  // ---- 步骤 2：遍历用户 ----
  const uids = await store.listAllUids();
  report.userCount = uids.length;

  for (const uid of uids) {
    try {
      // 2a) 读 store
      const data: StoreData = await store.readByUid(uid);
      if (!data.userProfile) continue; // 未完成 onboarding

      // 2b) 刷新该用户每个 position 的最新净值（顺序跑，避免对东财同时打太多）
      if (data.positions.length > 0) {
        const newPositions: FundPosition[] = [];
        for (const p of data.positions) {
          const r = await refreshOnePosition(p);
          if (r.updated) report.navsRefreshed++;
          newPositions.push(r.pos);
        }
        data.positions = newPositions;
        await store.writeByUid(uid, data);
      }

      // 2c) 跑 brief（强制重生，把昨天的覆盖掉）
      const result = await buildBriefForUid(uid, shared, { force: true });
      if (!result) continue;
      if (result.reusedExisting) {
        report.briefsReused++;
      } else {
        await store.addBriefForUid(uid, result.brief);
        report.briefsGenerated++;
      }
    } catch (e) {
      report.briefsFailed++;
      report.errors.push(`uid=${uid.slice(0, 8)}: ${(e as Error).message}`);
    }
  }

  report.finishedAt = new Date().toISOString();
  report.durationMs = Date.now() - t0;
  await setGlobal(REPORT_KEY, report);
  console.log(`[cron/daily] 完成: ${report.userCount} 用户, brief=${report.briefsGenerated} 新生成 / ${report.briefsReused} 复用 / ${report.briefsFailed} 失败, nav=${report.navsRefreshed} 刷新, 耗时 ${report.durationMs}ms`);
  return report;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const run = url.searchParams.get("run");
  if (run) {
    if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    return NextResponse.json(await runDailyCron());
  }
  // 默认：返回最近一次 cron 报告（运维查看用）
  const entry = await getGlobal<RunReport>(REPORT_KEY);
  return NextResponse.json(entry?.payload ?? { error: "尚未执行过 cron" });
}

export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await runDailyCron());
}
