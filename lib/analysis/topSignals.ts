// 顶部 8 维信号（在你 Excel "顶部信号量化检验" 6 维基础上扩展）
// 1. 沪深300 PE-TTM 分位 > 80%
// 2. 创业板/科创 PB 分位突破历史高位
// 3. 融资融券绝对值（场外配资氛围）
// 4. 融资买入 / 总成交额 > 0.15（散户主导）
// 5. 单日成交额破历史新高 > 4 万亿
// 6. 散户开户 / 媒体氛围
// 新增：
// 7. ERP 股债性价比（沪深300股息率 - 10Y 国债收益率）位于历史 20% 分位以下 → 股票贵
// 8. 公募新发权益月度规模 > 1500 亿（爆款顶部信号）

export type SignalState = "支持顶部" | "部分支持" | "不支持" | "数据缺失";

export interface SignalRow {
  id: number;
  name: string;
  threshold: string;
  current: string;
  state: SignalState;
  source: string;
  note?: string;
}

export interface TopSignalsInput {
  hs300PePctile?: number;        // 0..1
  chinextPbPctile?: number;
  marginAbs?: number;            // 单位：亿元
  marginRatio?: number;          // 融资买入/总成交，0..1
  dailyTurnover?: number;        // 单日成交额，亿元
  retailHeat?: "high" | "medium" | "low";
  erpPctile?: number;            // 0..1，越低代表股票相对国债越贵
  fundIssue30d?: number;         // 近 30 日权益基金新发，亿元
}

export interface TopSignalsResult {
  rows: SignalRow[];
  /** 8 维中"支持顶部"的数量（部分支持算 0.5） */
  score: number;
  /** 综合判定文字 */
  verdict: string;
}

function s(state: SignalState): SignalState { return state; }

export function evaluateTopSignals(x: TopSignalsInput): TopSignalsResult {
  const rows: SignalRow[] = [];
  let score = 0;

  // 1. 沪深300 PE 分位
  {
    const v = x.hs300PePctile;
    let state: SignalState = "数据缺失";
    if (v !== undefined) {
      state = v > 0.80 ? "支持顶部" : v > 0.60 ? "部分支持" : "不支持";
    }
    score += weight(state);
    rows.push({
      id: 1, name: "沪深300 PE-TTM 分位",
      threshold: "> 80% 分位",
      current: v !== undefined ? `${(v * 100).toFixed(1)}%` : "—",
      state, source: "Tushare/AKShare", note: "近 9-10 年滚动",
    });
  }

  // 2. 创业板/科创 PB 分位
  {
    const v = x.chinextPbPctile;
    let state: SignalState = "数据缺失";
    if (v !== undefined) state = v > 0.85 ? "支持顶部" : v > 0.65 ? "部分支持" : "不支持";
    score += weight(state);
    rows.push({
      id: 2, name: "创业板/科创 PB 分位",
      threshold: "突破历史新高（>85%）",
      current: v !== undefined ? `${(v * 100).toFixed(1)}%` : "—",
      state, source: "Tushare/AKShare",
    });
  }

  // 3. 融资融券绝对值
  {
    const v = x.marginAbs;
    let state: SignalState = "数据缺失";
    if (v !== undefined) state = v > 18000 ? "支持顶部" : v > 14000 ? "部分支持" : "不支持";
    score += weight(state);
    rows.push({
      id: 3, name: "两融余额（亿元）",
      threshold: "> 1.8 万亿（散户杠杆失控）",
      current: v !== undefined ? v.toFixed(0) : "—",
      state, source: "AKShare stock_margin_*",
    });
  }

  // 4. 融资买入占成交比
  {
    const v = x.marginRatio;
    let state: SignalState = "数据缺失";
    if (v !== undefined) state = v > 0.15 ? "支持顶部" : v > 0.12 ? "部分支持" : "不支持";
    score += weight(state);
    rows.push({
      id: 4, name: "融资买入额 / 总成交额",
      threshold: "> 15%",
      current: v !== undefined ? `${(v * 100).toFixed(1)}%` : "—",
      state, source: "AKShare",
    });
  }

  // 5. 单日成交额破新高
  {
    const v = x.dailyTurnover;
    let state: SignalState = "数据缺失";
    if (v !== undefined) state = v > 40000 ? "支持顶部" : v > 32000 ? "部分支持" : "不支持";
    score += weight(state);
    rows.push({
      id: 5, name: "全 A 单日成交额（亿元）",
      threshold: "> 4 万亿",
      current: v !== undefined ? v.toFixed(0) : "—",
      state, source: "东财",
    });
  }

  // 6. 散户开户 / 媒体氛围
  {
    const v = x.retailHeat;
    let state: SignalState = "数据缺失";
    if (v !== undefined) state = v === "high" ? "支持顶部" : v === "medium" ? "部分支持" : "不支持";
    score += weight(state);
    rows.push({
      id: 6, name: "散户开户/媒体情绪",
      threshold: "全民炒股氛围",
      current: v ?? "—",
      state, source: "中证登 + 百度指数",
    });
  }

  // 7. ERP 股债性价比
  {
    const v = x.erpPctile;
    let state: SignalState = "数据缺失";
    if (v !== undefined) state = v < 0.20 ? "支持顶部" : v < 0.40 ? "部分支持" : "不支持";
    score += weight(state);
    rows.push({
      id: 7, name: "ERP（股债性价比）分位",
      threshold: "< 20% 分位（股票相对债券贵）",
      current: v !== undefined ? `${(v * 100).toFixed(1)}%` : "—",
      state, source: "AKShare bond_china_yield",
    });
  }

  // 8. 公募新发权益
  {
    const v = x.fundIssue30d;
    let state: SignalState = "数据缺失";
    if (v !== undefined) state = v > 1500 ? "支持顶部" : v > 800 ? "部分支持" : "不支持";
    score += weight(state);
    rows.push({
      id: 8, name: "近 30 日权益基金新发（亿元）",
      threshold: "> 1500 亿（爆款顶部信号）",
      current: v !== undefined ? v.toFixed(0) : "—",
      state, source: "AKShare fund_aum_em",
    });
  }

  const verdict = scoreToVerdict(score);
  return { rows, score: +score.toFixed(1), verdict };
}

function weight(s: SignalState): number {
  if (s === "支持顶部") return 1;
  if (s === "部分支持") return 0.5;
  return 0;
}

function scoreToVerdict(score: number): string {
  if (score >= 6) return "🔴 强顶部信号：估值+资金+情绪三杀，建议大幅减仓";
  if (score >= 4) return "🟠 中等顶部信号：估值偏贵但资金未爆，风格切换概率高，精选低估埋伏";
  if (score >= 2) return "🟡 弱顶部信号：局部过热，整体仍可持有，关注轮动";
  return "🟢 顶部信号不充分：结构性机会大于风险";
}
