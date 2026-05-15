// 乐咕乐股 legulegu.com：申万一级行业 PE/PB/股息率 + 历史分位
// 参考 AKShare 接口 stock_index_pe_lg / stock_a_indicator_lg 的数据来源
// 公开页：https://legulegu.com/stockdata/sw-industry-overview
//
// 实现思路：抓取该页 HTML，从内嵌 JSON 中提取 swIndustry 数组（同时兼容它的 JSON API endpoint 变化）
// 风险：
//   - 站点可能限频/改版
//   - 真实分位计算最好用 Tushare/AKShare 自算（详见 ROADMAP.md "数据质量类"）
// 当前作为 MVP 数据源，失败时由上层 IndustryProvider fallback 到 East Money（marketProvider 的 sectors）

export interface SWIndustryRow {
  industryCode: string;       // 例如 "801010" 农林牧渔
  industryName: string;
  peTtm: number;
  pePctile?: number;          // 0..1，9-10 年分位
  pb: number;
  pbPctile?: number;
  divYield?: number;          // 股息率 %
  divYieldPctile?: number;
  asOf?: string;              // 数据日期
}

const HEADERS = {
  Referer: "https://legulegu.com/stockdata/sw-industry-overview",
  "User-Agent": "Mozilla/5.0",
  Accept: "application/json, text/html, */*",
};

/**
 * 主入口：抓申万一级行业总览（含 PE-TTM / PB / 股息率 + 9-10 年分位）
 *
 * 稳定性策略（应对 legulegu 504 等服务端故障）：
 *   1. 进程级 24h 缓存（数据本来就是日级更新，缓存命中既快又能扛短时故障）
 *   2. 多 endpoint 顺序尝试：JSON API → HTML 内嵌 state
 *   3. 单次失败时重试 1 次（300ms 后），仍失败才让上层走 EM ranking 兜底
 *
 * 注意：该接口字段非官方稳定，下游必须做完整性校验。
 */
const SW_CACHE: { ts: number; rows: SWIndustryRow[] } = { ts: 0, rows: [] };
const SW_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export async function fetchSWIndustryOverview(): Promise<SWIndustryRow[]> {
  // 缓存命中
  if (SW_CACHE.rows.length > 0 && Date.now() - SW_CACHE.ts < SW_CACHE_TTL_MS) {
    return SW_CACHE.rows;
  }

  const tryUrls = [
    "https://legulegu.com/api/stock/sw-industry-overview/list",
    "https://legulegu.com/stockdata/sw-industry-overview/list.json",
  ];
  // 每个 URL 最多重试 1 次
  for (const url of tryUrls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(8000), cache: "no-store" });
        if (!res.ok) {
          if (res.status >= 500 && attempt === 0) { await sleep(300); continue; }
          break;
        }
        const ct = res.headers.get("content-type") || "";
        if (!ct.includes("json")) break;
        const json = (await res.json()) as unknown;
        const rows = normalize(json);
        if (rows.length > 0) {
          SW_CACHE.ts = Date.now();
          SW_CACHE.rows = rows;
          return rows;
        }
        break;
      } catch (e) {
        console.warn(`[legulegu] try ${url} attempt ${attempt}:`, (e as Error).message);
        if (attempt === 0) await sleep(300);
      }
    }
  }
  // HTML 内嵌 JSON 兜底
  try {
    const res = await fetch("https://legulegu.com/stockdata/sw-industry-overview", {
      headers: HEADERS, signal: AbortSignal.timeout(10000), cache: "no-store",
    });
    if (res.ok) {
      const html = await res.text();
      const match = html.match(/window\.__INITIAL_STATE__\s*=\s*({[\s\S]*?})\s*<\/script>/);
      if (match) {
        const state = JSON.parse(match[1]) as unknown;
        const rows = normalize(state);
        if (rows.length > 0) {
          SW_CACHE.ts = Date.now();
          SW_CACHE.rows = rows;
          return rows;
        }
      }
    }
  } catch (e) {
    console.warn("[legulegu] html fallback:", (e as Error).message);
  }
  // 全失败：返回上一次缓存（哪怕过期）—— 总比让 UI 空白好
  if (SW_CACHE.rows.length > 0) {
    console.warn(`[legulegu] all sources failed, returning stale cache (age=${Math.round((Date.now() - SW_CACHE.ts)/3600000)}h)`);
    return SW_CACHE.rows;
  }
  return [];
}

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

function num(x: unknown): number {
  if (typeof x === "number" && Number.isFinite(x)) return x;
  if (typeof x === "string") {
    const v = parseFloat(x);
    return Number.isFinite(v) ? v : NaN;
  }
  return NaN;
}

/**
 * 兼容多种返回结构：
 *   { data: [{...}] }  /  { swIndustry: [{...}] }  / 直接数组
 * 字段命名也有多种，挑常见的几种映射
 */
function normalize(raw: unknown): SWIndustryRow[] {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) arr = raw;
  else if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    const candidates = [o.data, o.swIndustry, o.list, o.rows, o.result];
    for (const c of candidates) {
      if (Array.isArray(c)) { arr = c; break; }
    }
    // 嵌套：data.list / result.list 等
    if (arr.length === 0) {
      for (const v of Object.values(o)) {
        if (v && typeof v === "object") {
          const nested = normalize(v);
          if (nested.length > 0) return nested;
        }
      }
    }
  }
  const out: SWIndustryRow[] = [];
  for (const row of arr) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const code = String(r.industryCode ?? r.code ?? r.swCode ?? "");
    const name = String(r.industryName ?? r.name ?? r.swName ?? "");
    const pe = num(r.peTtm ?? r.pe ?? r.PE);
    const pb = num(r.pb ?? r.PB);
    if (!code || !name || !Number.isFinite(pe)) continue;
    out.push({
      industryCode: code,
      industryName: name,
      peTtm: pe,
      pePctile: clamp01(num(r.pePctile ?? r.pePercentile ?? r.pe_pct)),
      pb,
      pbPctile: clamp01(num(r.pbPctile ?? r.pbPercentile ?? r.pb_pct)),
      divYield: num(r.divYield ?? r.dividendYield ?? r.dv),
      divYieldPctile: clamp01(num(r.divYieldPctile ?? r.dvPercentile)),
      asOf: typeof r.asOf === "string" ? r.asOf : (typeof r.date === "string" ? r.date : undefined),
    });
  }
  return out;
}

function clamp01(v: number): number | undefined {
  if (!Number.isFinite(v)) return undefined;
  // 有的接口返回 0-100，有的 0-1
  const x = v > 1 ? v / 100 : v;
  if (x < 0 || x > 1) return undefined;
  return +x.toFixed(4);
}
