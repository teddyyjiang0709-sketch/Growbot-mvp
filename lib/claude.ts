import type { UserProfile, FundPosition, KolOpinion, BriefBullet, BriefSection } from "./store";
import type { MarketIndex } from "./marketData";
import { diagnosePortfolio, type PortfolioDiagnosis } from "./agent/diagnosis";
import { llmCall, parseJsonLoose } from "./llm/adapter";

// 板块给 LLM 的输入：估值 + 资金 + 动量 + zone 标签，缺一会导致"只能写涨跌幅"。
interface SectorBrief {
  name: string;
  changePct: number;
  /** 周累计涨跌（%） */
  weekChangePct?: number;
  /** 月累计涨跌（%） */
  monthChangePct?: number;
  peTtm?: number;
  /** PE 历史分位 0..1（来自 Tushare 9 年序列） */
  pePctile?: number;
  /** 近 5 日主力净流入额（元） */
  netInflow5d?: number;
  /** 6 类区域标签（A/B/C/D/E/F/中性） */
  zone?: string;
  /** 估值温度（极热/过热/中性/冷） */
  temperature?: string;
}

export interface PortfolioAnalysisInput {
  profile: UserProfile;
  positions: FundPosition[];
  marketIndices: MarketIndex[];
  sectors: SectorBrief[];
  kolOpinions: KolOpinion[];
  diagnosis?: PortfolioDiagnosis;
  /** 板块数据截止日（YYYY-MM-DD）= T 今日收盘（Tushare sw_daily 最新 trade_date） */
  sectorsAsOf?: string;
  /** 大盘指数的截止日（YYYY-MM-DD），通常是"今天"（实时/盘中数据） */
  marketAsOf?: string;
  /** 持仓诊断数据截止日（YYYY-MM-DD）= T-1（fundgz dwjz 通常滞后一个交易日） */
  portfolioAsOf?: string;
}

export interface BriefSectionsResult {
  market: BriefSection;
  sector: BriefSection;
  sectorWeekly?: BriefSection;
  sectorMonthly?: BriefSection;
  portfolio: BriefSection;
}

/** 简化版交易日判定：周一~周五视为交易日 */
function isWeekday(d: Date): boolean {
  const w = d.getDay();
  return w >= 1 && w <= 5;
}
/** 今日是否本周最后交易日（简化：周五；若周五是法定节假日仍可能误差，但 MVP 可接受） */
export function isLastTradingDayOfWeek(d = new Date()): boolean {
  return d.getDay() === 5;
}
/** 今日是否本月最后交易日（简化：今天是交易日 且 下一个交易日跨月） */
export function isLastTradingDayOfMonth(d = new Date()): boolean {
  if (!isWeekday(d)) return false;
  const next = new Date(d.getTime());
  next.setDate(next.getDate() + 1);
  while (!isWeekday(next)) next.setDate(next.getDate() + 1);
  return next.getMonth() !== d.getMonth();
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
    ? "您暂无持仓"
    : `总市值 ¥${diagnosis.summary.totalValue.toFixed(0)}，今日 ${diagnosis.summary.todayChangePct >= 0 ? "+" : ""}${diagnosis.summary.todayChangePct.toFixed(2)}%，累计 ${diagnosis.summary.totalReturn >= 0 ? "+" : ""}${diagnosis.summary.totalReturn.toFixed(2)}%\n${input.positions.map(fmtPositionLine).join("\n")}`;

  const marketSummary = input.marketIndices
    .map((m) => `${m.name} ${m.current.toFixed(2)} (${m.changePct >= 0 ? "+" : ""}${m.changePct.toFixed(2)}%)`)
    .join("，");

  const sortedSectors = [...input.sectors].sort((a, b) => b.changePct - a.changePct);
  const top3 = sortedSectors.slice(0, 3);
  const realDecliners = sortedSectors.filter((s) => s.changePct < 0).slice(-3).reverse();
  const tail3 = sortedSectors.slice(-3);
  const sectorSummary = realDecliners.length > 0
    ? `领涨板块：${top3.map((s) => `${s.name} ${s.changePct >= 0 ? "+" : ""}${s.changePct}%`).join("、")}；领跌板块（实际下跌）：${realDecliners.map((s) => `${s.name} ${s.changePct}%`).join("、")}`
    : `今日板块全部上涨。涨幅前列：${top3.map((s) => `${s.name} +${s.changePct}%`).join("、")}；涨幅末尾：${tail3.map((s) => `${s.name} +${s.changePct}%`).join("、")}（注意：这些只是涨幅最小，并非下跌）`;

  // ===== 板块全景表（31 行 SW 一级）+ 警惕/埋伏分组 + 资金流极值 =====
  // 给 LLM 喂这些，它才有抓手去写"估值×资金×动量"三合一分析，而不是只围绕日涨跌幅。
  const fmtPct = (v?: number) => v === undefined || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
  const fmtYi = (v?: number) => v === undefined || !Number.isFinite(v) ? "—" : `${v / 1e8 >= 0 ? "+" : ""}${(v / 1e8).toFixed(1)}亿`;
  const fmtPctile = (v?: number) => v === undefined || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(0)}%`;
  const sectorTable = sortedSectors.map((s) =>
    `${s.name} | 日${fmtPct(s.changePct)} | 周${fmtPct(s.weekChangePct)} | 月${fmtPct(s.monthChangePct)} | PE-TTM ${s.peTtm?.toFixed(1) ?? "—"} | 分位${fmtPctile(s.pePctile)} | 5日资金${fmtYi(s.netInflow5d)}${s.zone && s.zone !== "中性" ? ` | ${s.zone}` : ""}${s.temperature && s.temperature !== "中性" ? ` ${s.temperature}` : ""}`
  ).join("\n");

  // 警惕区（zone B/C 或 pePctile>0.85）/ 埋伏区（zone D/F 或 pePctile<0.30）显式列出
  const warningSectors = sortedSectors
    .filter((s) => s.zone === "B_普通过热" || s.zone === "C_危险泡沫" || (s.pePctile !== undefined && s.pePctile > 0.85))
    .slice(0, 6)
    .map((s) => `${s.name}（PE 分位 ${fmtPctile(s.pePctile)}，PE-TTM ${s.peTtm?.toFixed(1) ?? "—"}×，5日资金 ${fmtYi(s.netInflow5d)}）`);
  const ambushSectors = sortedSectors
    .filter((s) => s.zone === "D_强者错杀" || s.zone === "F_待催化" || (s.pePctile !== undefined && s.pePctile < 0.30))
    .slice(0, 6)
    .map((s) => `${s.name}（PE 分位 ${fmtPctile(s.pePctile)}，PE-TTM ${s.peTtm?.toFixed(1) ?? "—"}×，5日资金 ${fmtYi(s.netInflow5d)}）`);

  // 资金流极值 —— LLM 写"资金面"那条 bullet 时必须引用
  const byFlow = [...sortedSectors].filter((s) => s.netInflow5d !== undefined);
  const flowIn = [...byFlow].sort((a, b) => (b.netInflow5d ?? 0) - (a.netInflow5d ?? 0)).slice(0, 3);
  const flowOut = [...byFlow].sort((a, b) => (a.netInflow5d ?? 0) - (b.netInflow5d ?? 0)).slice(0, 3);
  const flowLine = `主力资金流入 Top3：${flowIn.map((s) => `${s.name} ${fmtYi(s.netInflow5d)}`).join("、") || "—"}；流出 Top3：${flowOut.map((s) => `${s.name} ${fmtYi(s.netInflow5d)}`).join("、") || "—"}`;

  // 用户持仓板块覆盖（用于"板块分析"段落里的个性化解读）
  const coverageText = diagnosis.sectorCoverage.items.length === 0
    ? "您暂无持仓"
    : diagnosis.sectorCoverage.items.slice(0, 5).map((s) => {
        const match = sortedSectors.find((x) => x.name.includes(s.name) || s.name.includes(x.name));
        const todayPct = match ? `${match.changePct >= 0 ? "+" : ""}${match.changePct}%` : "—";
        return `${s.name}(占 ${s.weight}%，今日 ${todayPct})`;
      }).join("、");

  // 持仓诊断关键指标
  const drawdownLine = diagnosis.drawdown.lossWeightedPct < 0.01
    ? "今日组合全部浮盈，无回撤拖累"
    : `亏损拖累 ${diagnosis.drawdown.lossWeightedPct.toFixed(1)}%${diagnosis.drawdown.worstFundName ? `，最大拖累 ${diagnosis.drawdown.worstFundName}（${diagnosis.drawdown.worstFundLoss?.toFixed(1)}%）` : ""}`;

  // 今日组合涨跌来源拆解（按权重×当日涨跌排序，找出贡献最大的板块）
  let topContributorText = "无显著拖累";
  if (input.positions.length > 0 && Math.abs(diagnosis.summary.todayChangePct) > 0.05) {
    const contrib: Record<string, number> = {};
    input.positions.forEach((p) => {
      const w = (p.shares * p.currentNav) / diagnosis.summary.totalValue;
      const day = ((p.currentNav - p.previousNav) / p.previousNav) * 100;
      contrib[p.sector] = (contrib[p.sector] ?? 0) + w * day;
    });
    const sortedContrib = Object.entries(contrib).sort((a, b) =>
      diagnosis.summary.todayChangePct < 0 ? a[1] - b[1] : b[1] - a[1]
    );
    if (sortedContrib.length > 0) {
      const [sector, val] = sortedContrib[0];
      const totalAbs = Math.abs(diagnosis.summary.todayChangePct);
      const share = totalAbs > 0 ? Math.round((Math.abs(val) / totalAbs) * 100) : 0;
      topContributorText = `${sector} 贡献 ${share}% 的${diagnosis.summary.todayChangePct < 0 ? "跌幅" : "涨幅"}`;
    }
  }

  const kolSummary = input.kolOpinions.length > 0
    ? input.kolOpinions.slice(0, 6).map((k) => `【${k.kol}/${k.sentiment === "bullish" ? "看多" : k.sentiment === "bearish" ? "看空" : "中性"}】${k.content.slice(0, 80)}`).join("\n")
    : "暂无大V观点";

  const tradingFreq = FREQ_MAP[input.profile.tradingFrequency as keyof typeof FREQ_MAP] || "每月调仓";
  const riskLabel = RISK_MAP[input.profile.riskLevel] ?? input.profile.riskLevel;

  const today = new Date();
  const isWeekEnd = isLastTradingDayOfWeek(today);
  const isMonthEnd = isLastTradingDayOfMonth(today);
  const weekdayName = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][today.getDay()];
  const dateStr = today.toISOString().slice(0, 10);

  // 估值最热/最冷板块（让 LLM 在月度建议中有抓手）
  const topPE = [...input.sectors].filter((s) => s.peTtm && s.peTtm > 0).sort((a, b) => (b.peTtm ?? 0) - (a.peTtm ?? 0)).slice(0, 3);
  const lowPE = [...input.sectors].filter((s) => s.peTtm && s.peTtm > 0).sort((a, b) => (a.peTtm ?? 0) - (b.peTtm ?? 0)).slice(0, 3);
  const valuationLine = `估值最贵：${topPE.map(s => `${s.name} PE ${s.peTtm}×`).join("、") || "—"}；最便宜：${lowPE.map(s => `${s.name} PE ${s.peTtm}×`).join("、") || "—"}`;

  const allSectorNames = sortedSectors.map((s) => s.name).join("、");
  const sectorAsOf = input.sectorsAsOf ?? "上一交易日";
  const portfolioAsOf = input.portfolioAsOf ?? "上一交易日";

  const prompt = `你是 GrowBot 投顾首席分析师，**直接对客户讲解**。请基于下方数据生成简报，要求**深度分析**：每段都给出可执行的结论，并用 2-3 条要点展开原因/数据/逻辑。

# 🚨 严格数据使用约束（违反会导致整段被废弃）

## 数据时点（三段分别按以下日期口径，不要混用！）
- **市场简评（market）**：大盘指数为今天的**实时/盘中**数据，可说"今日"。
- **板块分析（sector）**：申万一级行业为 **${sectorAsOf} 收盘**（T 日）。**禁止**说"今日"或"当日"，必须明确写出"${sectorAsOf} 收盘"。
- **持仓诊断（portfolio）**：基金净值为 **${portfolioAsOf} 收盘**（T-1，比板块滞后一个交易日，因 fundgz dwjz 推送时序差异）。**禁止**说"今日"，必须明确写出"${portfolioAsOf} 收盘"。

## 通用约束
1. **板块名只能从下方"板块表现"和"板块估值参考"列表中挑选**，**不要**杜撰未在数据中出现的板块（例如"军工电子""传媒影视"等如果不在列表中就不能用）
2. **涨跌幅必须严格使用提供的数字**，不要自己编造或四舍五入到误差超过 0.1%
3. **数字必须带符号**：板块/基金涨跌幅、收益金额必须明确带 + / - 号。**目标收益率、调仓比例、仓位占比、收益区间不加符号**（如"目标年化 15%"、"建议加仓 5%"）。
4. 列表中**实际存在的板块**：${allSectorNames}

# 当前时间上下文
日期：${dateStr} (${weekdayName})
本周最后交易日：${isWeekEnd ? "是" : "否"}
本月最后交易日：${isMonthEnd ? "是" : "否"}

# 输入数据

【客户画像（您正在面对的这位客户）】
风险偏好：${riskLabel} | 调仓风格：${tradingFreq} | 投资周期：${input.profile.investmentHorizon} | 目标年化：${input.profile.targetReturn}% | 最大可承受回撤：${input.profile.maxDrawdown}%

【您当前的持仓（基金净值口径：${portfolioAsOf} 收盘）】
${portfolioSummary}

【组合体检（${portfolioAsOf} 收盘口径，T-1）】
集中度：${diagnosis.concentration.detail}
板块覆盖：${diagnosis.sectorCoverage.detail}
回撤：${drawdownLine}
${portfolioAsOf} 涨跌主要来源：${topContributorText}

【大盘行情（实时/盘中）】
${marketSummary}

【板块表现概要（${sectorAsOf} 收盘）】
${sectorSummary}

【板块估值参考（${sectorAsOf} 收盘）】
${valuationLine}

【主力资金流向（${sectorAsOf} 前 5 个交易日累计）】
${flowLine}

【过热警惕区（zone=B/C 或 PE 分位 >85%）】
${warningSectors.length > 0 ? warningSectors.join("\n") : "暂无明显过热板块"}

【低估埋伏区（zone=D/F 或 PE 分位 <30%）】
${ambushSectors.length > 0 ? ambushSectors.join("\n") : "暂无明显低估板块"}

【SW 一级 31 个板块全景（${sectorAsOf} 收盘；列：板块 | 日 | 周 | 月 | PE-TTM | PE 分位 | 5日主力资金 | zone/温度）】
${sectorTable}

【您持仓覆盖的板块（${sectorAsOf} 收盘涨跌）】
${coverageText}

【大V/机构观点】
${kolSummary}

# 输出要求

严格 JSON（不要 markdown，不要 \`\`\` 包裹）：

{
  "market": {
    "title": "市场简评",
    "summary": "一句话核心结论（含具体指数与涨跌方向，使用'今日'/'最新'措辞）。15-30 字。",
    "bullets": [
      {"type":"fact","text":"指数变化：主要指数表现 + 成交量/北向资金等资金面数据。以「指数变化：」开头。50-80 字。"},
      {"type":"inference","text":"原因分析：基本面/情绪面/资金面 三维度中至少 2 维的原因，含具体催化剂或事件。以「原因分析：」开头。50-90 字。"}
    ]
  },
  "sector": {
    "title": "板块分析",
    "summary": "一句话点出 ${sectorAsOf} 收盘的板块格局（领涨 X 领跌 Y，分化/同涨同跌；含一条估值或资金面线索）。20-35 字。**必须**含'${sectorAsOf} 收盘'字样，**禁止**使用'今日'。",
    "bullets": [
      {"type":"fact","text":"领涨板块：${sectorAsOf} 收盘涨跌幅 + 引用「板块全景表」给出的 PE 分位或 PE-TTM + 5 日主力资金 + 周/月动量（4 类信号至少凑齐 3 类，禁止只讲涨跌幅）+ 驱动逻辑（政策/题材/业绩）。以「领涨板块：」开头。80-130 字。"},
      {"type":"fact","text":"领跌板块：${sectorAsOf} 收盘涨跌幅 + PE/分位 + 5 日资金 + 周/月动量 + 下跌原因。如全涨则改述涨幅末尾。以「领跌板块：」开头。80-130 字。"},
      {"type":"inference","text":"资金面：必须引用「主力资金流向」里的具体板块和净流入/流出金额（X 亿），点出资金从哪流向哪、是否高低估之间切换、您持仓覆盖板块在资金面上的表现。以「资金面：」开头。80-130 字。"},
      {"type":"advice","text":"机会与风险：从「过热警惕区」挑 1 个对应给出减仓动作 + 从「低估埋伏区」挑 1 个对应给出分批建仓动作，均需注明仓位区间。结合您 ${riskLabel} ${tradingFreq} 风格。以「机会与风险：」开头。100-160 字。"}
    ]
  },
  "portfolio": {
    "title": "持仓诊断",
    "summary": "您的组合在 ${portfolioAsOf} 收盘 [涨/跌] X.X%，主要来自[板块或基金]，贡献 [N]% 的[涨/跌]幅。30-50 字。**必须**含'${portfolioAsOf} 收盘'字样，**禁止**使用'今日'。",
    "bullets": [
      {"type":"fact","text":"涨跌拆解：${portfolioAsOf} 收盘哪只基金/哪个板块拖累或贡献最多，含具体百分比 / 金额。以「涨跌拆解：」开头。50-90 字。"},
      {"type":"inference","text":"调整判断：是否仍在您的风险范围内、距您的目标配置偏离多少、要不要赎回或加仓。结合 ${riskLabel} + ${tradingFreq}。以「调整判断：」开头。60-110 字。"},
      {"type":"inference","text":"模拟备选：如赎回后风险/收益预估，或集中度过高时的分散方向（具体板块）。可选。以「模拟备选：」开头。50-90 字。"}
    ]
  }${isWeekEnd ? `,
  "sectorWeekly": {
    "title": "周板块分析",
    "summary": "本周板块强弱概览（连涨 X 周板块 / 持续走弱板块）。15-30 字。",
    "bullets": [
      {"type":"fact","text":"本周累计涨幅前 3 / 跌幅前 3，含周线涨跌幅。50-80 字。"},
      {"type":"inference","text":"驱动这波轮动的核心原因（流动性/政策/海外/季报）+ 资金面（融资余额、ETF 申赎）。60-100 字。"},
      {"type":"inference","text":"下周展望：是否延续、需关注的事件/数据。60-90 字。"}
    ]
  }` : ""}${isMonthEnd ? `,
  "sectorMonthly": {
    "title": "月板块分析",
    "summary": "本月板块整体格局（结构性/普涨/普跌），并指出长期视角的方向。20-40 字。",
    "bullets": [
      {"type":"fact","text":"月度涨幅前 3 / 跌幅前 3 板块，含月线涨跌幅；与上月对比的轮动方向。60-100 字。"},
      {"type":"inference","text":"估值视角：哪些板块经过本月调整后估值进入历史低位（投资机会）、哪些进入高位（风险）。50-90 字。"},
      {"type":"advice","text":"明确建议：建议加配的 1-2 个板块（含原因），建议减配的 1-2 个板块（含原因）。结合 ${riskLabel} ${tradingFreq} 风格。80-130 字。"}
    ]
  }` : ""}
}

# 硬性要求
1) **直接对客户讲解**：全文使用"您 / 您的"，禁止"用户 / 客户"等第三人称转述。
2) **每段 summary 是一句话核心结论**，前端会以 emoji + 加粗的"标题结论"样式展示，bullets 作为展开分析。summary 要短而锐利。
3) **持仓诊断 summary**：必须包含"您的组合在 ${portfolioAsOf} 收盘 涨/跌 X%"+"主要来源"。详细判断写在 bullets 里。**禁止使用"今日"**（这段数据是 T-1 收盘，不是实时）。
4) **板块分析层级**：今日板块分析必出；周板块分析仅 isWeekEnd=true 时输出 sectorWeekly；月板块分析仅 isMonthEnd=true 时输出 sectorMonthly。否则**不要包含**这些字段。
5) **深度要求**：每个 bullet 必须有 (a) 具体数字，(b) 一个原因或机制（不是"受市场情绪影响"这种空话），(c) 与您的决策相关的信息。
6) **bullet 必须以指定小标题开头**（如"指数变化："、"原因分析："），前端会把小标题用蓝色加粗渲染。
7) 关键板块名 / 基金名 用 \`**xxx**\` 加粗（仅用于真正想强调的关键词；不要包到数字/百分比/指数点位上）。
8) 您的调仓风格 ${tradingFreq} 是硬约束：${tradingFreq === "长期持有" ? "禁止建议短线/日内调仓" : tradingFreq === "每月调仓" ? "动作粒度为月度，不给日内操作" : tradingFreq === "每周调仓" ? "可给周度动作" : "可给短线动作但提示频率风险"}。
9) 严禁编造数据；若信息缺失，写"信息不足以判断"。
10) 严禁绝对化语言（"必然/绝对"等），用"建议留意/可关注/可考虑"。`;

  const llm = await llmCall(prompt, { tier: "standard", maxTokens: 5000, tag: "daily-brief" });
  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<BriefSectionsResult>(llm.text);
    if (parsed?.market?.bullets && parsed.sector?.bullets && parsed.portfolio?.bullets) {
      const hallucinated = findHallucinatedSectors(parsed, sortedSectors.map((s) => s.name));
      if (hallucinated.length > 0) {
        console.warn("[generateDailyBrief] LLM hallucinated sectors not in whitelist:", hallucinated, "→ retry once");
        // 尝试再调一次，给 LLM 明确指出哪些名字不允许
        const retryPrompt = `${prompt}\n\n# ⚠ 上次输出违规（严禁再犯）\n你之前生成的内容里出现了不在白名单的板块名：${hallucinated.join("、")}。**这些名字绝对不能出现在输出中**。请重新生成，只使用白名单里的名字。`;
        const retry = await llmCall(retryPrompt, { tier: "standard", maxTokens: 5000, tag: "daily-brief-retry" });
        if (retry.text && !retry.error) {
          const reparsed = parseJsonLoose<BriefSectionsResult>(retry.text);
          if (reparsed?.market?.bullets && reparsed.sector?.bullets && reparsed.portfolio?.bullets) {
            const stillHallucinated = findHallucinatedSectors(reparsed, sortedSectors.map((s) => s.name));
            if (stillHallucinated.length === 0) return reparsed;
            console.warn("[generateDailyBrief] retry still hallucinated:", stillHallucinated, "→ rule fallback");
          }
        }
      } else {
        return parsed;
      }
    }
  }
  console.warn("[generateDailyBrief] LLM unavailable, rule fallback:", llm.provider, llm.error || "invalid JSON");
  return ruleFallback(input, diagnosis, isWeekEnd, isMonthEnd);
}

/**
 * 扫描 LLM 输出里的"板块名"是否在白名单。
 *
 * 用一组高风险的细分板块关键词（肉鸡养殖、CPO、光伏组件 等）做反向匹配——
 * 如果文本中出现某个 N>=3 中文短语，且它不是白名单里任何一个板块的子串/超串，
 * 且它出现在"板块"上下文里（"领涨板块"、"领跌板块"、"持仓覆盖" 附近），就标为幻觉。
 *
 * 简化版：只在 sector section 里扫描，逐字匹配是否包含白名单外的"X 板块/X 行业/X 链/X 概念"。
 */
function findHallucinatedSectors(result: BriefSectionsResult, whitelist: string[]): string[] {
  const wl = new Set(whitelist);
  const text = [
    result.sector?.summary ?? "",
    ...(result.sector?.bullets ?? []).map((b) => b.text),
    result.sectorWeekly?.summary ?? "",
    ...(result.sectorWeekly?.bullets ?? []).map((b) => b.text),
    result.sectorMonthly?.summary ?? "",
    ...(result.sectorMonthly?.bullets ?? []).map((b) => b.text),
  ].join(" ");

  // 只抓 LLM 用 `**xxx**` 显式加粗的"板块/基金"名 —— prompt 已要求只在真正强调时加粗
  const candidates = new Set<string>();
  const boldRe = /\*\*([一-龥A-Za-z0-9]{2,12})\*\*/g;
  let m: RegExpExecArray | null;
  while ((m = boldRe.exec(text)) !== null) candidates.add(m[1]);

  // 排除：常见非板块短语（情绪词 / 涨跌方向词 / 量级词 / 指数 / 基金类）
  const FILLER = /^(领涨|领跌|涨幅|跌幅|强势|弱势|温和|微涨|微跌|逆势|顺势|领先|落后|分化|普涨|普跌|震荡|低估|高估|过热|周期|价值|成长|防御|进攻|蓝筹|题材|主线|风格|低估值|高估值|大盘|小盘|中盘|大幅|小幅|当前|今日|此前|近期|未来|建议|关注|配置|减配|加配|考虑|留意|过热警惕区|低估埋伏区|警惕区|埋伏区|强者突破|强者错杀|价值陷阱|危险泡沫|待催化|普通过热|分位|资金面|动量|估值|净流入|净流出)$/;
  const NON_SECTOR = /(基金|指数|股份|集团|公司|沪深|科创|创业板|上证|恒生|纳指|美股|港股|ETF|联接|主题|混合|股票)/;

  const bad: string[] = [];
  for (const c of candidates) {
    if (wl.has(c)) continue;
    if (FILLER.test(c)) continue;
    if (NON_SECTOR.test(c)) continue;
    // 是某个白名单的子串（如"半导体" ⊂ "半导体设备"），或反之，都放过
    let related = false;
    for (const w of wl) {
      if (w.includes(c) || c.includes(w)) { related = true; break; }
    }
    if (related) continue;
    bad.push(c);
  }
  return bad;
}

// 规则兜底：LLM 失败时基于诊断结果合成 bullet（借鉴 InvestAssist 规则降级）
function ruleFallback(
  input: PortfolioAnalysisInput,
  d: PortfolioDiagnosis,
  isWeekEnd = false,
  isMonthEnd = false,
): BriefSectionsResult {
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

  const sectorDateLabel = input.sectorsAsOf ?? "上一交易日";
  const portfolioDateLabel = input.portfolioAsOf ?? "上一交易日";

  const sector: BriefSection = {
    title: "板块分析",
    summary: top3.length === 0
      ? "板块数据加载中"
      : allUp
      ? `${sectorDateLabel} 收盘板块全线上涨，**${top3[0].name}** 领涨 +${top3[0].changePct}%。可关注上涨延续性，避免追高低质资产。`
      : `${sectorDateLabel} 收盘 **${top3[0].name}** 领涨 +${top3[0].changePct}%；${realDecliners.length > 0 ? `**${realDecliners[0].name}** 领跌 ${realDecliners[0].changePct}%` : "其余涨幅靠后"}。建议关注主线方向。`,
    bullets: [
      { type: "fact", text: `涨幅前三：${top3.map(s => `${s.name} +${s.changePct}%`).join("、")}` },
      allUp
        ? { type: "fact", text: `涨幅末位（注意：仍上涨）：${tail3.map(s => `${s.name} +${s.changePct}%`).join("、")}` }
        : { type: "fact", text: `跌幅前三：${realDecliners.length > 0 ? realDecliners.map(s => `${s.name} ${s.changePct}%`).join("、") : "无下跌板块"}` },
    ],
  };

  const today = d.summary.todayChangePct;
  const direction = today < -0.05 ? "下跌" : today > 0.05 ? "上涨" : "持平";
  const portfolio: BriefSection = {
    title: "持仓诊断",
    summary: input.positions.length === 0
      ? "暂无持仓，先去「持仓」录入基金后再来生成诊断。"
      : `您的组合在 ${portfolioDateLabel} 收盘 ${direction} **${today >= 0 ? "+" : ""}${today.toFixed(2)}%**，主要来自${d.sectorCoverage.items[0]?.name ?? "持仓"}。${tradingFreq === "长期持有" ? "属正常波动，按长期持有节奏不建议调整。" : tradingFreq === "每月调仓" ? "若仍在风险范围内，可继续观察月度复盘节奏。" : "建议留意是否触及您的回撤阈值。"}`,
    bullets: [
      { type: "fact", text: input.positions.length === 0 ? "暂无持仓" : `总市值 **¥${d.summary.totalValue.toFixed(0)}**，累计 ${d.summary.totalReturn >= 0 ? "+" : ""}${d.summary.totalReturn.toFixed(2)}%，最大拖累：${d.drawdown.worstFundName ?? "无"}` },
      { type: "inference", text: d.concentration.detail },
    ],
  };

  const result: BriefSectionsResult = { market, sector, portfolio };

  if (isWeekEnd && top3.length > 0) {
    result.sectorWeekly = {
      title: "周板块分析",
      summary: `本周板块强弱分化，**${top3[0].name}** 居于强势位。`,
      bullets: [
        { type: "fact", text: `今日涨幅前三：${top3.map(s => `**${s.name}** ${s.changePct >= 0 ? "+" : ""}${s.changePct}%`).join("、")}` },
        { type: "inference", text: "下周关注催化剂：政策窗口期与季报披露节奏，资金面以北向和融资余额为主要观察口径。" },
      ],
    };
  }

  if (isMonthEnd && top3.length > 0) {
    result.sectorMonthly = {
      title: "月板块分析",
      summary: `本月板块呈结构性分化，关注估值与轮动方向。`,
      bullets: [
        { type: "fact", text: `今日涨幅前三：${top3.map(s => `**${s.name}** ${s.changePct >= 0 ? "+" : ""}${s.changePct}%`).join("、")}` },
        { type: "inference", text: "估值视角：建议留意经过本月调整后回到历史中低位的板块（如医药、银行等防御型）。" },
        { type: "advice", text: `结合 ${tradingFreq} 风格，可考虑小幅调仓至估值低位、基本面改善的板块；减配过热板块。` },
      ],
    };
  }

  return result;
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
  const llm = await llmCall(prompt, { tier: "bulk", maxTokens: 200, tag: "kol-opinion" });
  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<{ sentiment: "bullish" | "bearish" | "neutral"; topics: string[]; summary: string }>(llm.text);
    if (parsed) return parsed;
  }
  return { sentiment: "neutral", topics: [], summary: content.slice(0, 30) };
}

export type { BriefBullet };
