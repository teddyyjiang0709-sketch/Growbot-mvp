// 单基金深度分析：近1月 / 近1年 固定格式
// 路由：Claude Opus 4.6（主） → GPT-4o → DeepSeek，任一可用即返回
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { store } from "@/lib/store";
import { getFundQuote, getFundHistory } from "@/lib/providers/fundProvider";
import { getMarketSnapshot, fetchIndexKlineByCode, type IndexPoint } from "@/lib/providers/marketProvider";
import { getIndustryHeatMap } from "@/lib/providers/industryProvider";
import { llmCall, parseJsonLoose } from "@/lib/llm/adapter";
import { getOrCompute } from "@/lib/apiCache";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const FREQ_MAP: Record<string, string> = {
  rarely: "长期持有",
  monthly: "每月调仓",
  weekly: "每周调仓",
  daily: "每天调仓",
};

export type FundVerdict = "加仓" | "维持" | "减仓" | "观察";

interface InsightResult {
  fund_code: string;
  fund_name: string;
  range: "1m" | "1y";
  /** 2-3 条 \n 换行 bullet（每条以 "· " 开头）：固定格式 */
  performance: string;
  /** 兼容旧字段（保留空串避免前端读 undefined） */
  sector_heat: string;
  /** 一句话原因说明（用于操作建议的展开） */
  advice: string;
  verdict: FundVerdict;
  source: "llm" | "rule";
  llm_provider?: string;
  llm_error?: string;
}

function computeReturn(points: IndexPoint[], lookback: number): number | undefined {
  if (points.length < 2) return undefined;
  const last = points[points.length - 1].v;
  const targetIdx = Math.max(0, points.length - 1 - lookback);
  const past = points[targetIdx].v;
  if (!past) return undefined;
  return ((last - past) / past) * 100;
}

// GET /api/funds/insight?code=110022&range=1m
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const range = (url.searchParams.get("range") as "1m" | "1y") || "1m";
  const forceRefresh = url.searchParams.get("refresh") === "1";
  if (!code) return NextResponse.json({ error: "missing code" }, { status: 400 });

  const uid = (await cookies()).get("uid")?.value ?? "anonymous";
  const date = new Date().toISOString().slice(0, 10);
  const cacheKey = `funds-insight:${code}:${range}:${date}`;

  const result = await getOrCompute<InsightResult>(
    cacheKey,
    () => computeInsight(code, range),
    { scope: "user", uid, ttlMs: 86_400_000, forceRefresh },
  );
  return NextResponse.json(result);
}

async function computeInsight(code: string, range: "1m" | "1y"): Promise<InsightResult> {

  const profile = await store.getProfile();
  const positions = await store.getPositions();
  const pos = positions.find((p) => p.code === code);
  const sectorName = pos?.sector;
  const tradingFreq = profile ? (FREQ_MAP[profile.tradingFrequency] || "每月调仓") : "每月调仓";

  // 基础数据：基金报价 + 区间历史 + 市场快照
  const [quote, history, market] = await Promise.all([
    getFundQuote(code),
    getFundHistory(code, range),
    // withTrend=true 才能拿到 indices.monthChangePct 用于 1m 大盘对比
    getMarketSnapshot(true),
  ]);
  const fundName = quote.name;

  // 大盘基准：上证指数 + 沪深300，近 1 月 / 近 1 年
  // 1y 需要单独抓 245 日 kline；1m 用 marketProvider 已计算好的 monthChangePct
  const sh = market.indices.find((i) => i.code === "000001");
  const hs = market.indices.find((i) => i.code === "000300");
  let shChange: number | undefined;
  let hsChange: number | undefined;
  if (range === "1m") {
    shChange = sh?.monthChangePct;
    hsChange = hs?.monthChangePct;
  } else {
    const [shKline, hsKline] = await Promise.all([
      fetchIndexKlineByCode("000001", 260),
      fetchIndexKlineByCode("000300", 260),
    ]);
    shChange = computeReturn(shKline, 245);
    hsChange = computeReturn(hsKline, 245);
    if (shChange !== undefined) shChange = +shChange.toFixed(2);
    if (hsChange !== undefined) hsChange = +hsChange.toFixed(2);
  }
  const bench = {
    sh: shChange,
    hs300: hsChange,
  };
  const benchLine = [
    bench.sh !== undefined ? `上证指数 ${bench.sh >= 0 ? "+" : ""}${bench.sh.toFixed(2)}%` : null,
    bench.hs300 !== undefined ? `沪深300 ${bench.hs300 >= 0 ? "+" : ""}${bench.hs300.toFixed(2)}%` : null,
  ].filter(Boolean).join("、") || "大盘基准数据缺失";

  // 基金区间统计 + 高点判断
  const stats = {
    rangeReturn: history.rangeReturnPct,
    maxGain: history.maxGain,
    maxDrawdown: history.maxDrawdown,
  };
  const points = history.points ?? [];
  const lastNav = points.length ? points[points.length - 1].v : quote.nav;
  const peakNav = points.reduce((m, p) => (p.v > m ? p.v : m), lastNav);
  const distFromPeakPct = peakNav > 0 ? ((lastNav - peakNav) / peakNav) * 100 : 0;
  const peakDate = points.find((p) => p.v === peakNav)?.d ?? "—";
  const isAtPeak = distFromPeakPct >= -2; // 距离阶段高点 ≤2% 视作"接近高点"
  const peakLine = range === "1y"
    ? `近 1 年最高净值 ${peakNav.toFixed(4)}（${peakDate}），当前距高点 ${distFromPeakPct.toFixed(2)}%${isAtPeak ? "（接近/在阶段高点）" : ""}`
    : "";

  // 板块估值（PE 历史分位）
  let sectorValuationLine = "";
  if (sectorName) {
    try {
      const heat = await getIndustryHeatMap();
      const matched = heat.industries.find(
        (s) => s.industryName === sectorName || s.industryName.includes(sectorName.slice(0, 3)) || sectorName.includes(s.industryName.slice(0, 3))
      );
      if (matched) {
        const pe = matched.pePctile !== undefined ? `PE 历史分位 ${(matched.pePctile * 100).toFixed(0)}%` : "PE 分位缺失";
        const pb = matched.pbPctile !== undefined ? `PB 分位 ${(matched.pbPctile * 100).toFixed(0)}%` : "";
        sectorValuationLine = `板块「${matched.industryName}」估值：${pe}${pb ? "、" + pb : ""}（${matched.temperature}）；区域判定：${matched.zone.replace(/^[A-F]_/, "")}`;
      }
    } catch { /* swallow，缺失就缺失 */ }
  }
  if (!sectorValuationLine && sectorName) {
    const matched = market.sectors.find((s) => s.name === sectorName || s.name.includes(sectorName.slice(0, 3)));
    if (matched) {
      const wk = matched.weekChangePct !== undefined ? `${matched.weekChangePct >= 0 ? "+" : ""}${matched.weekChangePct}%` : "—";
      const mo = matched.monthChangePct !== undefined ? `${matched.monthChangePct >= 0 ? "+" : ""}${matched.monthChangePct}%` : "—";
      sectorValuationLine = `板块「${matched.name}」近一周 ${wk}、近一月 ${mo}（估值分位数据缺失）`;
    }
  }
  if (!sectorValuationLine) sectorValuationLine = "板块/估值数据缺失";

  // 用户年化目标
  const annualTarget = profile?.targetReturn ?? 8;
  const monthTarget = annualTarget / 12;

  // ===== prompt：1m / 1y 强制不同的 bullet 数量与字段 =====
  const periodLabel = range === "1m" ? "近 1 月" : "近 1 年";
  const rangeReturnStr = `${stats.rangeReturn >= 0 ? "+" : ""}${stats.rangeReturn.toFixed(2)}%`;

  const dataBlock = `基金：${fundName}（${code}），最新净值 ${quote.nav}
区间：${periodLabel}
${periodLabel}累计收益：${rangeReturnStr}
${periodLabel}最大涨幅：${stats.maxGain ? `+${stats.maxGain.pct.toFixed(1)}% (${stats.maxGain.date})` : "—"}
${periodLabel}最大回撤：${stats.maxDrawdown ? `${stats.maxDrawdown.pct.toFixed(1)}% (${stats.maxDrawdown.fromDate} → ${stats.maxDrawdown.toDate})` : "—"}
${periodLabel}大盘基准：${benchLine}
${peakLine ? peakLine + "\n" : ""}${sectorValuationLine}
用户调仓风格：${tradingFreq}
用户年化收益目标：${annualTarget}%（${range === "1m" ? `月度折算 ${monthTarget.toFixed(2)}%` : "1 年目标即年化目标"}）`;

  const hasSectorVal = !!sectorValuationLine && !sectorValuationLine.includes("数据缺失");
  const sectorBulletGuide = hasSectorVal
    ? `结合上文数据中的「板块估值」字段描述当前估值水平（高/中/低）及对加仓/减仓阈值的影响（含 PE 历史分位等具体数字）`
    : `直接写"该基金所属板块估值数据暂不可用，可结合您熟悉的行业研报二次确认"，**不要编造 PE 分位数字**`;

  // 固定格式 schema
  const formatSpec = range === "1m"
    ? `performance 必须**恰好 2 条** bullet，每条以 "· " 开头、\\n 分隔：
  bullet 1：${periodLabel}基金累计收益 ${rangeReturnStr}，与上证指数 / 沪深300 同期对比（用真实数字写出"跑赢/跑输 X.XX 个百分点"），并结合公开资料用 1 句话简要分析原因（行业 / 政策 / 资金面任一即可）
  bullet 2：${sectorBulletGuide}`
    : `performance 必须**恰好 3 条** bullet，每条以 "· " 开头、\\n 分隔：
  bullet 1：${periodLabel}基金累计收益 ${rangeReturnStr}，当前${isAtPeak ? "处于阶段高点" : `距阶段高点 ${distFromPeakPct.toFixed(2)}%`}（阶段高点出现在 ${peakDate}），与上证指数 / 沪深300 同期对比（用真实数字写出"跑赢/跑输 X.XX 个百分点"），结合公开资料用 1 句话简要分析原因
  bullet 2：${sectorBulletGuide}
  bullet 3：对比用户年化收益目标 ${annualTarget}%，本基金 1 年实际收益 ${rangeReturnStr}，明确表态"已达成 / 接近达成 / 未达成"`;

  const prompt = `您是一位经验丰富的基金顾问，请基于以下数据为客户输出严格固定格式的个基诊断。

数据：
${dataBlock}

请输出严格 JSON（不要 markdown 代码块、不要 preamble）：
{
  "verdict": "加仓 | 维持 | 减仓 | 观察 中选一个（必填）",
  "performance": "${formatSpec.replace(/"/g, '\\"').replace(/\n/g, "\\n")}",
  "sector_heat": "",
  "advice": "一句话操作原因（30-60 字，第二人称'您'），引用估值分位 + 板块/大盘对比 + 调仓风格三要素中的至少 2 项"
}

# 硬性要求
1) **全部用第二人称** "您 / 您的"，禁止 "用户 / 客户" 之类的第三人称转述
2) verdict 四选一：估值低 + 涨势确立 → 加仓；估值高 + 大涨 + 短期风格 → 减仓；长期持有 + 合理估值 → 维持；信息不足 → 观察
3) performance **必须严格按上述 bullet 数量与顺序**（${range === "1m" ? "2 条" : "3 条"}），每条以 "· " 开头，含具体数字
4) 关键数字 / 基金名 / 板块名用 \`**xxx**\` 加粗（如 \`**+12.3%**\`、\`**沪深300**\`、\`**PE 70%**\`）
5) 措辞用 "可考虑 / 可关注 / 建议留意"，禁绝对化
6) 跑赢 / 跑输的百分点必须用 ${rangeReturnStr} 减去对应基准计算后填入，**不要让"X 个百分点"出现在最终文本中**`;

  const llm = await llmCall(prompt, { tier: "premium", maxTokens: 1200, jsonMode: true, tag: "fund-insight" });
  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<{ verdict?: string; performance?: string; sector_heat?: string; advice?: string }>(llm.text);
    if (parsed && parsed.performance && parsed.advice) {
      const v = (["加仓", "维持", "减仓", "观察"] as const).includes(parsed.verdict as never)
        ? (parsed.verdict as FundVerdict)
        : "观察";
      return {
        fund_code: code,
        fund_name: fundName,
        range,
        verdict: v,
        performance: parsed.performance,
        sector_heat: "",
        advice: parsed.advice,
        source: "llm",
        llm_provider: llm.provider,
      } as InsightResult;
    }
  }

  console.warn("[insight] LLM unavailable, falling back to rule:", llm.provider, llm.error || "empty/invalid JSON");
  return {
    ...ruleFallback(code, fundName, range, stats, bench, sectorValuationLine, annualTarget, isAtPeak, distFromPeakPct, peakDate),
    llm_provider: llm.provider,
    llm_error: llm.error || (llm.text ? "返回内容无法解析为 JSON" : "返回为空"),
  };
}

function ruleFallback(
  code: string,
  fundName: string,
  range: "1m" | "1y",
  stats: { rangeReturn: number; maxGain: { pct: number } | null; maxDrawdown: { pct: number } | null },
  bench: { sh?: number; hs300?: number },
  sectorValuationLine: string,
  annualTarget: number,
  isAtPeak: boolean,
  distFromPeakPct: number,
  peakDate: string,
): InsightResult {
  const ret = stats.rangeReturn;
  const retStr = `${ret >= 0 ? "+" : ""}${ret.toFixed(2)}%`;
  const periodLabel = range === "1m" ? "近 1 月" : "近 1 年";

  const benchStr = bench.hs300 !== undefined
    ? `**沪深300** 同期 ${bench.hs300 >= 0 ? "+" : ""}${bench.hs300.toFixed(2)}%，您${ret > bench.hs300 ? "跑赢" : "跑输"}基准 **${Math.abs(ret - bench.hs300).toFixed(2)}** 个百分点`
    : "大盘基准数据暂缺";

  const peakDesc = range === "1y"
    ? (isAtPeak ? "**接近阶段高点**" : `距阶段高点 **${distFromPeakPct.toFixed(2)}%**（高点出现在 ${peakDate}）`)
    : "";

  const bullets: string[] = [];
  if (range === "1m") {
    bullets.push(`· ${periodLabel}累计 **${retStr}**，${benchStr}（规则兜底，无法分析具体原因）`);
    bullets.push(`· ${sectorValuationLine}`);
  } else {
    bullets.push(`· ${periodLabel}累计 **${retStr}**，${peakDesc}；${benchStr}（规则兜底，无法分析具体原因）`);
    bullets.push(`· ${sectorValuationLine}`);
    const reached = ret >= annualTarget;
    const close = !reached && ret >= annualTarget * 0.8;
    bullets.push(`· 对比您的年化目标 **${annualTarget}%**，实际 ${retStr}，${reached ? "**已达成**" : close ? "**接近达成**" : "**未达成**"}`);
  }

  const performance = bullets.join("\n");
  const advice = `结合${sectorValuationLine.includes("PE") ? "板块估值" : "板块表现"}与大盘对比，可关注后续走势确认信号再做动作。`;
  const dd = stats.maxDrawdown?.pct ?? 0;
  const verdict: FundVerdict = ret > 8 && dd > -10 ? "维持" : ret < -10 ? "观察" : "维持";
  return {
    fund_code: code,
    fund_name: fundName,
    range,
    performance,
    sector_heat: "",
    advice,
    verdict,
    source: "rule",
  };
}
