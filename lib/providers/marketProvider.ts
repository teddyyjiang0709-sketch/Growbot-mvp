/**
 * 行情 / 板块数据 Provider —— 多源接入规则
 *
 * ════════ 大盘指数 ════════
 *   实时报价：腾讯 `qt.gtimg.cn`（一次批量取 12 个指数，覆盖 A/港/美/亚太/欧）
 *   30 日 kline：东财 `push2his.eastmoney.com/.../kline`
 *   兜底：腾讯失败 → 用 kline 最后一根的 close 当 current（不准但能展示）
 *
 * ════════ 板块（行业概念）════════
 *   清单 + 今日涨跌 + PE-TTM：
 *     主源 push2.eastmoney.com（限流时切 push2delay）→ `m:90 t:2`（行业板块 ≈ 申万二级 + 概念）
 *   5 日资金净流入：
 *     主源 push2(delay) `fid=f267` → 按 **标准化板块名** 索引（不是 raw BK code，避免合并后查不到）
 *     时间窗可切换：f62=今日 / f267=5日 / f164=10日
 *   PB：
 *     主源 push2 f23 → 大量概念板块该字段为 0（接口本身不提供）
 *     兜底：在 sectorAdvice.enrichSectors 中借匹配到的 **申万一级 PB**（来自 legulegu）
 *   PE 历史分位：
 *     主源 legulegu 申万一级 9 年分位
 *     兜底 industryProvider.fromEastmoneyFallback → 用同日 PE ranking 近似（标注分位不可信）
 *
 * ════════ 失败策略 ════════
 *   - 所有外部源都 try/catch + AbortSignal.timeout
 *   - 主 host 失败 → 切 push2delay（数据延迟 1-2 分钟但稳定）
 *   - 全失败时返回 **空数组** 而非 mock（mock 会写死"白酒/军工"误导用户）
 *     UI 会展示「⚠ 板块数据暂不可用」明确告知
 *   - mockIndices / mockSectors 函数保留但仅供测试/演示
 */
import type { MarketIndex, SectorPerformance } from "../marketData";

export interface IndexPoint { d: string; v: number }

export interface ExtendedMarketIndex extends MarketIndex {
  flag: string;          // emoji 国旗
  region: "A股" | "港股" | "美股" | "全球" | "亚太" | "欧洲";
  trend?: IndexPoint[];  // 近一月日线
  weekChangePct?: number;
  monthChangePct?: number;
}

export interface ExtendedSector {
  name: string;
  code: string;
  changePct: number;
  trendKind?: "up" | "down" | "flat";
  weekChangePct?: number;
  monthChangePct?: number;
  trend?: IndexPoint[];
  /** PE-TTM 滚动市盈率 */
  peTtm?: number;
  /** PB 市净率 */
  pb?: number;
  /** 近 5 日主力资金净流入额（元，正数为净流入） */
  netInflow5d?: number;
}

export interface SourcedMarket {
  indices: ExtendedMarketIndex[];
  sectors: ExtendedSector[];
  /** 整体 source 标识（兼容旧字段，true 表示至少一个实时） */
  source: "eastmoney" | "mock";
  /** 分别标识指数和板块的来源 */
  indicesSource: "tencent" | "mock";
  sectorsSource: "eastmoney" | "mock";
  fetchedAt: string;
  error?: string;
}

const EM_HEADERS = {
  Referer: "https://quote.eastmoney.com/",
  "User-Agent": "Mozilla/5.0",
};

// 双源策略：腾讯 API 取实时报价（覆盖广），东财 API 取历史 kline（数据稳）
// tencentCode 用于实时报价；emKline 用于历史走势
const INDEX_CONFIG: Array<{
  tencentCode: string;
  emKline: string;
  name: string;
  code: string;
  flag: string;
  region: ExtendedMarketIndex["region"];
}> = [
  { tencentCode: "sh000001",  emKline: "1.000001",  name: "上证指数",   code: "000001",  flag: "🇨🇳", region: "A股" },
  { tencentCode: "sh000300",  emKline: "1.000300",  name: "沪深300",    code: "000300",  flag: "🇨🇳", region: "A股" },
  { tencentCode: "sz399006",  emKline: "0.399006",  name: "创业板指",   code: "399006",  flag: "🇨🇳", region: "A股" },
  { tencentCode: "sz399001",  emKline: "0.399001",  name: "深证成指",   code: "399001",  flag: "🇨🇳", region: "A股" },
  { tencentCode: "hkHSI",     emKline: "100.HSI",    name: "恒生指数",   code: "HSI",     flag: "🇭🇰", region: "港股" },
  { tencentCode: "hkHSTECH",  emKline: "100.HSTECH", name: "恒生科技",   code: "HSTECH",  flag: "🇭🇰", region: "港股" },
  { tencentCode: "usNDX",     emKline: "100.NDX",    name: "纳斯达克100", code: "NDX",    flag: "🇺🇸", region: "美股" },
  { tencentCode: "usINX",     emKline: "100.SPX",    name: "标普500",    code: "SPX",     flag: "🇺🇸", region: "美股" },
  { tencentCode: "usDJI",     emKline: "100.DJIA",   name: "道琼斯",     code: "DJIA",    flag: "🇺🇸", region: "美股" },
  { tencentCode: "jpN225",    emKline: "100.N225",   name: "日经225",    code: "N225",    flag: "🇯🇵", region: "亚太" },
  { tencentCode: "krKS11",    emKline: "100.KS11",   name: "韩国综指",   code: "KS11",    flag: "🇰🇷", region: "亚太" },
  { tencentCode: "deDAX",     emKline: "100.GDAXI",  name: "德国DAX",    code: "GDAXI",   flag: "🇩🇪", region: "欧洲" },
];

interface EmSectorItem { f2: number; f3: number; f9?: number; f23?: number; f12: string; f14: string }

// 东财 push2 限流时，备用同源接口 push2delay（数据延迟 1-2 分钟但稳定得多）
// 与 holdingsProvider 中 fetchStockIndustry 同款策略
const EM_CLIST_HOSTS = ["push2.eastmoney.com", "push2delay.eastmoney.com"];

/** 构造 east money clist URL，正确 URL-encode fs 等含 `:` `+` 的参数 */
function buildClistUrl(host: string, params: Record<string, string>): string {
  const sp = new URLSearchParams(params);
  return `https://${host}/api/qt/clist/get?${sp.toString()}`;
}

/** 多 host 重试拉 clist：第一个返回有效 JSON 即可 */
async function fetchClistJsonWithFallback(params: Record<string, string>): Promise<unknown | null> {
  for (const host of EM_CLIST_HOSTS) {
    try {
      const url = buildClistUrl(host, params);
      const res = await fetch(url, { headers: EM_HEADERS, signal: AbortSignal.timeout(6000), cache: "no-store" });
      if (!res.ok) {
        console.warn(`[em clist] ${host} status ${res.status}`);
        continue;
      }
      const j = await res.json();
      // 简单校验：data.diff 存在且非空
      const data = (j as { data?: { diff?: unknown } }).data;
      if (data && data.diff) return j;
    } catch (e) {
      console.warn(`[em clist] ${host} err:`, (e as Error).message);
    }
  }
  return null;
}

/**
 * 板块资金流接口（独立于行情接口）。
 *
 * fid 字段 → 时间窗：
 *   f62  = 今日主力净流入额（元）
 *   f267 = 近 5 日主力净流入额（元）
 *   f164 = 近 10 日主力净流入额
 *
 * ⚠ 关键修复 1（多源/索引口径）：
 *   旧 flowMap 以原始 f12 (BK 代码) 为 key。但 fetchEastmoneySectors 在合并
 *   "其他电源设备Ⅱ/Ⅲ" 这类二级板块时只保留首个 raw code，flowMap 若拿到的是
 *   其他 raw code 则查不到。新实现改为 **以标准化后的板块名为 key**。
 *
 * ⚠ 关键修复 2（分页）：
 *   东财 clist 接口 pz 实际上限是 100（不是文档里写的 300）。一次拉只能拿
 *   排名前 100 的流入板块。我们 **分 3 页 + 升序补一页**（200 流入 + 100 流出）
 *   以覆盖几乎所有有显著资金流的板块，确保前端不大面积显示 "—"。
 */
interface EmFlowItem { f12: string; f14: string; [key: string]: unknown }

// 进程内 5 分钟缓存。同一请求里被 fetchEastmoneySectors / SW31 聚合 两个路径各调一次时复用。
const _flowCache = new Map<string, { ts: number; map: Record<string, number> }>();
const FLOW_CACHE_TTL_MS = 5 * 60 * 1000;

export async function fetchEastmoneySectorFlow(fid: "f62" | "f267" | "f164" = "f267"): Promise<Record<string, number>> {
  const hit = _flowCache.get(fid);
  if (hit && Date.now() - hit.ts < FLOW_CACHE_TTL_MS) return hit.map;
  const out: Record<string, number> = {};
  // pn=1/2 降序（净流入大→小），pn=1 升序（净流出最深的一批）
  const pages: Array<{ pn: string; po: string }> = [
    { pn: "1", po: "1" },   // 流入 top 1-100
    { pn: "2", po: "1" },   // 流入 101-200
    { pn: "1", po: "0" },   // 流出 top 1-100（升序首屏 = 最负的）
  ];
  await Promise.all(pages.map(async ({ pn, po }) => {
    const j = await fetchClistJsonWithFallback({
      pn, pz: "100", po, fid,
      fs: "m:90 t:2",
      fields: `f12,f14,${fid}`,
    });
    if (!j) return;
    const raw = (j as { data?: { diff?: Record<string, EmFlowItem> | EmFlowItem[] } }).data?.diff;
    const items: EmFlowItem[] = Array.isArray(raw) ? raw : raw ? Object.values(raw) : [];
    items.forEach((it) => {
      const v = it[fid];
      if (typeof v === "number" && Number.isFinite(v)) {
        // 同一标准化名出现多个二级板块时，取绝对值最大的（更代表板块整体资金动向）
        const key = normalizeSectorName(it.f14);
        const prev = out[key];
        if (prev === undefined || Math.abs(v) > Math.abs(prev)) out[key] = v;
      }
    });
  }));
  _flowCache.set(fid, { ts: Date.now(), map: out });
  return out;
}

// kline 接口：返回近 30 个交易日
interface EmKlineResp { data?: { klines?: string[] } }
async function fetchKline(secid: string, days = 30): Promise<IndexPoint[]> {
  // 主源：东财 push2his（最稳，但部分网络访问受限）
  try {
    const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?fields1=f1,f2,f3&fields2=f51,f52,f53&klt=101&fqt=0&secid=${secid}&beg=0&end=20500101&lmt=${days}`;
    const res = await fetch(url, { headers: EM_HEADERS, signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (res.ok) {
      const j = (await res.json()) as EmKlineResp;
      const klines = j.data?.klines ?? [];
      if (klines.length > 0) {
        const all = klines.map((line) => {
          const parts = line.split(",");
          return { d: parts[0], v: parseFloat(parts[2]) };
        });
        return all.slice(-days);
      }
    } else {
      console.warn(`[kline] em ${secid} status ${res.status}`);
    }
  } catch (e) {
    console.warn(`[kline] em ${secid} err:`, (e as Error).message);
  }
  // 备源：腾讯 web.ifzq.gtimg.cn fqkline（覆盖 A/港/美股指数，与 emKline 一一对应）
  const cfg = INDEX_CONFIG.find((c) => c.emKline === secid);
  if (cfg) {
    const tx = await fetchTencentKline(cfg.tencentCode, days);
    if (tx.length > 0) return tx;
  }
  return [];
}

interface TxKlineResp {
  code?: number;
  data?: Record<string, { day?: Array<unknown[]>; qfqday?: Array<unknown[]> }>;
}

async function fetchTencentKline(tencentCode: string, days: number): Promise<IndexPoint[]> {
  try {
    const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${tencentCode},day,,,${Math.max(days, 30)},qfq`;
    const res = await fetch(url, {
      headers: { Referer: "https://gu.qq.com/", "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!res.ok) return [];
    const j = (await res.json()) as TxKlineResp;
    const entry = j.data?.[tencentCode];
    const series = entry?.qfqday ?? entry?.day ?? [];
    if (!Array.isArray(series) || series.length === 0) return [];
    // 每行格式 [日期, 开, 收, 高, 低, ...]，收盘价在 index 2
    const all: IndexPoint[] = series
      .map((row) => ({ d: String(row[0]), v: parseFloat(String(row[2])) }))
      .filter((p) => Number.isFinite(p.v) && p.v > 0);
    return all.slice(-days);
  } catch (e) {
    console.warn(`[kline] tx ${tencentCode} err:`, (e as Error).message);
    return [];
  }
}

function computeReturn(points: IndexPoint[], days: number): number | undefined {
  if (points.length < 2) return undefined;
  const last = points[points.length - 1].v;
  const targetIdx = Math.max(0, points.length - 1 - days);
  const past = points[targetIdx].v;
  if (!past) return undefined;
  return ((last - past) / past) * 100;
}

// 腾讯股票 API 批量取实时报价（兼容 A股/港股/美股/亚太/欧洲）
// 返回格式：v_<code>="字段1~字段2~...~"; 多条以分号分隔
// 字段索引：[3]=当前价, [31]=涨跌额, [32]=涨跌幅%
async function fetchTencentQuotes(codes: string[]): Promise<Record<string, { current: number; change: number; changePct: number }>> {
  if (codes.length === 0) return {};
  const out: Record<string, { current: number; change: number; changePct: number }> = {};
  try {
    const url = `https://qt.gtimg.cn/q=${codes.join(",")}`;
    const res = await fetch(url, {
      headers: { Referer: "https://stockapp.finance.qq.com/", "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });
    if (!res.ok) return out;
    // 腾讯接口返回 GBK 编码，但我们只取数字字段，可以忽略中文乱码
    // 腾讯接口返回 GBK 编码，Node fetch 默认 UTF-8 解码会破坏中文字段，导致 ~ split 错位
    // 解决：按 ArrayBuffer 读取，先按 latin1 还原 byte，再用正则只取数字字段（位置不依赖中文长度）
    const buf = await res.arrayBuffer();
    const text = Buffer.from(buf).toString("latin1");
    const lines = text.split(";");
    for (const line of lines) {
      const m = line.match(/v_([\w.]+)="([^"]+)"/);
      if (!m) continue;
      const code = m[1];
      const fields = m[2].split("~");
      const current = parseFloat(fields[3]);
      const change = parseFloat(fields[31] ?? "0");
      const changePct = parseFloat(fields[32] ?? "0");
      if (!isNaN(current) && current > 0) {
        out[code] = { current, change: isNaN(change) ? 0 : change, changePct: isNaN(changePct) ? 0 : changePct };
      }
    }
    return out;
  } catch (e) {
    console.warn("[tencent] failed:", (e as Error).message);
    return out;
  }
}

/**
 * 取指定指数过去 N 个交易日的日线，用于计算月/年基准涨跌。
 * code 接受 000001 / 000300（市场代码），内部映射到东财 secid。
 */
export async function fetchIndexKlineByCode(code: string, days: number): Promise<IndexPoint[]> {
  const cfg = INDEX_CONFIG.find((c) => c.code === code);
  if (!cfg) return [];
  return fetchKline(cfg.emKline, days);
}

export async function fetchEastmoneyIndices(withTrend = true): Promise<ExtendedMarketIndex[]> {
  // 一次性批量取所有指数的实时报价（腾讯 API）
  const quoteMap = await fetchTencentQuotes(INDEX_CONFIG.map((c) => c.tencentCode));

  // 历史 kline：并发抓取（用东财 secid，A 股稳定，海外可能空，会用降级展示）
  const trends = withTrend
    ? await Promise.all(INDEX_CONFIG.map((c) => fetchKline(c.emKline, 25)))
    : INDEX_CONFIG.map(() => [] as IndexPoint[]);

  const all = INDEX_CONFIG.map((cfg, idx) => {
    const q = quoteMap[cfg.tencentCode];
    const trend = trends[idx];
    const current = q ? q.current : (trend.length ? trend[trend.length - 1].v : 0);
    const changePct = q ? q.changePct : (computeReturn(trend, 1) ?? 0);
    const change = q ? q.change : 0;
    return {
      name: cfg.name,
      code: cfg.code,
      flag: cfg.flag,
      region: cfg.region,
      current,
      change,
      changePct: +changePct.toFixed(2),
      trend,
      weekChangePct: trend.length ? +(computeReturn(trend, 5) ?? 0).toFixed(2) : undefined,
      monthChangePct: trend.length ? +(computeReturn(trend, 20) ?? 0).toFixed(2) : undefined,
    };
  });
  // 过滤掉数据完全获取不到的指数（current = 0），避免显示无效行
  return all.filter((x) => x.current > 0);
}

// 把"航天装备III"/"航天装备II"合并为"航天装备"
function normalizeSectorName(name: string): string {
  return name.replace(/[ⅠⅡⅢⅣⅤIVX]+$/u, "").trim();
}

export async function fetchEastmoneySectors(limit = 60, withTrend = true): Promise<ExtendedSector[]> {
  // f9 = PE-TTM × 100 ; f23 = PB × 100 (有些板块为 0 / 缺失)
  // 并行：行情 + 资金流（资金流失败时降级为 {}，不影响主流程）
  // 多 host 自动 fallback（push2 限流时切 push2delay）
  const [json, flowMap] = await Promise.all([
    fetchClistJsonWithFallback({
      pn: "1", pz: "300", po: "1", fid: "f3",
      fs: "m:90 t:2",
      fields: "f2,f3,f9,f12,f14,f23",
    }),
    fetchEastmoneySectorFlow(),
  ]);
  if (!json) throw new Error("em sectors all hosts failed (rate-limited or empty reply)");
  const raw = (json as { data?: { diff?: Record<string, EmSectorItem> | EmSectorItem[] } }).data?.diff;
  const items: EmSectorItem[] = Array.isArray(raw) ? raw : raw ? Object.values(raw) : [];

  // 合并同名父板块（涨跌幅取平均，PE/PB 取首个有效值，code 取首个）
  interface Merged { name: string; pcts: number[]; code: string; peTtmVals: number[]; pbVals: number[] }
  const merged: Record<string, Merged> = {};
  items.forEach((it) => {
    const norm = normalizeSectorName(it.f14);
    if (!merged[norm]) merged[norm] = { name: norm, pcts: [], code: it.f12, peTtmVals: [], pbVals: [] };
    merged[norm].pcts.push(it.f3 / 100);
    if (it.f9 && it.f9 > 0) merged[norm].peTtmVals.push(it.f9 / 100);
    if (it.f23 && it.f23 > 0) merged[norm].pbVals.push(it.f23 / 100);
  });

  const sorted = Object.values(merged)
    .map((m) => {
      const peAvg = m.peTtmVals.length ? m.peTtmVals.reduce((s, x) => s + x, 0) / m.peTtmVals.length : undefined;
      const pbAvg = m.pbVals.length ? m.pbVals.reduce((s, x) => s + x, 0) / m.pbVals.length : undefined;
      return {
        ...m,
        pct: m.pcts.reduce((s, x) => s + x, 0) / m.pcts.length,
        peTtm: peAvg !== undefined ? +peAvg.toFixed(1) : undefined,
        pb: pbAvg !== undefined ? +pbAvg.toFixed(2) : undefined,
      };
    })
    .sort((a, b) => b.pct - a.pct)
    .slice(0, limit);

  // 周/月趋势：仅对前 16 个板块取 kline 控制成本
  // ⚠ trendCount 必须跟着 withTrend 走：withTrend=false 时 trends=[]，
  //   若 trendCount 仍是 16，下面 trends[i] 会是 undefined，trend.length 直接抛错
  //   （这正是 industryProvider.fromEastmoneyFallback 兜底失败的根因）
  const trendCount = withTrend ? Math.min(16, sorted.length) : 0;
  const trends = withTrend
    ? await Promise.all(sorted.slice(0, trendCount).map((s) => fetchKline(`90.${s.code}`, 25)))
    : [];

  return sorted.map((s, i) => {
    const trend = (i < trendCount ? trends[i] : []) ?? [];
    return {
      name: s.name,
      code: s.code,
      changePct: +s.pct.toFixed(2),
      trendKind: s.pct > 0.2 ? "up" : s.pct < -0.2 ? "down" : "flat",
      trend: trend.length > 0 ? trend : undefined,
      weekChangePct: trend.length ? +(computeReturn(trend, 5) ?? 0).toFixed(2) : undefined,
      monthChangePct: trend.length ? +(computeReturn(trend, 20) ?? 0).toFixed(2) : undefined,
      peTtm: s.peTtm,
      pb: s.pb,
      // ⚠ 改按标准化名查（与 fetchEastmoneySectorFlow 同一口径）
      netInflow5d: flowMap[s.name],
    };
  });
}

function mockIndices(): ExtendedMarketIndex[] {
  return INDEX_CONFIG.slice(0, 6).map((c) => {
    const pct = +(Math.random() * 2 - 1).toFixed(2);
    const base = 1000 + Math.random() * 30000;
    const current = +(base * (1 + pct / 100)).toFixed(2);
    return {
      name: c.name, code: c.code, flag: c.flag, region: c.region,
      current, change: +(current - base).toFixed(2), changePct: pct,
      trend: [], weekChangePct: 0, monthChangePct: 0,
    };
  });
}

function mockSectors(): ExtendedSector[] {
  // 名字 → 大致真实的 PE-TTM / PB 锚（用近期截面，模拟也能让下游分析器有数据可吃）
  const list: Array<{ name: string; pe: number; pb: number }> = [
    { name: "AI算力",       pe: 95,  pb: 10.2 },
    { name: "半导体",       pe: 78,  pb: 7.8  },
    { name: "光伏设备",     pe: 32,  pb: 2.4  },
    { name: "新能源车",     pe: 28,  pb: 3.1  },
    { name: "白酒",         pe: 22,  pb: 5.2  },
    { name: "医药生物",     pe: 31,  pb: 3.4  },
    { name: "创新药",       pe: 55,  pb: 4.1  },
    { name: "家用电器",     pe: 14,  pb: 2.6  },
    { name: "银行",         pe: 6.2, pb: 0.65 },
    { name: "证券",         pe: 18,  pb: 1.4  },
    { name: "保险",         pe: 8.5, pb: 1.1  },
    { name: "煤炭",         pe: 9.5, pb: 1.5  },
    { name: "黄金",         pe: 25,  pb: 4.8  },
    { name: "军工电子",     pe: 62,  pb: 4.5  },
    { name: "传媒影视",     pe: 38,  pb: 2.8  },
    { name: "房地产开发",   pe: 12,  pb: 0.85 },
    { name: "钢铁",         pe: 11,  pb: 1.2  },
    { name: "公用事业",     pe: 18,  pb: 1.7  },
  ];
  return list.map((it, i) => {
    const pct = +(Math.random() * 4 - 2).toFixed(2);
    const wkPct = +(pct + Math.random() * 4 - 2).toFixed(2);
    const moPct = +(wkPct + Math.random() * 8 - 4).toFixed(2);
    // 模拟近5日主力净流入：-30亿 ~ +50亿 之间
    const inflow = Math.round((Math.random() * 80 - 30) * 1e8);
    // 生成 25 个点的 mock trend，让前端 sparkline 有线可画
    const base = 1000 + Math.random() * 500;
    const trend: IndexPoint[] = Array.from({ length: 25 }, (_, k) => {
      const v = +(base * (1 + (moPct / 100) * (k / 24) + (Math.random() * 0.04 - 0.02))).toFixed(2);
      return { d: `D-${24 - k}`, v };
    });
    return {
      name: it.name,
      code: `MOCK${i}`,
      changePct: pct,
      trendKind: pct > 0.2 ? "up" : pct < -0.2 ? "down" : "flat",
      weekChangePct: wkPct,
      monthChangePct: moPct,
      peTtm: it.pe,
      pb: it.pb,
      netInflow5d: inflow,
      trend,
    };
  });
}

export async function getMarketSnapshot(withTrend = true): Promise<SourcedMarket> {
  const fetchedAt = new Date().toISOString();
  // 关键：指数和板块独立 fallback，任一失败不影响另一个
  const [indicesRes, sectorsRes] = await Promise.allSettled([
    fetchEastmoneyIndices(withTrend),
    fetchEastmoneySectors(60, withTrend),
  ]);

  let indices: ExtendedMarketIndex[];
  let sectors: ExtendedSector[];
  let indicesOk = false;
  let sectorsOk = false;
  let error: string | undefined;

  if (indicesRes.status === "fulfilled" && indicesRes.value.length > 0) {
    indices = indicesRes.value;
    indicesOk = true;
  } else {
    indices = mockIndices();
    error = (indicesRes.status === "rejected" ? indicesRes.reason : new Error("empty")).message;
    console.warn("[marketProvider] indices fallback to mock:", error);
  }

  if (sectorsRes.status === "fulfilled" && sectorsRes.value.length > 0) {
    sectors = sectorsRes.value;
    sectorsOk = true;
  } else {
    // 关键：板块拉取失败时返回空数组，而不是 mockSectors。
    // 原因：mockSectors 写死了"白酒/军工/AI算力"等真实存在的板块名 + 随机涨跌幅，
    // 用户看到"白酒+3%"会误以为是真实行情。改为空数组后，前端会展示
    // 「⚠ 板块数据暂不可用」明确提示，避免误导。
    // mockSectors() 函数仍保留，供测试/演示场景显式调用。
    sectors = [];
    const sErr = (sectorsRes.status === "rejected" ? sectorsRes.reason : new Error("empty")).message;
    error = error ? `${error}; ${sErr}` : sErr;
    console.warn("[marketProvider] sectors API failed, returning empty (no mock):", sErr);
  }

  const source: "eastmoney" | "mock" = indicesOk || sectorsOk ? "eastmoney" : "mock";
  return {
    indices, sectors, source, fetchedAt,
    indicesSource: indicesOk ? "tencent" : "mock",
    sectorsSource: sectorsOk ? "eastmoney" : "mock",
    ...(error ? { error } : {}),
  };
}
