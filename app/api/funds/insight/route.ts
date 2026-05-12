// 单基金深度分析：综合走势 + 板块热度 + 个性化建议
// 改走统一的 llmCall 适配器（Claude → DeepSeek 自动回落），失败原因透传到 UI 便于排障
import { NextResponse } from "next/server";
import { store } from "@/lib/store";
import { getFundQuote, getFundHistory } from "@/lib/providers/fundProvider";
import { getMarketSnapshot } from "@/lib/providers/marketProvider";
import { llmCall, parseJsonLoose } from "@/lib/llm/adapter";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const FREQ_MAP: Record<string, string> = {
  rarely: "长期持有",
  monthly: "每月调仓",
  weekly: "每周调仓",
  daily: "每天调仓",
};

interface InsightResult {
  fund_code: string;
  fund_name: string;
  range: "1m" | "1y";
  /** 1-2 句走势描述（含具体数字） */
  performance: string;
  /** 1 句板块热度判断 */
  sector_heat: string;
  /** 1-2 句具体建议（结合用户风格） */
  advice: string;
  source: "llm" | "rule";
  /** 当 source = "rule" 时，给前端解释 AI 为什么没用上 */
  llm_provider?: string;
  llm_error?: string;
}

// GET /api/funds/insight?code=110022&range=1m
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const range = (url.searchParams.get("range") as "1m" | "1y") || "1m";
  if (!code) return NextResponse.json({ error: "missing code" }, { status: 400 });

  // 准备数据
  const profile = await store.getProfile();
  const positions = await store.getPositions();
  const pos = positions.find((p) => p.code === code);
  const sectorName = pos?.sector;
  const tradingFreq = profile ? (FREQ_MAP[profile.tradingFrequency] || "每月调仓") : "每月调仓";

  const [quote, history, market] = await Promise.all([
    getFundQuote(code),
    getFundHistory(code, range),
    getMarketSnapshot(false),
  ]);

  const fundName = quote.name;

  // 找同板块的市场涨幅
  let sectorInfo = "";
  if (sectorName) {
    const matched = market.sectors.find((s) => s.name === sectorName || s.name.includes(sectorName.slice(0, 3)));
    if (matched) {
      const wk = matched.weekChangePct !== undefined ? `${matched.weekChangePct >= 0 ? "+" : ""}${matched.weekChangePct}%` : "—";
      const mo = matched.monthChangePct !== undefined ? `${matched.monthChangePct >= 0 ? "+" : ""}${matched.monthChangePct}%` : "—";
      sectorInfo = `相关板块「${matched.name}」：今日 ${matched.changePct >= 0 ? "+" : ""}${matched.changePct}%、近一周 ${wk}、近一月 ${mo}`;
    }
  }
  // 兜底：取热门板块前 3 提供参考
  const hotSectors = [...market.sectors].sort((a, b) => b.changePct - a.changePct).slice(0, 3);

  const stats = {
    rangeReturn: history.rangeReturnPct,
    maxGain: history.maxGain,
    maxDrawdown: history.maxDrawdown,
  };

  const dataBlock = `基金：${fundName}（${code}），最新净值 ${quote.nav}
区间：${range === "1m" ? "近 1 月" : "近 1 年"}
区间累计：${stats.rangeReturn >= 0 ? "+" : ""}${stats.rangeReturn.toFixed(2)}%
区间最高涨幅：${stats.maxGain ? `+${stats.maxGain.pct.toFixed(1)}% (${stats.maxGain.date})` : "—"}
最大回撤：${stats.maxDrawdown ? `${stats.maxDrawdown.pct.toFixed(1)}% (${stats.maxDrawdown.fromDate} → ${stats.maxDrawdown.toDate})` : "—"}
${sectorInfo || `当日热门板块：${hotSectors.map((s) => `${s.name} ${s.changePct >= 0 ? "+" : ""}${s.changePct}%`).join("、")}`}
用户投资风格：${tradingFreq}`;

  const prompt = `你是 GrowBot 投顾分析师，针对单只基金生成一段简洁、深度的洞察。

数据：
${dataBlock}

请输出严格 JSON：
{
  "performance": "1-2 句走势描述，必须含具体数字（如 +X%、最大回撤 -Y%）。说明走势特点、是否伴随大幅波动。",
  "sector_heat": "1 句板块热度判断：所属板块当前是热点 / 中性 / 遇冷？基金涨跌是受板块带动还是个体因素？",
  "advice": "1-2 句给${tradingFreq}用户的具体建议。${tradingFreq === "长期持有" ? "强调持有逻辑或定投节奏，避免短线动作" : tradingFreq === "每月调仓" ? "给月度级别的加减仓判断" : tradingFreq === "每周调仓" ? "给周度级别动作" : "可给短线节奏，但提示风险"}。"
}

要求：
1) 全部基于上面给的数据，不要瞎编
2) 每段控制在 50 字以内，三段加起来不超过 150 字
3) 用"可考虑/可关注/警惕"等措辞，禁绝对化语言
4) 不要 markdown 代码块`;

  // 用统一适配器：tier=bulk 时 DeepSeek 优先，否则 Claude 优先；任一失败自动回落到另一家
  const llm = await llmCall(prompt, { tier: "bulk", maxTokens: 600 });
  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<{ performance?: string; sector_heat?: string; advice?: string }>(llm.text);
    if (parsed && parsed.performance && parsed.sector_heat && parsed.advice) {
      return NextResponse.json({
        fund_code: code,
        fund_name: fundName,
        range,
        performance: parsed.performance,
        sector_heat: parsed.sector_heat,
        advice: parsed.advice,
        source: "llm",
        llm_provider: llm.provider,
      } as InsightResult);
    }
  }

  console.warn("[insight] LLM unavailable, falling back to rule:", llm.provider, llm.error || "empty/invalid JSON");
  return NextResponse.json({
    ...ruleFallback(code, fundName, range, stats, sectorInfo, tradingFreq),
    llm_provider: llm.provider,
    llm_error: llm.error || (llm.text ? "返回内容无法解析为 JSON" : "返回为空"),
  });
}

function ruleFallback(
  code: string,
  fundName: string,
  range: "1m" | "1y",
  stats: { rangeReturn: number; maxGain: { pct: number } | null; maxDrawdown: { pct: number } | null },
  sectorInfo: string,
  tradingFreq: string,
): InsightResult {
  const period = range === "1m" ? "近 1 月" : "近 1 年";
  const ret = stats.rangeReturn;
  const dd = stats.maxDrawdown?.pct ?? 0;
  const direction = ret > 5 ? "明显上行" : ret > 0 ? "震荡偏上" : ret > -5 ? "震荡走平" : "整体回调";
  const performance = `${period}累计 ${ret >= 0 ? "+" : ""}${ret.toFixed(2)}%，${direction}${dd < -5 ? `；期间最大回撤 ${dd.toFixed(1)}%，波动较大` : "；回撤可控"}。`;
  const sector_heat = sectorInfo || "板块热度数据缺失，仅供参考。";
  const advice =
    tradingFreq === "长期持有"
      ? `长期持有风格下，可继续按既定节奏持有，避免对短期波动过度反应。`
      : tradingFreq === "每月调仓"
      ? ret < -10
        ? `跌幅较大，月度复盘时可重新评估持有逻辑是否依然成立。`
        : `表现稳定，月度复盘维持原仓位即可。`
      : `结合${tradingFreq}节奏，可关注后续走势确认信号再做动作。`;
  return { fund_code: code, fund_name: fundName, range, performance, sector_heat, advice, source: "rule" };
}
