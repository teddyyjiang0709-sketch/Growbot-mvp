/**
 * 简化版 A 股交易日历
 *
 * MVP 策略：
 *   - 仅排除周末（周六 / 周日）
 *   - 法定节假日（春节、国庆等）暂未排除 —— 节假日当天会被当成"交易日"，
 *     但因为板块数据源（Tushare sw_daily）当天就不会更新，cron 跑出来的
 *     dataAsOf 仍然是真正的上一交易日，影响仅是 cron 多空跑了一次。
 *   - 后续可接 chinese-holidays-data NPM 包或 Tushare trade_cal 接口升级。
 *
 * 时区：所有计算都按 Asia/Shanghai（UTC+8），不受服务器 OS 时区影响。
 */

const TZ_OFFSET_MS = 8 * 3600 * 1000; // 北京时间相对 UTC 偏移

/** 把任意 Date 转成"北京时间的 YYYY-MM-DD" */
function toShanghaiYMD(d: Date): string {
  return new Date(d.getTime() + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

/** 把 YYYY-MM-DD 解析成 UTC 0 点（避免本地时区干扰） */
function parseYMD(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map((x) => parseInt(x, 10));
  return new Date(Date.UTC(y, m - 1, d));
}

/** 给定 YYYY-MM-DD 是否周末 */
function isWeekend(ymd: string): boolean {
  const d = parseYMD(ymd);
  const dow = d.getUTCDay(); // 0=Sun 6=Sat
  return dow === 0 || dow === 6;
}

/** 是否交易日（当前仅排除周末） */
export function isTradingDay(ymd: string): boolean {
  return !isWeekend(ymd);
}

/** 北京时间今天 YYYY-MM-DD */
export function todayShanghai(): string {
  return toShanghaiYMD(new Date());
}

/** 北京时间当前 HH:mm（24h） */
export function nowShanghaiHHMM(): string {
  const d = new Date(Date.now() + TZ_OFFSET_MS);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** 倒推 N 个交易日（含 from 自身判断） */
function shiftDays(ymd: string, deltaDays: number): string {
  const d = parseYMD(ymd);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/**
 * 返回"最后一个完整收盘的交易日"
 *
 * 业务定义：
 *   - 今天是交易日 + 当前北京时间 ≥ 23:59 → 今天（数据源应已更新当日）
 *   - 否则 → 往前找最近一个交易日
 *
 * 23:59 这个分界来自产品要求：板块 / 简报每天 23:59 cron 刷新，
 * 在此之前所有 UI 都该显示"上一交易日"数据。
 */
export function lastCompletedTradingDay(now: Date = new Date()): string {
  const today = toShanghaiYMD(now);
  const hhmm = (() => {
    const d = new Date(now.getTime() + TZ_OFFSET_MS);
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  })();
  const isAfter2359 = hhmm >= 23 * 60 + 59;
  // 今天既是交易日又过了 23:59 → 用今天
  if (isTradingDay(today) && isAfter2359) return today;
  // 否则倒推
  let cursor = shiftDays(today, -1);
  for (let i = 0; i < 14; i++) {
    if (isTradingDay(cursor)) return cursor;
    cursor = shiftDays(cursor, -1);
  }
  return today; // 兜底（理论不会走到）
}

/**
 * 给定一个交易日 YYYY-MM-DD，返回它的"前一个交易日"。
 *
 * 用途：持仓诊断的 dwjz / previousNav 通常落后板块数据一天（fundgz 在 EOD 数据
 * 推送之前，dwjz 仍是 T-1）。所以当板块按 T (今日收盘) 展示时，持仓诊断按
 * T-1 (= previousTradingDay(T)) 展示，避免错位 1 天。
 */
export function previousTradingDay(ymd: string): string {
  let cursor = shiftDays(ymd, -1);
  for (let i = 0; i < 14; i++) {
    if (isTradingDay(cursor)) return cursor;
    cursor = shiftDays(cursor, -1);
  }
  return ymd; // 兜底
}

/** 给定日期是否在 N 个交易日之内（用于"数据新鲜度"判断） */
export function withinTradingDays(ymd: string | undefined, n: number, now: Date = new Date()): boolean {
  if (!ymd) return false;
  const today = toShanghaiYMD(now);
  const target = parseYMD(ymd).getTime();
  const todayTs = parseYMD(today).getTime();
  // 简化：直接按自然日 N + 4（容忍周末 / 节日跨过）
  return Math.abs(todayTs - target) <= (n + 4) * 24 * 3600 * 1000;
}
