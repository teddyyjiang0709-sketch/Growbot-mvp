import { NextResponse } from "next/server";
import { getMarketSnapshot, fetchEastmoneySectorFlow, type ExtendedSector } from "@/lib/providers/marketProvider";
import { getIndustryHeatMap, type IndustryHeatMap } from "@/lib/providers/industryProvider";
import { getSentimentSignals, type SentimentSignals } from "@/lib/providers/sentimentProvider";
import { evaluateTopSignals } from "@/lib/analysis/topSignals";
import { enrichSectors, buildSWL1EnrichedSectors, aggregateFlowToSW } from "@/lib/analysis/sectorAdvice";
import { summarizeMarketHeat } from "@/lib/analysis/industryClassifier";
import { fetchTushareSWL1Snapshots, isTushareEnabled } from "@/lib/scrapers/tushare";
import { getGlobal, isStale } from "@/lib/globalCache";

export const dynamic = "force-dynamic";
export const revalidate = 0;
/** 板块数据每天 23:59 由 cron 预查询；读路径优先读缓存。
 *  cache 超过这个时长才回退到现场抓取（避免长期 cron 失败时数据完全卡死） */
const SNAPSHOT_MAX_AGE_MS = 36 * 3600 * 1000; // 36h（容忍周末/节假日跨日）

/**
 * GET /api/sectors/enriched
 * 一次性返回 dashboard "板块分析" 视图所需的全部数据：
 *   - sectors: 东财板块（含 PE/PB/今日/周/月）+ 申万分位 + 6 类区域 + 一句话建议
 *   - heatSummary: 申万行业温度分布统计（市场总览）
 *   - topSignals: 8 维顶部信号评分
 *
 * 上游任何一路失败都不会让整个端点 500；用 Promise.allSettled 各自降级，
 * 并在返回体里携带 warnings 让前端显示具体原因
 */
interface CachedSnapshot {
  fetchedAt: string;
  sectors: ReturnType<typeof enrichSectors>;
  sectorsSource: string;
  swL1Sectors: ReturnType<typeof buildSWL1EnrichedSectors>;
  swL1AsOf?: string;
  heat: { source: string; asOf?: string; summary: ReturnType<typeof summarizeMarketHeat>; warnings: string[] };
  topSignals: ReturnType<typeof evaluateTopSignals> & { warnings: string[] };
  warnings: string[];
}

export async function GET() {
  // 优先读 23:59 cron 预查询缓存（亚秒级）
  const cached = await getGlobal<CachedSnapshot>("sectors:latest");
  if (cached && !isStale(cached, SNAPSHOT_MAX_AGE_MS)) {
    return NextResponse.json({
      ...cached.payload,
      cacheStoredAt: cached.storedAt,
      cacheSource: "prefetched",
    });
  }

  // 缓存缺失或过期 → 现场抓取（首次冷启 / cron 长期失败兜底）
  const warnings: string[] = [];
  if (cached) warnings.push(`板块缓存已过期 ${Math.round((Date.now() - new Date(cached.storedAt).getTime()) / 3600000)}h，已现场刷新`);

  // getMarketSnapshot 自带 mock 兜底，确保 sectors 一定非空（与 /api/market 一致）
  // 方案 B：并行拉 Tushare 申万一级丰富快照（用于顶层"标准板块"卡）
  const [snapRes, heatRes, sentRes, swL1Res, flowRes] = await Promise.allSettled([
    getMarketSnapshot(true),
    getIndustryHeatMap(),
    getSentimentSignals(),
    isTushareEnabled() ? fetchTushareSWL1Snapshots() : Promise.resolve([]),
    fetchEastmoneySectorFlow(),
  ]);
  const rawFlow = flowRes.status === "fulfilled" ? flowRes.value : {};
  const swFlowMap = aggregateFlowToSW(rawFlow);

  let emSectors: ExtendedSector[] = [];
  let sectorsSource: string = "unknown";
  if (snapRes.status === "fulfilled") {
    emSectors = snapRes.value.sectors;
    sectorsSource = snapRes.value.sectorsSource;
    if (sectorsSource === "mock") {
      warnings.push("板块数据使用模拟兜底（东财 push2.eastmoney.com 不可达）");
    }
    if (snapRes.value.error) warnings.push(`东财错误：${snapRes.value.error}`);
  } else {
    warnings.push(`板块快照异常：${(snapRes.reason as Error).message}`);
  }

  const heatFallback: IndustryHeatMap = {
    fetchedAt: new Date().toISOString(),
    source: "mock",
    industries: [],
    summary: summarizeMarketHeat([]),
    alerts: { A: [], B: [], C: [] },
    ambush: { D: [], E: [], F: [] },
    warnings: ["申万行业数据获取失败"],
  };
  const heat = heatRes.status === "fulfilled" ? heatRes.value : heatFallback;
  if (heatRes.status === "rejected") {
    warnings.push(`申万行业拉取失败：${(heatRes.reason as Error).message}`);
  }

  const sent: SentimentSignals = sentRes.status === "fulfilled"
    ? sentRes.value
    : { fetchedAt: new Date().toISOString(), sources: {}, warnings: ["情绪/资金面信号获取失败"] };
  if (sentRes.status === "rejected") {
    warnings.push(`情绪信号拉取失败：${(sentRes.reason as Error).message}`);
  }

  const enriched = enrichSectors(emSectors, heat.industries);

  // 方案 B 顶层：申万一级 31 个，直接用 Tushare 数据构造 EnrichedSector[]
  // 全字段同源同口径（不再走"东财→申万借用"的弯路）
  let swL1Sectors: ReturnType<typeof buildSWL1EnrichedSectors> = [];
  let swL1AsOf: string | undefined;
  if (swL1Res.status === "fulfilled" && swL1Res.value.length > 0) {
    swL1Sectors = buildSWL1EnrichedSectors(swL1Res.value, swFlowMap);
    swL1AsOf = swL1Res.value[0]?.asOf;
  } else if (swL1Res.status === "rejected") {
    warnings.push(`tushare 申万一级拉取失败：${(swL1Res.reason as Error).message}`);
  } else if (!isTushareEnabled()) {
    warnings.push("Tushare 未配 token，方案 B 顶层不可用");
  }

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

  return NextResponse.json({
    fetchedAt: new Date().toISOString(),
    /** 东财细板块 enriched（496 个细分行业 + 概念） */
    sectors: enriched,
    sectorsSource,
    /** 顶层：申万一级 31 个标准行业（Tushare 主源）—— 全字段同源同口径 */
    swL1Sectors,
    swL1AsOf,
    heat: {
      source: heat.source,
      asOf: heat.asOf,
      summary: heat.summary,
      warnings: heat.warnings ?? [],
    },
    topSignals: {
      score: top.score,
      verdict: top.verdict,
      rows: top.rows,
      warnings: sent.warnings ?? [],
    },
    warnings,
    cacheSource: "live",
  });
}
