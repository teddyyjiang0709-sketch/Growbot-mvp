// 基金净值 Provider：东财 jsonp + Tencent 备用，源标记
export interface FundQuote {
  code: string;
  name: string;
  nav: number;
  previousNav: number;
  changePct: number;
  date: string;
  category?: string;
  source: "eastmoney" | "tencent" | "mock";
}

export interface FundNavPoint { d: string; v: number }
export interface FundHistory {
  code: string;
  points: FundNavPoint[];
  maxGain: { date: string; value: number; pct: number } | null;     // 区间内最高净值与累计涨幅
  maxDrawdown: { fromDate: string; toDate: string; pct: number } | null; // 最大回撤（负数）
  rangeReturnPct: number; // 区间累计涨跌
}

const EM_HEADERS = { Referer: "https://fund.eastmoney.com/", "User-Agent": "Mozilla/5.0" };

interface EmFundResp { fS_code?: string; fS_name?: string; gsz?: string; dwjz?: string; gszzl?: string; jzrq?: string }

async function fetchEastmoneyFund(code: string): Promise<FundQuote | null> {
  try {
    const url = `https://fundgz.1234567.com.cn/js/${code}.js?rt=${Date.now()}`;
    const res = await fetch(url, { headers: EM_HEADERS, signal: AbortSignal.timeout(5000), cache: "no-store" });
    if (!res.ok) return null;
    const text = await res.text();
    const m = text.match(/jsonpgz\(([\s\S]*?)\)/);
    if (!m) return null;
    const j = JSON.parse(m[1]) as EmFundResp;
    if (!j.dwjz) return null;
    const nav = parseFloat(j.gsz || j.dwjz);
    const prev = parseFloat(j.dwjz);
    let name = j.fS_name;
    if (!name) {
      // 没拿到名字时再问一次基金搜索接口
      name = await searchFundName(code);
    }
    return {
      code: j.fS_code || code,
      name: name || `基金${code}`,
      nav,
      previousNav: prev,
      changePct: parseFloat(j.gszzl || "0"),
      date: j.jzrq || new Date().toISOString().split("T")[0],
      source: "eastmoney",
    };
  } catch (e) {
    console.warn("[fundProvider/em]", (e as Error).message);
    return null;
  }
}

interface FundSuggestResp { ErrCode?: number; Datas?: Array<{ CODE?: string; NAME?: string }> }
async function searchFundName(code: string): Promise<string | undefined> {
  try {
    const url = `https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=${code}`;
    const res = await fetch(url, { headers: { Referer: "https://fund.eastmoney.com/" }, signal: AbortSignal.timeout(4000), cache: "no-store" });
    if (!res.ok) return undefined;
    const j = (await res.json()) as FundSuggestResp;
    const exact = (j.Datas ?? []).find((d) => d.CODE === code);
    return exact?.NAME ?? j.Datas?.[0]?.NAME;
  } catch {
    return undefined;
  }
}

// 备用 1：从 pingzhongdata 大文件里提取 fS_name（覆盖最广，包含 ETF/联接/债券/新基金）
async function fetchNameFromPingZhong(code: string): Promise<string | undefined> {
  try {
    const url = `https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`;
    const res = await fetch(url, { headers: EM_HEADERS, signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) return undefined;
    const text = await res.text();
    // 形如：var fS_name = "易方达蓝筹精选混合"; 或 fS_name='xxx';
    const m = text.match(/fS_name\s*=\s*['"]([^'"]+)['"]/);
    return m ? m[1] : undefined;
  } catch {
    return undefined;
  }
}

// 备用 2：基金详情页 H1（最稳定但慢）
async function fetchNameFromDetailPage(code: string): Promise<string | undefined> {
  try {
    const url = `https://fund.eastmoney.com/${code}.html`;
    const res = await fetch(url, { headers: EM_HEADERS, signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) return undefined;
    const html = await res.text();
    // <div class="fundDetail-tit"><div style="float: left">易方达蓝筹精选混合 <span...
    const m = html.match(/<div class="fundDetail-tit">[^<]*<div[^>]*>([^<\s]+)/);
    return m ? m[1].trim() : undefined;
  } catch {
    return undefined;
  }
}

// 反向查询：按基金名称模糊匹配回 6 位代码（用于 OCR 截图只拿到名字、没有代码的场景）
// 优先级：完整名等于 > 完整名包含 > 首条匹配
export async function searchFundByName(name: string): Promise<{ code: string; name: string } | null> {
  const cleaned = name.trim();
  if (!cleaned) return null;
  try {
    const url = `https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=${encodeURIComponent(cleaned)}`;
    const res = await fetch(url, { headers: { Referer: "https://fund.eastmoney.com/" }, signal: AbortSignal.timeout(5000), cache: "no-store" });
    if (!res.ok) return null;
    const j = (await res.json()) as FundSuggestResp;
    const datas = j.Datas ?? [];
    if (datas.length === 0) return null;
    // 1) 完整名等于
    const exact = datas.find((d) => d.NAME && d.NAME === cleaned && d.CODE);
    if (exact?.CODE && exact.NAME) return { code: exact.CODE, name: exact.NAME };
    // 2) 完整名包含查询关键字（前 5 个字一致也算）
    const head = cleaned.slice(0, 5);
    const contains = datas.find((d) => d.NAME && d.CODE && (d.NAME.includes(cleaned) || d.NAME.startsWith(head)));
    if (contains?.CODE && contains.NAME) return { code: contains.CODE, name: contains.NAME };
    // 3) 第一条
    const first = datas[0];
    if (first?.CODE && first.NAME) return { code: first.CODE, name: first.NAME };
    return null;
  } catch {
    return null;
  }
}

// 公开的快速基金名查询接口（其他模块可用）
// 多源解析顺序：搜索 → gz 估值 → pingzhongdata → 详情页
// 注意：不再依赖 fetchEastmoneyFund（货币基金/某些 ETF 联接基金没有 gz 估值会返回 null）
export async function getFundNameByCode(code: string): Promise<string> {
  const isPlausible = (n?: string) => !!n && n.length >= 2 && !n.startsWith("基金") && !/^\d+$/.test(n);

  // 1. 搜索接口最快
  const s = await searchFundName(code);
  if (isPlausible(s)) return s as string;

  // 2. gz 接口（仅对有日内估值的偏股基金有效）
  const q = await fetchEastmoneyFund(code);
  if (isPlausible(q?.name)) return q!.name;

  // 3. pingzhongdata（覆盖最广）
  const p = await fetchNameFromPingZhong(code);
  if (isPlausible(p)) return p as string;

  // 4. 兜底：详情页 HTML
  const d = await fetchNameFromDetailPage(code);
  if (isPlausible(d)) return d as string;

  return `基金${code}`;
}

// 天天基金历史净值接口（HTML 表格解析比较复杂；用其 jsonp）
// 备用思路：fund.eastmoney.com/pingzhongdata/CODE.js 含完整 Data_netWorthTrend
interface PingZhongPoint { x: number; y: number }
async function fetchFundHistoryEastmoney(code: string, range: "1m" | "1y" = "1m"): Promise<FundNavPoint[]> {
  try {
    const url = `https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`;
    const res = await fetch(url, { headers: EM_HEADERS, signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) return [];
    const text = await res.text();
    // 提取 Data_netWorthTrend = [...]
    const m = text.match(/Data_netWorthTrend\s*=\s*(\[[^;]+\])/);
    if (!m) return [];
    const arr = JSON.parse(m[1]) as PingZhongPoint[];
    const all = arr.map((p) => ({ d: new Date(p.x).toISOString().slice(0, 10), v: p.y }));
    const days = range === "1m" ? 22 : 245;
    return all.slice(-days);
  } catch (e) {
    console.warn("[fundProvider/history]", (e as Error).message);
    return [];
  }
}

function computeStats(points: FundNavPoint[]): Pick<FundHistory, "maxGain" | "maxDrawdown" | "rangeReturnPct"> {
  if (points.length < 2) return { maxGain: null, maxDrawdown: null, rangeReturnPct: 0 };
  const start = points[0].v;
  const end = points[points.length - 1].v;
  const rangeReturnPct = ((end - start) / start) * 100;

  // 最大单点累计涨幅（相对起点）
  let peak = points[0];
  points.forEach((p) => { if (p.v > peak.v) peak = p; });
  const maxGain = { date: peak.d, value: peak.v, pct: ((peak.v - start) / start) * 100 };

  // 最大回撤
  let runMax = points[0].v;
  let runMaxDate = points[0].d;
  let mdd = 0;
  let mddFrom = "", mddTo = "";
  points.forEach((p) => {
    if (p.v > runMax) { runMax = p.v; runMaxDate = p.d; }
    const dd = (p.v - runMax) / runMax;
    if (dd < mdd) { mdd = dd; mddFrom = runMaxDate; mddTo = p.d; }
  });
  const maxDrawdown = mdd < 0 ? { fromDate: mddFrom, toDate: mddTo, pct: mdd * 100 } : null;

  return { maxGain, maxDrawdown, rangeReturnPct };
}

const FALLBACK_FUNDS: Record<string, { name: string; baseNav: number; category: string }> = {
  "000001": { name: "华夏成长混合", baseNav: 1.523, category: "混合型" },
  "110022": { name: "易方达消费行业股票", baseNav: 2.891, category: "股票型" },
  "161725": { name: "招商中证白酒指数A", baseNav: 1.654, category: "指数型" },
  "320007": { name: "诺安成长混合", baseNav: 1.234, category: "混合型" },
  "001938": { name: "中欧时代先锋股票A", baseNav: 3.211, category: "股票型" },
  "100032": { name: "富国天惠成长混合A", baseNav: 4.567, category: "混合型" },
  "270002": { name: "广发稳增债券A", baseNav: 1.089, category: "债券型" },
  "000961": { name: "天弘沪深300ETF联接A", baseNav: 1.423, category: "指数型" },
};

function mockFund(code: string): FundQuote {
  const info = FALLBACK_FUNDS[code];
  if (!info) {
    return { code, name: `基金${code}`, nav: 1.0, previousNav: 1.0, changePct: 0, date: new Date().toISOString().split("T")[0], source: "mock" };
  }
  const changePct = +(Math.random() * 4 - 2).toFixed(2);
  const nav = +(info.baseNav * (1 + changePct / 100)).toFixed(4);
  return { code, name: info.name, nav, previousNav: info.baseNav, changePct, date: new Date().toISOString().split("T")[0], category: info.category, source: "mock" };
}

export async function getFundQuote(code: string): Promise<FundQuote> {
  const real = await fetchEastmoneyFund(code);
  if (real) return real;
  return mockFund(code);
}

export async function getFundHistory(code: string, range: "1m" | "1y" = "1m"): Promise<FundHistory> {
  const points = await fetchFundHistoryEastmoney(code, range);
  return { code, points, ...computeStats(points) };
}
