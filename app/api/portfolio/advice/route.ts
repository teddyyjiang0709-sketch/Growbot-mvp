// 资产组合建议（决策卡）：综合用户画像 + 组合诊断 + 穿透行业 + 当下市场
// 输出 5 个固定维度的结构化建议：
//   action（具体建议） / reason（分析原因） / history（历史表现）
//   stressTest（压力测试） / risk（风险提示）
//
// 站在专业投资经理视角，定制化分析。LLM 失败时回落到规则版决策卡。
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { store } from "@/lib/store";
import { diagnosePortfolio } from "@/lib/agent/diagnosis";
import { lookthroughPortfolio } from "@/lib/agent/lookthrough";
import { getMarketSnapshot } from "@/lib/providers/marketProvider";
import { llmCall, parseJsonLoose } from "@/lib/llm/adapter";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// 简单的 in-memory 缓存：key = uid + 日期；同一天命中即直接返回，避免重复 80s 的 LLM 调用。
// 客户端可通过 ?refresh=1 强制重新生成。
const memoryCache = new Map<string, { card: DecisionCard; ts: number }>();
const CACHE_TTL_MS = 6 * 3600 * 1000; // 6h

const FREQ_MAP: Record<string, string> = {
  rarely: "长期持有", monthly: "每月调仓", weekly: "每周调仓", daily: "每天调仓",
};
const RISK_MAP: Record<string, string> = {
  conservative: "保守型", moderate: "稳健型", aggressive: "进取型",
};

export interface DecisionCard {
  /** 一句话定性 + 持仓建议（合并原 action + reason）。bullet 形式：建议1：xxx；建议2：xxx */
  suggestions: string[];
  /** 历史回测 + 压力测试（合并）。bullet 形式 */
  backtest: string[];
  /** 风险提示（结合用户持仓的具体风险，bullet 形式） */
  risks: string[];
  source: "llm" | "rule";
  llm_provider?: string;
  llm_error?: string;
  /** 生成日期：用于客户端判断是否需要刷新 */
  date?: string;
}

function ruleFallback(opts: {
  hasPositions: boolean;
  totalReturn: number;
  drawdown: number;
  concentrationLevel: "low" | "medium" | "high";
  sectorLevel: "low" | "medium" | "high";
  topSector: string | undefined;
  riskLabel: string;
  tradingFreq: string;
  targetReturn: number;
  maxDrawdown: number;
}): DecisionCard {
  if (!opts.hasPositions) {
    return {
      suggestions: ["请先在「持仓」录入基金后再生成建议"],
      backtest: ["—"],
      risks: ["—"],
      source: "rule",
    };
  }

  const aggressive = opts.concentrationLevel === "high" || opts.sectorLevel === "high";
  const tooLossy = opts.drawdown > 8;
  const exceedsRisk = opts.drawdown > opts.maxDrawdown;

  const suggestions: string[] = [];
  if (aggressive) {
    suggestions.push(`建议1：资产多元化配置 - 将占比最高的 **${opts.topSector ?? "持仓"}** 板块权重压到 30% 以内，腾出 10-15% 加配 **短债** 或 **沪深 300** 宽基。原因：当前结构对单一赛道暴露过高，市场风格切换时波动会被放大。`);
  } else {
    suggestions.push(`建议1：维持当前结构 - 集中度和板块分布尚属健康，按 ${opts.tradingFreq} 节奏复盘即可。原因：当前没有显著的结构性失衡。`);
  }
  if (tooLossy) {
    suggestions.push(`建议2：复核亏损基金 - 当前亏损拖累 -${opts.drawdown.toFixed(1)}%${exceedsRisk ? `，已接近/超过您设定的最大回撤 ${opts.maxDrawdown}%` : ""}。可逐只重新评估持有逻辑。`);
  } else {
    suggestions.push(`建议2：关注未覆盖热门板块 - 可参考首页板块分析中处于"低估 + 启动"区间的板块，作为下一步埋伏方向。`);
  }

  return {
    suggestions,
    backtest: [
      aggressive
        ? "类似偏股 70% / 偏债 30% 配置：过去 5 年年化约 6-8%，最大回撤 25-35%，修复期约 9-18 个月。"
        : "类似权益 50% / 固收 50% 均衡配置：过去 5 年年化约 5-7%，最大回撤 15-20%，修复期 6-12 个月。",
      aggressive
        ? "2018 单边下跌情景下，当前结构预计回撤 -22% 至 -28%；2022 调整约 -15% 至 -20%。"
        : "2018 单边下跌情景下，当前结构预计回撤 -15% 至 -20%；2022 调整约 -10% 至 -12%。",
    ],
    risks: [
      exceedsRisk
        ? `回撤超阈风险：当前 -${opts.drawdown.toFixed(1)}% 已接近您的最大可承受 ${opts.maxDrawdown}%，再下跌可能触发心理止损线。`
        : "波动持续风险：高弹性板块在情绪面驱动下可能继续震荡，需做好心理预期。",
      "调仓风险：赎回会触发费率（C 类 < 30 天约 0.5%）+ 短期可能错过反弹。建议分批操作降低择时代价。",
    ],
    source: "rule",
  };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const forceRefresh = url.searchParams.get("refresh") === "1";

  const profile = await store.getProfile();
  const positions = await store.getPositions();

  // 缓存命中：同一天 + 持仓数 + 持仓代码 hash 一致 → 直接返回
  const uid = (await cookies()).get("uid")?.value ?? "anonymous";
  const today = new Date().toISOString().slice(0, 10);
  const posHash = positions.map((p) => `${p.code}:${p.shares}`).sort().join("|");
  const cacheKey = `${uid}:${today}:${posHash}`;
  if (!forceRefresh) {
    const hit = memoryCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      return NextResponse.json(hit.card);
    }
  }

  if (!profile || positions.length === 0) {
    return NextResponse.json(ruleFallback({
      hasPositions: false,
      totalReturn: 0,
      drawdown: 0,
      concentrationLevel: "low",
      sectorLevel: "low",
      topSector: undefined,
      riskLabel: "稳健型",
      tradingFreq: "每月调仓",
      targetReturn: 8,
      maxDrawdown: 20,
    }));
  }

  // 收集上下文
  let hotSectors: { name: string; changePct: number; weekChangePct?: number }[] = [];
  try {
    const market = await getMarketSnapshot(false);
    hotSectors = [...market.sectors].sort((a, b) => b.changePct - a.changePct).slice(0, 6)
      .map((s) => ({ name: s.name, changePct: s.changePct, weekChangePct: s.weekChangePct }));
  } catch { /* ignore */ }

  const diagnosis = diagnosePortfolio(positions, { hotSectors });

  // 异步拉穿透但不阻塞太久（lookthrough 可能很慢，做超时降级）
  let lookthrough = null as Awaited<ReturnType<typeof lookthroughPortfolio>> | null;
  try {
    lookthrough = await Promise.race([
      lookthroughPortfolio(positions),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
  } catch { /* ignore */ }

  const tradingFreq = FREQ_MAP[profile.tradingFrequency] ?? "每月调仓";
  const riskLabel = RISK_MAP[profile.riskLevel] ?? profile.riskLevel;

  const positionLine = positions
    .map((p) => {
      const v = p.shares * p.currentNav;
      const ret = ((p.currentNav - p.costPrice) / p.costPrice) * 100;
      return `· ${p.name}(${p.code})｜类型:${p.category}｜市值 ¥${v.toFixed(0)}｜累计 ${ret >= 0 ? "+" : ""}${ret.toFixed(1)}%`;
    })
    .join("\n");

  const industryLine = lookthrough?.industryItems?.length
    ? `穿透行业分布：${lookthrough.industryItems.slice(0, 5).map((s) => `${s.name} ${s.weight.toFixed(1)}%`).join("、")}`
    : "穿透数据缺失";

  const prompt = `您是一位 10 年实战经验的基金组合经理，正在为客户「${profile.name || "用户"}」做一次专业的资产组合复盘。**直接对客户讲解**，用"您"。

# 客户画像
- 风险偏好：${riskLabel} | 调仓风格：${tradingFreq} | 周期：${profile.investmentHorizon} | 年化目标：${profile.targetReturn}% | 最大回撤容忍：${profile.maxDrawdown}%

# 当前组合
${positionLine}

# 组合体检（量化指标）
- 总市值：¥${diagnosis.summary.totalValue.toFixed(0)}，累计 ${diagnosis.summary.totalReturn >= 0 ? "+" : ""}${diagnosis.summary.totalReturn.toFixed(2)}%
- 集中度：${diagnosis.concentration.detail}
- 板块覆盖：${diagnosis.sectorCoverage.detail}
- 回撤：${diagnosis.drawdown.detail}
- ${industryLine}

# 任务
输出严格 JSON（不要 markdown 代码块）：
{
  "suggestions": [
    "建议1：xxx - 一句具体动作（含权重 % 或基金类别），原因是 xxx。60-110 字。",
    "建议2：xxx - 关注热门板块方向（参考板块分析中"低估 + 上涨且未覆盖"的板块）。60-110 字。"
  ],
  "backtest": [
    "类似配置过去 3-5 年的年化收益、最大回撤、修复期等回测数据。50-90 字。",
    "压力情景：2018 单边下跌 / 2022 调整 / 2015 急跌等场景下当前组合预估回撤。50-90 字。"
  ],
  "risks": [
    "结合当前组合的具体风险点（如：高弹性板块占比 X%，若回撤 -15% 则您的整体净值损失约 Y%）。60-100 字。",
    "调仓代价：赎回费用 / 错过反弹的可能性。50-90 字。"
  ]
}

# 硬性要求
1) **全程用"您 / 您的"**，禁止"用户 / 客户"等第三人称
2) **不要瞎编**：建议必须结合上面给出的具体持仓和组合体检
3) suggestions[0] 是核心动作，必须含权重 % 或具体基金类别；suggestions[1] 必须基于"低估+上涨且未覆盖"逻辑给方向
4) 每段都要带具体数字
5) 板块 / 基金名 / 关键数字用 \`**xxx**\` 加粗
6) ${tradingFreq} 是硬约束：${tradingFreq === "长期持有" ? "禁止短线调仓，重在中长期再平衡" : tradingFreq === "每月调仓" ? "动作粒度月度" : tradingFreq === "每周调仓" ? "可给周度动作" : "可短线但提示频率风险"}
7) 禁绝对化语言（"必然/绝对"），用"可考虑 / 建议留意"`;

  // 速度：用 bulk tier（DeepSeek 优先，明显比 standard claude 快），maxTokens 下调到 1200
  const llm = await llmCall(prompt, { tier: "bulk", maxTokens: 1200, tag: "portfolio-advice" });
  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<{
      suggestions?: string[]; backtest?: string[]; risks?: string[];
    }>(llm.text);
    if (parsed?.suggestions?.length && parsed.backtest?.length && parsed.risks?.length) {
      const card: DecisionCard = {
        suggestions: parsed.suggestions,
        backtest: parsed.backtest,
        risks: parsed.risks,
        source: "llm",
        llm_provider: llm.provider,
        date: today,
      };
      memoryCache.set(cacheKey, { card, ts: Date.now() });
      return NextResponse.json(card);
    }
  }

  console.warn("[portfolio-advice] LLM unavailable, rule fallback:", llm.provider, llm.error);
  const card: DecisionCard = {
    ...ruleFallback({
      hasPositions: true,
      totalReturn: diagnosis.summary.totalReturn,
      drawdown: diagnosis.drawdown.lossWeightedPct,
      concentrationLevel: diagnosis.concentration.level,
      sectorLevel: diagnosis.sectorCoverage.level,
      topSector: diagnosis.sectorCoverage.items[0]?.name,
      riskLabel,
      tradingFreq,
      targetReturn: profile.targetReturn,
      maxDrawdown: profile.maxDrawdown,
    }),
    llm_provider: llm.provider,
    llm_error: llm.error || (llm.text ? "返回内容无法解析为 JSON" : "返回为空"),
    date: today,
  };
  memoryCache.set(cacheKey, { card, ts: Date.now() });
  return NextResponse.json(card);
}
