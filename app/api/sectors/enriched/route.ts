import { NextResponse } from "next/server";
import { getMarketSnapshot, type ExtendedSector } from "@/lib/providers/marketProvider";
import { getIndustryHeatMap, type IndustryHeatMap } from "@/lib/providers/industryProvider";
import { getSentimentSignals, type SentimentSignals } from "@/lib/providers/sentimentProvider";
import { evaluateTopSignals } from "@/lib/analysis/topSignals";
import { enrichSectors } from "@/lib/analysis/sectorAdvice";
import { summarizeMarketHeat } from "@/lib/analysis/industryClassifier";

export const dynamic = "force-dynamic";
export const revalidate = 0;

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
export async function GET() {
  const warnings: string[] = [];

  // getMarketSnapshot 自带 mock 兜底，确保 sectors 一定非空（与 /api/market 一致）
  const [snapRes, heatRes, sentRes] = await Promise.allSettled([
    getMarketSnapshot(true),
    getIndustryHeatMap(),
    getSentimentSignals(),
  ]);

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
    sectors: enriched,
    sectorsSource,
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
  });
}
