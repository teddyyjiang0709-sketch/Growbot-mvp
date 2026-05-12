import type { UserProfile, FundPosition, KolOpinion, BriefBullet, BriefSection } from "./store";
import type { MarketIndex } from "./marketData";
import { diagnosePortfolio, type PortfolioDiagnosis } from "./agent/diagnosis";
import { llmCall, parseJsonLoose } from "./llm/adapter";

// 简化版板块结构（claude 只需要 name + changePct）
interface SectorBrief { name: string; changePct: number }

export interface PortfolioAnalysisInput {
  profile: UserProfile;
  positions: FundPosition[];
  marketIndices: MarketIndex[];
  sectors: SectorBrief[];
  kolOpinions: KolOpinion[];
  diagnosis?: PortfolioDiagnosis;
}

export interface BriefSectionsResult {
  market: BriefSection;
  sector: BriefSection;
  portfolio: BriefSection;
}

function fmtPositionLine(p: FundPosition) {
  const value = p.shares * p.currentNav;
  const ret = ((p.currentNav - p.costPrice) / p.costPrice) * 100;
  const dayChange = ((p.currentNav - p.previousNav) / p.previousNav) * 100;
  return `- ${p.name}(${p.code}/${p.category}/${p.sector}): 持${p.shares.toFixed(0)}份 @${p.currentNav.toFixed(4)}, 今日 ${dayChange >= 0 ? "+" : ""}${dayChange.toFixed(2)}%, 累计 ${ret >= 0 ? "+" : ""}${ret.toFixed(2)}%, 市值 ¥${value.toFixed(0)}`;
}

const RISK_MAP = { conservative: "保守型", moderate: "稳健型", aggressive: "进取型" } as const;
const FREQ_MAP = { rarely: "长期持有", monthly: "每月调仓", weekly: "每周调仓", daily: "每天调仓" } as const;

export async function generateDailyBrief(input: PortfolioAnalysisInput): Promise<BriefSectionsResult> {
  const diagnosis = input.diagnosis ?? diagnosePortfolio(input.positions);

  const portfolioSummary = input.positions.length === 0
    ? "暂无持仓"
    : `总市值 ¥${diagnosis.summary.totalValue.toFixed(0)}，今日 ${diagnosis.summary.todayChangePct >= 0 ? "+" : ""}${diagnosis.summary.todayChangePct.toFixed(2)}%，累计 ${diagnosis.summary.totalReturn >= 0 ? "+" : ""}${diagnosis.summary.totalReturn.toFixed(2)}%\n${input.positions.map(fmtPositionLine).join("\n")}`;

  const marketSummary = input.marketIndices
    .map((m) => `${m.name} ${m.current.toFixed(2)} (${m.changePct >= 0 ? "+" : ""}${m.changePct.toFixed(2)}%)`)
    .join("，");

  // 修复 bug：当所有板块都涨/都跌时，"领跌"标签会引起歧义
  // 显式分类：实际下跌的板块 vs 涨幅最小的板块
  const sortedSectors = [...input.sectors].sort((a, b) => b.changePct - a.changePct);
  const top3 = sortedSectors.slice(0, 3);
  const realDecliners = sortedSectors.filter((s) => s.changePct < 0).slice(-3).reverse();
  const tail3 = sortedSectors.slice(-3); // 涨幅末尾（不一定下跌）
  const sectorSummary = realDecliners.length > 0
    ? `领涨板块：${top3.map((s) => `${s.name} ${s.changePct >= 0 ? "+" : ""}${s.changePct}%`).join("、")}；领跌板块（实际下跌）：${realDecliners.map((s) => `${s.name} ${s.changePct}%`).join("、")}`
    : `今日板块全部上涨。涨幅前列：${top3.map((s) => `${s.name} +${s.changePct}%`).join("、")}；涨幅末尾：${tail3.map((s) => `${s.name} +${s.changePct}%`).join("、")}（注意：这些只是涨幅最小，并非下跌）`;

  const kolSummary = input.kolOpinions.length > 0
    ? input.kolOpinions.slice(0, 6).map((k) => `【${k.kol}/${k.sentiment === "bullish" ? "看多" : k.sentiment === "bearish" ? "看空" : "中性"}】${k.content.slice(0, 80)}`).join("\n")
    : "暂无大V观点";

  const diagnosisSummary = `集中度：${diagnosis.concentration.detail} | 板块覆盖：${diagnosis.sectorCoverage.detail} | 回撤：${diagnosis.drawdown.detail}`;

  const tradingFreq = FREQ_MAP[input.profile.tradingFrequency as keyof typeof FREQ_MAP] || "每月调仓";

  const prompt = `你是 GrowBot 投顾首席分析师。请按"先结论后依据"的格式生成精简简报。

# 任务
为用户输出 3 段：市场简评、板块分析、持仓诊断。每段先给一句话核心结论（summary），再给 2 个 bullet 作为依据。

# 输入数据

【用户】
风险：${RISK_MAP[input.profile.riskLevel] ?? input.profile.riskLevel} | 风格：${tradingFreq} | 周期：${input.profile.investmentHorizon} | 目标：${input.profile.targetReturn}% | 最大回撤：${input.profile.maxDrawdown}%

【持仓】
${portfolioSummary}

【组合体检】
${diagnosisSummary}

【市场行情】
${marketSummary}

【板块表现】
${sectorSummary}

【大V/机构观点】
${kolSummary}

# 输出要求

输出严格 JSON（不要 markdown）：

{
  "market": {
    "title": "市场简评",
    "summary": "一句话核心结论 + 给${tradingFreq}用户的关键建议（30-50字，可执行）",
    "bullets": [
      {"type":"fact","text":"具体指数数据支撑（含百分比）"},
      {"type":"inference","text":"判断依据：风格 / 强弱 / 资金面"}
    ]
  },
  "sector": {
    "title": "板块分析",
    "summary": "一句话总结今日板块格局 + 对应到用户该如何应对（30-50字）",
    "bullets": [
      {"type":"fact","text":"领涨板块及逻辑（题材还是业绩驱动）"},
      {"type":"fact","text":"领跌或低估板块（如全部上涨则改述涨幅末尾）"}
    ]
  },
  "portfolio": {
    "title": "持仓诊断",
    "summary": "一句话总评：当前组合最值得关注的点 + 行动方向（30-50字）",
    "bullets": [
      {"type":"fact","text":"关键事实：总市值/今日变化/最大权重基金及表现"},
      {"type":"inference","text":"风险或机会判断（结合体检）+ 风格是否匹配市场"}
    ]
  }
}

# 硬性要求
1) **summary 是最重要的**：必须是结论 + 行动建议，前端会把它蓝色加粗显示。不要套话，必须有具体动作或方向。
2) bullets 只用 fact 或 inference 类型，**不要** advice 类型（因为 summary 已含建议）
3) 每个 bullet 30-60 字，要有数字支撑
4) 关键数字 / 百分比 / 基金名 用 **加粗** 标注（前端会识别 ** 包裹的部分）
5) "${tradingFreq}" 风格硬约束：${tradingFreq === "长期持有" ? "禁止给调仓动作，summary 强调持有信心或长期视角" : tradingFreq === "每月调仓" ? "summary 给月度级别动作，不要追涨杀跌" : tradingFreq === "每周调仓" ? "summary 给周度级别动作" : "可给短线动作，但提示频率风险"}
6) 严禁绝对化语言；建议用"可考虑/可关注/建议留意/警惕"
7) **板块分析**：注意输入的板块描述，如果今天板块全部上涨，不要说"领跌"，要按输入的口径如实陈述
8) 严禁编造数据；如果信息不足，明说"信息不足以判断"`;

  const llm = await llmCall(prompt, { tier: "standard", maxTokens: 3000 });
  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<BriefSectionsResult>(llm.text);
    if (parsed?.market?.bullets && parsed.sector?.bullets && parsed.portfolio?.bullets) {
      return parsed;
    }
  }
  console.warn("[generateDailyBrief] LLM unavailable, rule fallback:", llm.provider, llm.error || "invalid JSON");
  return ruleFallback(input, diagnosis);
}

// 规则兜底：LLM 失败时基于诊断结果合成 bullet（借鉴 InvestAssist 规则降级）
function ruleFallback(input: PortfolioAnalysisInput, d: PortfolioDiagnosis): BriefSectionsResult {
  const tradingFreq = FREQ_MAP[input.profile.tradingFrequency as keyof typeof FREQ_MAP] || "每月调仓";
  const sortedIdx = [...input.marketIndices].sort((a, b) => b.changePct - a.changePct);
  const sortedSec = [...input.sectors].sort((a, b) => b.changePct - a.changePct);
  const top3 = sortedSec.slice(0, 3);
  const allUp = input.sectors.length > 0 && input.sectors.every((s) => s.changePct >= 0);
  const realDecliners = sortedSec.filter((s) => s.changePct < 0).slice(-3).reverse();
  const tail3 = sortedSec.slice(-3);

  const marketAdvice = tradingFreq === "长期持有"
    ? "长期持有风格下，建议忽略当日波动，按月度复盘节奏即可"
    : tradingFreq === "每月调仓"
    ? "维持月度调仓节奏，今日波动不构成调仓信号"
    : tradingFreq === "每周调仓"
    ? "继续观察周线走势，不必单日追加动作"
    : "短线节奏可关注上方阻力，控制仓位";

  const market: BriefSection = {
    title: "市场简评",
    summary: sortedIdx.length === 0
      ? "数据加载中"
      : sortedIdx[0].changePct > 0.5
      ? `市场整体偏强（最强 **${sortedIdx[0].name} +${sortedIdx[0].changePct}%**），${marketAdvice}`
      : sortedIdx[sortedIdx.length - 1].changePct < -0.5
      ? `市场整体偏弱（最弱 **${sortedIdx[sortedIdx.length - 1].name} ${sortedIdx[sortedIdx.length - 1].changePct}%**），${marketAdvice}`
      : `市场维持震荡格局，${marketAdvice}`,
    bullets: [
      { type: "fact", text: input.marketIndices.length > 0 ? `主要指数：${input.marketIndices.slice(0, 5).map(m => `${m.name} ${m.changePct >= 0 ? "+" : ""}${m.changePct.toFixed(2)}%`).join("、")}` : "暂无指数数据" },
      { type: "inference", text: "板块轮动较快，单日波动主要反映情绪面，趋势需结合周线判断" },
    ],
  };

  const sector: BriefSection = {
    title: "板块分析",
    summary: top3.length === 0
      ? "板块数据加载中"
      : allUp
      ? `今日板块全线上涨，**${top3[0].name}** 领涨 +${top3[0].changePct}%。可关注上涨延续性，避免追高低质资产。`
      : `**${top3[0].name}** 领涨 +${top3[0].changePct}%；${realDecliners.length > 0 ? `**${realDecliners[0].name}** 领跌 ${realDecliners[0].changePct}%` : "其余涨幅靠后"}。建议关注主线方向。`,
    bullets: [
      { type: "fact", text: `涨幅前三：${top3.map(s => `${s.name} +${s.changePct}%`).join("、")}` },
      allUp
        ? { type: "fact", text: `涨幅末位（注意：仍上涨）：${tail3.map(s => `${s.name} +${s.changePct}%`).join("、")}` }
        : { type: "fact", text: `跌幅前三：${realDecliners.length > 0 ? realDecliners.map(s => `${s.name} ${s.changePct}%`).join("、") : "无下跌板块"}` },
    ],
  };

  const topAction = d.actions[0];
  const portfolio: BriefSection = {
    title: "持仓诊断",
    summary: input.positions.length === 0
      ? "暂无持仓，先去「持仓」录入基金"
      : `${topAction ? topAction.title + "：" + topAction.detail.slice(0, 35) : "组合结构正常"}`,
    bullets: [
      { type: "fact", text: input.positions.length === 0 ? "暂无持仓" : `总市值 **¥${d.summary.totalValue.toFixed(0)}**，今日 ${d.summary.todayChangePct >= 0 ? "+" : ""}${d.summary.todayChangePct.toFixed(2)}%，累计 ${d.summary.totalReturn >= 0 ? "+" : ""}${d.summary.totalReturn.toFixed(2)}%` },
      { type: "inference", text: d.concentration.detail },
    ],
  };

  return { market, sector, portfolio };
}

export async function analyzeKolOpinion(content: string, kolName: string): Promise<{
  sentiment: "bullish" | "bearish" | "neutral";
  topics: string[];
  summary: string;
}> {
  const prompt = `分析以下大V观点，提取关键信息。直接输出JSON：
{"sentiment":"bullish/bearish/neutral","topics":["话题1","话题2"],"summary":"一句话总结，30字以内"}

大V：${kolName}
内容：${content}`;
  const llm = await llmCall(prompt, { tier: "bulk", maxTokens: 200 });
  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<{ sentiment: "bullish" | "bearish" | "neutral"; topics: string[]; summary: string }>(llm.text);
    if (parsed) return parsed;
  }
  return { sentiment: "neutral", topics: [], summary: content.slice(0, 30) };
}

export type { BriefBullet };
