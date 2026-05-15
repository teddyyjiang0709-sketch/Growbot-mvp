/**
 * Tushare 数据源 —— 申万一级行业 PE/PB + 自算 9 年历史分位
 *
 * 套餐：2000 积分（tushare.pro 充值）
 *
 * ⚠ 实测 sw_daily 接口限频 = **10 次/分钟**（接口级硬限，与积分无关，错误码 40203）
 *   2000 积分主要提升的是其它接口（index_dailybasic / daily 等），sw_daily 仍是 10/min。
 *   官方说明：https://tushare.pro/document/1?doc_id=108
 *
 * 限流策略：
 *   - 进程内 24h 缓存（数据本来就是日级更新）—— 全部命中时 0 次网络调用
 *   - 冷启动 31 次 sw_daily：串行 + 7s 间隔 → 总耗时约 3.6 分钟
 *   - 触发 [RATE_LIMITED] 时 sleep 8s 后单次重试（≥1 min/10 = 6s 才能恢复配额）
 *   - 业务调用方应让 tushare 失败时 fallback 到 legulegu，而不是阻塞 UI
 *
 * 兜底链：
 *   tushare（主） → legulegu（备） → 东财同日截面 ranking（最差）
 */

import type { SWIndustryRow } from "./legulegu";

/** 申万一级快照（用于方案 B 顶层卡片，所有字段同源同口径，无借用） */
export interface TushareSWL1Snapshot {
  industryCode: string;
  industryName: string;
  /** T-1 收盘 PE-TTM */
  peTtm: number;
  /** T-1 收盘 PB */
  pb: number;
  /** PE 在 9 年日线序列里的分位（0..1） */
  pePctile: number;
  /** PB 在 9 年日线序列里的分位（0..1） */
  pbPctile: number;
  /** T-1 收盘相对 T-2 涨跌幅（%）—— 注意：不是盘中实时 */
  changePct: number;
  /** 近 5 个交易日累计涨跌幅（%） */
  weekChangePct: number;
  /** 近 20 个交易日累计涨跌幅（%） */
  monthChangePct: number;
  /** 近 25 个交易日 close 序列（用于 sparkline） */
  trend: Array<{ d: string; v: number }>;
  /** 数据截止日 YYYY-MM-DD */
  asOf: string;
}

const TUSHARE_URL = "https://api.tushare.pro";
const TOKEN = process.env.TUSHARE_TOKEN;

/** 31 个申万一级行业代码（稳定不变；省一次 index_basic 调用 + 限流） */
const SW_L1_INDUSTRIES: Array<{ code: string; name: string }> = [
  { code: "801010.SI", name: "农林牧渔" },
  { code: "801030.SI", name: "基础化工" },
  { code: "801040.SI", name: "钢铁" },
  { code: "801050.SI", name: "有色金属" },
  { code: "801080.SI", name: "电子" },
  { code: "801110.SI", name: "家用电器" },
  { code: "801120.SI", name: "食品饮料" },
  { code: "801130.SI", name: "纺织服饰" },
  { code: "801140.SI", name: "轻工制造" },
  { code: "801150.SI", name: "医药生物" },
  { code: "801160.SI", name: "公用事业" },
  { code: "801170.SI", name: "交通运输" },
  { code: "801180.SI", name: "房地产" },
  { code: "801200.SI", name: "商贸零售" },
  { code: "801210.SI", name: "社会服务" },
  { code: "801230.SI", name: "综合" },
  { code: "801710.SI", name: "建筑材料" },
  { code: "801720.SI", name: "建筑装饰" },
  { code: "801730.SI", name: "电力设备" },
  { code: "801740.SI", name: "国防军工" },
  { code: "801750.SI", name: "计算机" },
  { code: "801760.SI", name: "传媒" },
  { code: "801770.SI", name: "通信" },
  { code: "801780.SI", name: "银行" },
  { code: "801790.SI", name: "非银金融" },
  { code: "801880.SI", name: "汽车" },
  { code: "801890.SI", name: "机械设备" },
  { code: "801950.SI", name: "煤炭" },
  { code: "801960.SI", name: "石油石化" },
  { code: "801970.SI", name: "环保" },
  { code: "801980.SI", name: "美容护理" },
];

export function isTushareEnabled(): boolean {
  return !!TOKEN && TOKEN.length > 20;
}

interface TushareResp<T = unknown> {
  code: number;
  msg: string;
  data?: { fields: string[]; items: T[]; has_more?: boolean };
}

async function callTushare<T = unknown>(api_name: string, params: Record<string, unknown>, fields = ""): Promise<TushareResp<T>> {
  if (!TOKEN) throw new Error("TUSHARE_TOKEN not configured");
  const r = await fetch(TUSHARE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_name, token: TOKEN, params, fields }),
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`tushare http ${r.status}`);
  const j = (await r.json()) as TushareResp<T>;
  if (j.code !== 0) {
    const isRateLimit = /频率超限|超频/.test(j.msg || "");
    throw new Error(`tushare api ${j.code}: ${j.msg}` + (isRateLimit ? " [RATE_LIMITED]" : ""));
  }
  return j;
}

/** 进程内缓存：每个 ts_code 的 9 年日线（PE/PB/close） */
interface SWDailyPoint { date: string; close: number; pe: number; pb: number }
const SW_DAILY_CACHE = new Map<string, { ts: number; rows: SWDailyPoint[] }>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h —— 申万每日盘后更新

/**
 * 拉单只申万一级行业指数的近 9 年 sw_daily 数据。
 * sw_daily 一次 API 调用最多返回 ~3000 行（9 年 ≈ 2200 个交易日，单次即可）。
 *
 * 返回 `{ rows, fromCache }`：上层据此决定是否需要 sleep 节流。
 */
async function fetchSWDaily(tsCode: string, years = 9): Promise<{ rows: SWDailyPoint[]; fromCache: boolean }> {
  const cached = SW_DAILY_CACHE.get(tsCode);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return { rows: cached.rows, fromCache: true };
  }

  const end = new Date();
  const start = new Date(); start.setFullYear(start.getFullYear() - years);
  const fmt = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");

  const resp = await callTushare<[string, number, number, number]>(
    "sw_daily",
    { ts_code: tsCode, start_date: fmt(start), end_date: fmt(end) },
    "trade_date,close,pe,pb",
  );
  const items = resp.data?.items || [];
  // tushare 默认按日期降序返回；统一改成升序便于算分位
  const rows: SWDailyPoint[] = items
    .map(([date, close, pe, pb]) => ({ date, close, pe, pb }))
    .filter((r) => Number.isFinite(r.pe) && r.pe > 0 && Number.isFinite(r.pb) && r.pb > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  SW_DAILY_CACHE.set(tsCode, { ts: Date.now(), rows });
  return { rows, fromCache: false };
}

/** 计算 v 在数列里的分位（0..1）—— 升序排序后 v 的位置 / 总数 */
function percentile(arr: number[], v: number): number {
  if (arr.length === 0 || !Number.isFinite(v)) return NaN;
  const sorted = [...arr].sort((a, b) => a - b);
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo / sorted.length;
}

/** sw_daily 接口实测限制 10 次/分钟 → 串行 + 7s 间隔（留 16% margin） */
const POST_CALL_SLEEP_MS = 7000;
/** 命中 [RATE_LIMITED] 后必须等够 60/10 = 6s 才能恢复 1 次配额，取 8s 留 margin */
const RATE_LIMIT_BACKOFF_MS = 8000;

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/** 把缓存里的 rows 转成 SWIndustryRow（纯函数，无 IO） */
function rowsToIndustry(ind: { code: string; name: string }, rows: SWDailyPoint[]): SWIndustryRow | null {
  if (rows.length === 0) return null;
  const latest = rows[rows.length - 1];
  const pes = rows.map((r) => r.pe);
  const pbs = rows.map((r) => r.pb);
  return {
    industryCode: ind.code.replace(".SI", ""),
    industryName: ind.name,
    peTtm: +latest.pe.toFixed(2),
    pePctile: +percentile(pes, latest.pe).toFixed(4),
    pb: +latest.pb.toFixed(2),
    pbPctile: +percentile(pbs, latest.pb).toFixed(4),
    divYield: undefined,
    divYieldPctile: undefined,
    asOf: `${latest.date.slice(0, 4)}-${latest.date.slice(4, 6)}-${latest.date.slice(6, 8)}`,
  };
}

/** 把缓存里的 rows 转成 TushareSWL1Snapshot（纯函数，无 IO） */
function rowsToSnapshot(ind: { code: string; name: string }, rows: SWDailyPoint[]): TushareSWL1Snapshot | null {
  if (rows.length < 22) return null;
  const last = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  const week = rows[rows.length - 6] ?? rows[0];
  const month = rows[rows.length - 21] ?? rows[0];
  const pes = rows.map((r) => r.pe);
  const pbs = rows.map((r) => r.pb);
  const trend = rows.slice(-25).map((r) => ({
    d: `${r.date.slice(0, 4)}-${r.date.slice(4, 6)}-${r.date.slice(6, 8)}`,
    v: r.close,
  }));
  return {
    industryCode: ind.code.replace(".SI", ""),
    industryName: ind.name,
    peTtm: +last.pe.toFixed(2),
    pb: +last.pb.toFixed(2),
    pePctile: +percentile(pes, last.pe).toFixed(4),
    pbPctile: +percentile(pbs, last.pb).toFixed(4),
    changePct: +(((last.close - prev.close) / prev.close) * 100).toFixed(2),
    weekChangePct: +(((last.close - week.close) / week.close) * 100).toFixed(2),
    monthChangePct: +(((last.close - month.close) / month.close) * 100).toFixed(2),
    trend,
    asOf: `${last.date.slice(0, 4)}-${last.date.slice(4, 6)}-${last.date.slice(6, 8)}`,
  };
}

/** 后台填充任务的单例锁，避免并发触发限流 */
let backgroundFillPromise: Promise<void> | null = null;
let lastFillStartedAt = 0;
let lastFillProgress = { done: 0, total: 0 };

function isCached(tsCode: string): boolean {
  const c = SW_DAILY_CACHE.get(tsCode);
  return !!c && Date.now() - c.ts < CACHE_TTL_MS;
}

/**
 * 后台串行填充所有缺失的行业缓存。
 * - 单例：同时间只允许一个 fill 在跑
 * - 每行业之间 sleep 7s 满足 10/min 限频
 * - 失败行业跳过（下次再补），不阻塞其它
 */
function ensureBackgroundFill(): void {
  if (backgroundFillPromise) return;
  const missing = SW_L1_INDUSTRIES.filter((ind) => !isCached(ind.code));
  if (missing.length === 0) return;

  lastFillStartedAt = Date.now();
  lastFillProgress = { done: 0, total: missing.length };
  console.log(`[tushare] 后台填充开始：缺 ${missing.length} 个行业，预计 ${Math.ceil(missing.length * 7 / 60)} 分钟`);

  backgroundFillPromise = (async () => {
    for (const ind of missing) {
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await fetchSWDaily(ind.code);
            break;
          } catch (e) {
            const msg = (e as Error).message;
            if (msg.includes("[RATE_LIMITED]") && attempt === 0) { await sleep(RATE_LIMIT_BACKOFF_MS); continue; }
            if (attempt === 0) { await sleep(400); continue; }
            console.warn(`[tushare bg] ${ind.code} 失败:`, msg);
          }
        }
      } catch (e) {
        console.warn(`[tushare bg] ${ind.code} 异常:`, (e as Error).message);
      }
      lastFillProgress.done++;
      await sleep(POST_CALL_SLEEP_MS);
    }
    console.log(`[tushare] 后台填充完成 ${lastFillProgress.done}/${lastFillProgress.total}，耗时 ${Math.round((Date.now() - lastFillStartedAt) / 1000)}s`);
  })().finally(() => {
    backgroundFillPromise = null;
  });
}

/** 调试用：让外部查询当前填充进度（如健康检查路由） */
export function getTushareFillStatus() {
  return {
    enabled: isTushareEnabled(),
    cached: SW_L1_INDUSTRIES.filter((ind) => isCached(ind.code)).length,
    total: SW_L1_INDUSTRIES.length,
    filling: !!backgroundFillPromise,
    progress: lastFillProgress,
  };
}

/**
 * 主入口：返回所有 31 个申万一级行业的当前 PE/PB + 9 年历史分位。
 *
 * **缓存优先 + 后台填充**：
 *   - 立即返回当前已缓存的行业（首次冷启可能为空 → 上层 fallback 到 legulegu）
 *   - 缺失部分启动后台填充（受 10/min 限制，约 3.6 分钟填满）
 *   - 后续请求会逐步看到更多行业
 *   - 24h 内全部命中后，每次 <10ms 返回
 */
export async function fetchTushareSWIndustryOverview(): Promise<SWIndustryRow[]> {
  if (!isTushareEnabled()) return [];
  ensureBackgroundFill();
  const out: SWIndustryRow[] = [];
  for (const ind of SW_L1_INDUSTRIES) {
    const cached = SW_DAILY_CACHE.get(ind.code);
    if (!cached) continue;
    const row = rowsToIndustry(ind, cached.rows);
    if (row) out.push(row);
  }
  return out;
}

/**
 * 同上，但额外算出涨跌幅 + trend —— 用于板块卡顶层"申万一级"直接展示。
 * 数据全部复用同一份 24h 内存缓存，无需额外接口。
 */
export async function fetchTushareSWL1Snapshots(): Promise<TushareSWL1Snapshot[]> {
  if (!isTushareEnabled()) return [];
  ensureBackgroundFill();
  const out: TushareSWL1Snapshot[] = [];
  for (const ind of SW_L1_INDUSTRIES) {
    const cached = SW_DAILY_CACHE.get(ind.code);
    if (!cached) continue;
    const snap = rowsToSnapshot(ind, cached.rows);
    if (snap) out.push(snap);
  }
  return out;
}
