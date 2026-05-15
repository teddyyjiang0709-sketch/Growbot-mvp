// 板块快照预查询 + 存储端点
// - GET（默认）：读 cache:sectors:latest（亚秒级返回）；冷启时现场构建一次
// - GET ?refresh=1：强制重新抓取并写 cache —— Vercel Cron 每天 23:59 走这条
// - POST：等同 ?refresh=1（兼容手动 curl 触发）
//
// 设计目标（来自 PM 反馈）：
//   - 板块数据每天只更新一次（盘后），无需实时查
//   - 用户访问时直接读 KV / 本地文件 cache，<50ms 返回
//   - 真正的"重活"由 cron 在 23:59 触发一次（vercel.json 配置）
//
// 安全（仅 refresh 路径生效）：
//   - 生产环境 refresh 必须带 Authorization: Bearer ${CRON_SECRET}
//     Vercel Cron 会自动注入该 header（CRON_SECRET 必须在 Project Settings 配好）
//   - 本地 dev 不校验（NODE_ENV !== 'production' 跳过）
import { NextResponse } from "next/server";
import { getMarketSnapshot, fetchEastmoneySectorFlow } from "@/lib/providers/marketProvider";
import { getIndustryHeatMap } from "@/lib/providers/industryProvider";
import { getSentimentSignals } from "@/lib/providers/sentimentProvider";
import { evaluateTopSignals } from "@/lib/analysis/topSignals";
import { enrichSectors, buildSWL1EnrichedSectors, aggregateFlowToSW } from "@/lib/analysis/sectorAdvice";
import { summarizeMarketHeat } from "@/lib/analysis/industryClassifier";
import { fetchTushareSWL1Snapshots, isTushareEnabled } from "@/lib/scrapers/tushare";
import { getGlobal, setGlobal } from "@/lib/globalCache";

export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Vercel 函数最长执行时间（板块抓取链路可能要 ~30s） */
export const maxDuration = 60;

const SNAPSHOT_KEY = "sectors:latest";

/** payload shape：与 /api/sectors/enriched 返回结构 1:1 对齐，便于前端复用 */
interface SnapshotPayload {
  fetchedAt: string;
  sectors: ReturnType<typeof enrichSectors>;
  sectorsSource: string;
  swL1Sectors: ReturnType<typeof buildSWL1EnrichedSectors>;
  swL1AsOf?: string;
  heat: {
    source: string;
    asOf?: string;
    summary: ReturnType<typeof summarizeMarketHeat>;
    warnings: string[];
  };
  topSignals: ReturnType<typeof evaluateTopSignals> & { warnings: string[] };
  warnings: string[];
}

async function buildSnapshot(): Promise<SnapshotPayload> {
  const warnings: string[] = [];

  const [snapRes, heatRes, sentRes, swL1Res, flowRes] = await Promise.allSettled([
    getMarketSnapshot(true),
    getIndustryHeatMap(),
    getSentimentSignals(),
    isTushareEnabled() ? fetchTushareSWL1Snapshots() : Promise.resolve([]),
    // 单独再拿一份原始细板块资金流（含 300 个东财细分行业）—— 进程缓存 5 分钟内复用，无重复网络
    fetchEastmoneySectorFlow(),
  ]);

  const emSectors = snapRes.status === "fulfilled" ? snapRes.value.sectors : [];
  const rawFlow = flowRes.status === "fulfilled" ? flowRes.value : {};
  const swFlowMap = aggregateFlowToSW(rawFlow);
  const sectorsSource = snapRes.status === "fulfilled" ? snapRes.value.sectorsSource : "unknown";
  if (snapRes.status === "rejected") warnings.push(`板块快照异常：${(snapRes.reason as Error).message}`);
  else if (sectorsSource === "mock") warnings.push("板块数据使用模拟兜底（东财不可达）");

  const heat = heatRes.status === "fulfilled" ? heatRes.value : {
    fetchedAt: new Date().toISOString(),
    source: "mock" as const,
    industries: [],
    summary: summarizeMarketHeat([]),
    alerts: { A: [], B: [], C: [] },
    ambush: { D: [], E: [], F: [] },
    warnings: ["申万行业数据获取失败"],
  };
  if (heatRes.status === "rejected") warnings.push(`申万行业拉取失败：${(heatRes.reason as Error).message}`);

  const sent = sentRes.status === "fulfilled" ? sentRes.value : { fetchedAt: new Date().toISOString(), sources: {}, warnings: ["情绪/资金面信号获取失败"] };
  if (sentRes.status === "rejected") warnings.push(`情绪信号拉取失败：${(sentRes.reason as Error).message}`);

  let swL1Sectors: ReturnType<typeof buildSWL1EnrichedSectors> = [];
  let swL1AsOf: string | undefined;
  if (swL1Res.status === "fulfilled" && swL1Res.value.length > 0) {
    swL1Sectors = buildSWL1EnrichedSectors(swL1Res.value, swFlowMap);
    swL1AsOf = swL1Res.value[0]?.asOf;
  } else if (swL1Res.status === "rejected") {
    warnings.push(`tushare 申万一级拉取失败：${(swL1Res.reason as Error).message}`);
  } else if (!isTushareEnabled()) {
    warnings.push("Tushare 未配 token");
  }

  const enriched = enrichSectors(emSectors, heat.industries);
  const top = evaluateTopSignals({
    hs300PePctile: sent.hs300PePctile,
    chinextPbPctile: sent.chinextPbPctile,
    marginAbs: sent.marginAbs,
    marginRatio: sent.marginRatio,
    dailyTurnover: sent.dailyTurnover,
    retailHeat: sent.retailHeat,
    erpPctile: sent.erpPctile,
    fundIssue30d: sent.fundIssue30d,
  });

  return {
    fetchedAt: new Date().toISOString(),
    sectors: enriched,
    sectorsSource,
    swL1Sectors,
    swL1AsOf,
    heat: {
      source: heat.source,
      asOf: heat.asOf,
      summary: heat.summary,
      warnings: heat.warnings ?? [],
    },
    topSignals: { ...top, warnings: sent.warnings ?? [] },
    warnings,
  };
}

/** 触发一次重新抓取并落库；返回耗时与计数 */
async function runRefresh() {
  const t0 = Date.now();
  const snapshot = await buildSnapshot();
  await setGlobal(SNAPSHOT_KEY, snapshot, { dataAsOf: snapshot.swL1AsOf ?? snapshot.heat.asOf });
  return {
    ok: true,
    durationMs: Date.now() - t0,
    sectorsCount: snapshot.sectors.length,
    swL1Count: snapshot.swL1Sectors.length,
    warnings: snapshot.warnings,
    storedAt: new Date().toISOString(),
  };
}

/** 鉴权检查（仅 refresh 路径需要） */
function authorized(req: Request): boolean {
  if (process.env.NODE_ENV !== "production") return true; // 本地 dev 跳过
  const auth = req.headers.get("authorization") ?? "";
  return !!process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const refresh = url.searchParams.get("refresh");

  // refresh 路径：Vercel Cron 或手动管理员触发
  if (refresh) {
    if (!authorized(req)) {
      return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
    }
    return NextResponse.json(await runRefresh());
  }

  // 默认路径：读缓存
  const entry = await getGlobal<SnapshotPayload>(SNAPSHOT_KEY);
  if (entry) {
    return NextResponse.json({
      ...entry.payload,
      cacheStoredAt: entry.storedAt,
      cacheSource: "prefetched",
    });
  }
  // 冷启或刚部署 → 现场构建一次（同步等结果，保证用户首次进入也有数据）
  await runRefresh();
  const fresh = await getGlobal<SnapshotPayload>(SNAPSHOT_KEY);
  return NextResponse.json({
    ...(fresh?.payload ?? {}),
    cacheStoredAt: fresh?.storedAt ?? new Date().toISOString(),
    cacheSource: "cold_build",
  });
}

export async function POST(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await runRefresh());
}
