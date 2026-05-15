import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { store } from "@/lib/store";
import { getMarketSnapshot } from "@/lib/providers/marketProvider";
import { fetchTushareSWL1Snapshots, isTushareEnabled, type TushareSWL1Snapshot } from "@/lib/scrapers/tushare";
import { buildBriefForUid, type SharedMarketData } from "@/lib/briefBuilder";
import { getGlobal, isStale } from "@/lib/globalCache";
import type { EnrichedSector } from "@/lib/analysis/sectorAdvice";

// GET 读 store.getLatestBrief()，必须强制动态，否则响应被全路由缓存、简报卡在旧数据
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** 板块缓存最长容忍 36h（与 /api/sectors/enriched 一致）；超过就回落到现场 Tushare 抓取 */
const SECTORS_CACHE_MAX_AGE_MS = 36 * 3600 * 1000;

/**
 * 让简报使用与 dashboard 板块分析 tab **完全同源**的 31 个申万一级数据。
 *
 * 历史问题：briefRoute 自己单独调 `fetchTushareSWL1Snapshots()`，失败时回落到东财细板块
 * （比如 "肉鸡养殖"），而 dashboard 永远展示 31 个申万一级 → LLM 的 bullets 会引用
 * dashboard 看不到的板块名，造成"上文写肉鸡养殖、下面板块列表没有"的错位。
 *
 * 现在改成：先读 `sectors:latest` 全局缓存（cron 23:59 预查询、`/api/sectors/enriched`
 * 也写入），保证 LLM 输入 = dashboard 显示。缓存缺失才回落到现场 Tushare 抓取。
 */
async function loadSWL1ForBrief(): Promise<TushareSWL1Snapshot[]> {
  const cached = await getGlobal<{ swL1Sectors?: EnrichedSector[]; swL1AsOf?: string }>("sectors:latest");
  if (cached && !isStale(cached, SECTORS_CACHE_MAX_AGE_MS) && cached.payload?.swL1Sectors?.length) {
    const asOf = cached.payload.swL1AsOf ?? "";
    return cached.payload.swL1Sectors.map((s) => ({
      industryCode: s.code,
      industryName: s.name,
      peTtm: s.peTtm ?? 0,
      pb: s.pb ?? 0,
      pePctile: s.pePctile ?? 0,
      pbPctile: s.pbPctile ?? 0,
      changePct: s.changePct,
      weekChangePct: s.weekChangePct ?? 0,
      monthChangePct: s.monthChangePct ?? 0,
      trend: s.trend ?? [],
      asOf,
      // 资金流 / zone / 温度都是 EnrichedSector 上 extra 字段——透传给 briefBuilder/LLM 做三合一分析
      // TushareSWL1Snapshot 类型上没声明这几个，但 JS 层面挂着，下游读时会 cast
      netInflow5d: s.netInflow5d,
      zone: s.zone,
      temperature: s.temperature,
    } as TushareSWL1Snapshot));
  }
  if (!isTushareEnabled()) return [];
  // 现场抓 Tushare 时拿不到 netInflow5d / zone（那是 sectors:latest 缓存里额外补的），LLM 降级用纯估值/动量
  return fetchTushareSWL1Snapshots();
}

export async function GET() {
  return NextResponse.json(await store.getLatestBrief());
}

/**
 * 触发简报生成（单用户，cookie-based）。
 *
 * 默认仅当**没有最新简报**时才会现场生成；如果已有简报且其 dataAsOf 是最近一个完整交易日
 * → 直接返回，不重跑 LLM。这样保证用户白天乱点不会产生新的 LLM 消耗，也不会出现
 * "数据其实是 T-1，但 LLM 被反复重生成"的错位。
 *
 * 真正的每日刷新由 `/api/cron/daily` 在交易日 23:59 后批量跑所有用户。
 */
export async function POST() {
  const profile = await store.getProfile();
  if (!profile) {
    return NextResponse.json({ error: "请先完成投资风格设置" }, { status: 400 });
  }
  const c = await cookies();
  const uid = c.get("uid")?.value ?? "anonymous";

  // 准备共享市场数据（单用户的请求里只用一次，没复用价值，但保持与 cron 同样的 pipeline 一致性）
  // swL1 优先用 sectors:latest 缓存（同 dashboard 一致），缺失才现场调 Tushare
  const [marketRes, swL1Res] = await Promise.allSettled([
    getMarketSnapshot(),
    loadSWL1ForBrief(),
  ]);
  const market = marketRes.status === "fulfilled" ? marketRes.value : null;
  const swL1 = swL1Res.status === "fulfilled" ? swL1Res.value : [];

  const shared: SharedMarketData = {
    indices: market?.indices ?? [],
    swL1,
    emSectors: (market?.sectors ?? []).map((s) => ({ name: s.name, changePct: s.changePct, peTtm: s.peTtm })),
    marketSource: market?.source ?? "unknown",
  };

  const result = await buildBriefForUid(uid, shared, { force: false });
  if (!result) return NextResponse.json({ error: "用户数据未就绪" }, { status: 400 });

  if (!result.reusedExisting) {
    await store.addDailyBrief(result.brief);
  }

  return NextResponse.json({ ...result.brief, reused: result.reusedExisting });
}
