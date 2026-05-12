import { NextResponse } from "next/server";
import { getSentimentSignals } from "@/lib/providers/sentimentProvider";
import { evaluateTopSignals } from "@/lib/analysis/topSignals";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * GET /api/signals/top
 * 返回 8 维顶部信号检验结果（你 Excel "顶部信号量化检验" 的自动化版）
 */
export async function GET() {
  const signals = await getSentimentSignals();
  const result = evaluateTopSignals({
    hs300PePctile: signals.hs300PePctile,
    chinextPbPctile: signals.chinextPbPctile,
    marginAbs: signals.marginAbs,
    marginRatio: signals.marginRatio,
    dailyTurnover: signals.dailyTurnover,
    retailHeat: signals.retailHeat,
    erpPctile: signals.erpPctile,
    fundIssue30d: signals.fundIssue30d,
  });
  return NextResponse.json({
    fetchedAt: signals.fetchedAt,
    score: result.score,
    verdict: result.verdict,
    rows: result.rows,
    raw: signals,
    warnings: signals.warnings ?? [],
  });
}
