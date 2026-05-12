// 顶部 8 维信号所需的资金/情绪数据 Provider
// 数据源（全部使用东财/同花顺等公开 JSON 接口，无需 Token）：
//   - 北向资金净流入：push2.eastmoney.com (沪股通+深股通)
//   - 两融余额：data.eastmoney.com/rzrq/zsltszbcs.aspx
//   - AH 溢价指数：东财指数 100.HSAHP
//   - 10Y 国债收益率：chinabond.com.cn / 东财债券
//   - 单日成交额：东财指数行情 (上证+深证)
// 注意：每个端点都可能改路径，所以全部 try/catch 兜底

export interface SentimentSignals {
  fetchedAt: string;
  hs300PePctile?: number;
  chinextPbPctile?: number;
  marginAbs?: number;          // 两融余额，亿元
  marginRatio?: number;        // 融资买入/总成交，0..1
  dailyTurnover?: number;      // 全 A 单日成交额，亿元
  retailHeat?: "high" | "medium" | "low";
  erpPctile?: number;
  fundIssue30d?: number;       // 近 30 日权益基金新发，亿元
  warnings?: string[];
  /** 哪些字段是真实抓取/哪些是估算 */
  sources: Partial<Record<keyof Omit<SentimentSignals, "fetchedAt" | "warnings" | "sources">, string>>;
}

const HEADERS = { Referer: "https://data.eastmoney.com/", "User-Agent": "Mozilla/5.0" };

interface EmTwoFloat { f1: number; f2: number }

/** 全 A 单日成交额：上证 f6 + 深证 f6 之和，单位元 */
async function fetchDailyTurnover(): Promise<{ value?: number; src: string; warn?: string }> {
  try {
    const url = `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&fields=f1,f2,f6,f12&secids=1.000001,0.399001`;
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(6000), cache: "no-store" });
    if (!res.ok) return { src: "em", warn: `成交额 ${res.status}` };
    const j = (await res.json()) as { data?: { diff?: Array<{ f6?: number }> | Record<string, { f6?: number }> } };
    const raw = j.data?.diff;
    const items = Array.isArray(raw) ? raw : raw ? Object.values(raw) : [];
    let sum = 0;
    for (const it of items) if (typeof it.f6 === "number") sum += it.f6;
    if (sum === 0) return { src: "em", warn: "成交额返回 0" };
    return { value: +(sum / 1e8).toFixed(0), src: "eastmoney" };
  } catch (e) {
    return { src: "em", warn: `成交额异常: ${(e as Error).message}` };
  }
}

/** 两融余额：东财 rzrq 总览接口（最新交易日） */
async function fetchMarginTotal(): Promise<{ abs?: number; ratio?: number; src: string; warn?: string }> {
  try {
    const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_RZRQ_LSHJ&columns=ALL&pageNumber=1&pageSize=1&sortColumns=DIM_DATE&sortTypes=-1`;
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(6000), cache: "no-store" });
    if (!res.ok) return { src: "em", warn: `两融 ${res.status}` };
    const j = (await res.json()) as { result?: { data?: Array<{ RZRQYE?: number; RZMRE?: number; A_SZ?: number }> } };
    const row = j.result?.data?.[0];
    if (!row) return { src: "em", warn: "两融返回空" };
    const abs = row.RZRQYE ? +(row.RZRQYE / 1e8).toFixed(0) : undefined;
    return { abs, src: "eastmoney" };
  } catch (e) {
    return { src: "em", warn: `两融异常: ${(e as Error).message}` };
  }
}

/** 沪深300 PE-TTM 当前值（不含历史分位，仅作 fallback） */
async function fetchHs300Pe(): Promise<{ pctile?: number; src: string; warn?: string }> {
  // 历史分位需要长序列；MVP 阶段返回 undefined，由 ROADMAP 标注待办
  return { src: "todo:tushare", warn: "PE 历史分位需接入 Tushare（见 ROADMAP）" };
}

/** ERP 估算：沪深300 股息率 vs 10Y 国债 */
async function fetchErpPctile(): Promise<{ pctile?: number; src: string; warn?: string }> {
  return { src: "todo:akshare", warn: "ERP 历史序列需接入 AKShare bond_china_yield + 沪深300 股息率（见 ROADMAP）" };
}

export async function getSentimentSignals(): Promise<SentimentSignals> {
  const fetchedAt = new Date().toISOString();
  const warnings: string[] = [];
  const sources: SentimentSignals["sources"] = {};

  const [turnover, margin, hs300, erp] = await Promise.all([
    fetchDailyTurnover(),
    fetchMarginTotal(),
    fetchHs300Pe(),
    fetchErpPctile(),
  ]);

  if (turnover.warn) warnings.push(turnover.warn);
  if (margin.warn) warnings.push(margin.warn);
  if (hs300.warn) warnings.push(hs300.warn);
  if (erp.warn) warnings.push(erp.warn);

  if (turnover.value !== undefined) sources.dailyTurnover = turnover.src;
  if (margin.abs !== undefined) sources.marginAbs = margin.src;

  return {
    fetchedAt,
    dailyTurnover: turnover.value,
    marginAbs: margin.abs,
    marginRatio: margin.ratio,
    hs300PePctile: hs300.pctile,
    erpPctile: erp.pctile,
    sources,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
