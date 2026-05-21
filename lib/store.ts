// 用户隔离的 store：
// - 内部读取 cookie 的 `uid` 字段定位用户
// - 后端双模式：生产环境（配了任一 KV / Upstash env）走远程 KV；否则走本地 fs，按 uid 分文件
// - 同时兼容 `KV_REST_API_URL`（旧）和 `UPSTASH_REDIS_REST_URL`（Vercel Marketplace 新版默认）
// - 所有方法都是 async；调用方在 server-side（API route / RSC）即可用
import fs from "fs";
import path from "path";
import { cookies } from "next/headers";
import { createClient } from "@vercel/kv";
import { invalidateOnPositionChange, invalidateOnProfileChange, invalidateOnNewsUpdate } from "./cacheInvalidation";

// ============================================================
// 公共类型（与原版一致，不要破坏导出）
// ============================================================

export type InvestedRegion = "A股" | "港股" | "美股" | "亚太" | "欧洲";

export interface UserProfile {
  name: string;
  riskLevel: "conservative" | "moderate" | "aggressive";
  investmentGoal: string;
  investmentHorizon: string;
  maxDrawdown: number;
  targetReturn: number;
  tradingFrequency: "rarely" | "monthly" | "weekly" | "daily";
  preferredSectors: string[];
  followedKols: KolInfo[];
  /** 用户实际投资的市场，决定首页大盘指数等展示范围；缺省则展示 A 股 */
  investedRegions?: InvestedRegion[];
  completedOnboarding: boolean;
}

export interface KolInfo {
  name: string;
  platform: string;
  url: string;
  style: string;
}

export interface FundPosition {
  id: string;
  code: string;
  name: string;
  shares: number;
  costPrice: number;
  currentNav: number;
  previousNav: number;
  category: string;
  sector: string;
  updatedAt: string;
  /**
   * 该 currentNav 对应的真实净值披露日 YYYY-MM-DD（来自基金接口 jzrq）。
   * 与 updatedAt（抓取时间）不同：QDII 基金净值披露通常滞后 1-2 个交易日，
   * 所以同一组合里不同基金的 navDate 可能不一致。简报用各基金 navDate 的最大值
   * 作为"持仓数据截止日"，而不是靠 previousTradingDay 猜。
   */
  navDate?: string;
}

export interface BriefBullet {
  type: "fact" | "inference" | "advice";
  text: string;
}

export interface BriefSection {
  title: string;
  summary?: string;
  bullets: BriefBullet[];
  /**
   * 该段的数据基准日 YYYY-MM-DD。前端 HeadlineBlock 用作"📅 数据截止 X 收盘"灰色小字注释。
   * 不同段可有不同时点：
   *   - market：实时/盘中（最新），可不填
   *   - sector：T 今日收盘（Tushare 申万一级最新 trade_date）
   *   - portfolio：T-1（fundgz dwjz 对应的"上一交易日"，typically previousTradingDay(sectorAsOf)）
   */
  asOf?: string;
}

export interface DailyBrief {
  /** 生成日期 YYYY-MM-DD（落库当天，北京时间） */
  date: string;
  /**
   * **数据截止日**：简报内描述的"今日 / 涨跌幅 / 净值"对应的真实交易日 YYYY-MM-DD
   * - 例：今天是 2026-05-14 周四下午 14:00 看简报 → dataAsOf 仍是 2026-05-13（5/14 数据 23:59 cron 后才齐）
   * - 前端 UI 必须以这个日期为准展示"📅 数据截止 YYYY-MM-DD 收盘"
   * - LLM prompt 必须用这个日期，不允许出现"今日 / 当日 / today"措辞
   */
  dataAsOf?: string;
  marketSummary?: string;
  sectorAnalysis?: string;
  recommendation?: string;
  portfolioAdvice?: string;
  sections?: {
    market: BriefSection;
    sector: BriefSection;
    /** 周板块分析：仅在本周最后交易日生成 */
    sectorWeekly?: BriefSection;
    /** 月板块分析：仅在本月最后交易日生成 */
    sectorMonthly?: BriefSection;
    portfolio: BriefSection;
  };
  kolOpinions: KolOpinion[];
  generatedAt: string;
  dataSource?: { market: string; fundQuote?: string };
}

export interface KolOpinion {
  kol: string;
  platform: string;
  content: string;
  sentiment: "bullish" | "bearish" | "neutral";
  topics: string[];
  manualInput?: boolean;
}

export interface HotNewsRaw {
  id: string;
  title: string;
  summary: string;
  source: "cls" | "eastmoney";
  publishedAt: string;
  url?: string;
}

/**
 * 资讯类型，用于"持仓相关" / "宏观热点" tab 的精准筛选：
 *   - macro:        宏观政策 / 国家大事 / 经济指标 → 宏观热点
 *   - industry:     行业级利好/利空（影响板块）→ 持仓相关 / 宏观热点
 *   - stock_event:  单家公司涨停 / 业绩 / 收购 → 一般不展示，除非涉及用户重仓股
 *   - noise:        噪音 / 与投资无关 → 不展示
 */
export type NewsRelevance = "macro" | "industry" | "stock_event" | "noise";

export interface HotNewsItem extends HotNewsRaw {
  aiImpact: string;
  bullishSectors: string[];
  bearishSectors: string[];
  relevance?: NewsRelevance;
  analysis_provider?: string;
  analyzedAt?: string;
}

export interface StoreData {
  userProfile: UserProfile | null;
  positions: FundPosition[];
  dailyBriefs: DailyBrief[];
  kolOpinions: KolOpinion[];
  hotNews?: HotNewsItem[];
}

function defaultStore(): StoreData {
  return {
    userProfile: null,
    positions: [],
    dailyBriefs: [],
    kolOpinions: [],
    hotNews: [],
  };
}

// ============================================================
// 后端切换：有 KV env 走 KV，否则走 fs
// ============================================================

// 兼容多套命名：
//   - KV_REST_API_URL / KV_REST_API_TOKEN（Vercel 旧版 KV）
//   - UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN（Upstash 默认）
//   - 用户在 Upstash Connect Project 时自定义了 Prefix（比如 "kv"），结果变量会变成
//     kv_KV_REST_API_URL 这种带前缀的形式 → 这里自动扫描尾缀做兜底
function pickEnv(...suffixes: string[]): string {
  // 1) 精确匹配标准名
  for (const name of suffixes) {
    if (process.env[name]) return process.env[name]!;
  }
  // 2) 模糊匹配：env key 以任一 suffix 结尾（不分大小写），命中第一个
  const allKeys = Object.keys(process.env);
  for (const suf of suffixes) {
    const found = allKeys.find((k) => k.toLowerCase().endsWith(("_" + suf).toLowerCase()));
    if (found && process.env[found]) return process.env[found]!;
  }
  return "";
}

const KV_URL = pickEnv("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL");
const KV_TOKEN = pickEnv("KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN");
const USE_KV = !!(KV_URL && KV_TOKEN);

// 只有真正配了远程 KV 才创建 client，避免本地开发时报错
const kv = USE_KV ? createClient({ url: KV_URL, token: KV_TOKEN }) : null;

async function getUid(): Promise<string> {
  // Next.js 15 cookies() 返回 Promise
  const c = await cookies();
  const uid = c.get("uid")?.value;
  if (uid) return uid;
  // 兜底（理论上 middleware 已经发了 cookie；这里再防一次）
  return "anonymous";
}

const KV_KEY = (uid: string) => `store:${uid}`;
const FS_DIR = path.join(process.cwd(), "data");
const FS_PATH = (uid: string) => path.join(FS_DIR, `store_${uid}.json`);

function ensureFsDir() {
  if (!fs.existsSync(FS_DIR)) fs.mkdirSync(FS_DIR, { recursive: true });
}

async function readForUser(uid: string): Promise<StoreData> {
  if (kv) {
    try {
      const data = await kv.get<StoreData>(KV_KEY(uid));
      return data ?? defaultStore();
    } catch (e) {
      console.error("[store/kv read]", (e as Error).message);
      return defaultStore();
    }
  }
  ensureFsDir();
  const file = FS_PATH(uid);
  if (!fs.existsSync(file)) return defaultStore();
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return defaultStore();
  }
}

async function writeForUser(uid: string, data: StoreData): Promise<void> {
  if (kv) {
    try {
      await kv.set(KV_KEY(uid), data);
    } catch (e) {
      console.error("[store/kv write]", (e as Error).message);
    }
    return;
  }
  ensureFsDir();
  fs.writeFileSync(FS_PATH(uid), JSON.stringify(data, null, 2));
}

// ============================================================
// 公共 API（全部 async；签名与原版意图一致）
// ============================================================

export const store = {
  // ---- Profile ----
  getProfile: async (): Promise<UserProfile | null> => {
    return (await readForUser(await getUid())).userProfile;
  },
  setProfile: async (profile: UserProfile): Promise<void> => {
    const uid = await getUid();
    const data = await readForUser(uid);
    data.userProfile = profile;
    await writeForUser(uid, data);
    invalidateOnProfileChange(uid).catch(() => {});
  },

  // ---- Positions ----
  getPositions: async (): Promise<FundPosition[]> => {
    return (await readForUser(await getUid())).positions;
  },
  setPositions: async (positions: FundPosition[]): Promise<void> => {
    const uid = await getUid();
    const data = await readForUser(uid);
    data.positions = positions;
    await writeForUser(uid, data);
    invalidateOnPositionChange(uid).catch(() => {});
  },
  addPosition: async (position: FundPosition): Promise<void> => {
    const uid = await getUid();
    const data = await readForUser(uid);
    const idx = data.positions.findIndex((p) => p.id === position.id);
    if (idx >= 0) data.positions[idx] = position;
    else data.positions.push(position);
    await writeForUser(uid, data);
  },
  removePosition: async (id: string): Promise<void> => {
    const uid = await getUid();
    const data = await readForUser(uid);
    data.positions = data.positions.filter((p) => p.id !== id);
    await writeForUser(uid, data);
  },

  // ---- DailyBriefs ----
  getDailyBriefs: async (): Promise<DailyBrief[]> => {
    return (await readForUser(await getUid())).dailyBriefs;
  },
  getLatestBrief: async (): Promise<DailyBrief | null> => {
    const briefs = (await readForUser(await getUid())).dailyBriefs;
    return briefs.length > 0 ? briefs[briefs.length - 1] : null;
  },
  addDailyBrief: async (brief: DailyBrief): Promise<void> => {
    const uid = await getUid();
    const data = await readForUser(uid);
    data.dailyBriefs.push(brief);
    if (data.dailyBriefs.length > 30) data.dailyBriefs.shift();
    await writeForUser(uid, data);
  },

  // ---- KolOpinions ----
  getKolOpinions: async (): Promise<KolOpinion[]> => {
    return (await readForUser(await getUid())).kolOpinions;
  },
  setKolOpinions: async (opinions: KolOpinion[]): Promise<void> => {
    const uid = await getUid();
    const data = await readForUser(uid);
    data.kolOpinions = opinions;
    await writeForUser(uid, data);
  },
  addKolOpinion: async (opinion: KolOpinion): Promise<void> => {
    const uid = await getUid();
    const data = await readForUser(uid);
    data.kolOpinions.unshift(opinion);
    if (data.kolOpinions.length > 50) data.kolOpinions.pop();
    await writeForUser(uid, data);
  },

  // ---- HotNews ----
  getHotNews: async (): Promise<HotNewsItem[]> => {
    return (await readForUser(await getUid())).hotNews ?? [];
  },
  setHotNews: async (items: HotNewsItem[]): Promise<void> => {
    const uid = await getUid();
    const data = await readForUser(uid);
    data.hotNews = items;
    await writeForUser(uid, data);
  },
  /** 按 id 去重后合并新增，按 publishedAt 倒序裁剪到 80 条 */
  upsertHotNews: async (items: HotNewsItem[]): Promise<void> => {
    const uid = await getUid();
    const data = await readForUser(uid);
    const existing = data.hotNews ?? [];
    const byId = new Map(existing.map((x) => [x.id, x]));
    for (const it of items) byId.set(it.id, it);
    const merged = Array.from(byId.values())
      .sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : -1))
      .slice(0, 80);
    data.hotNews = merged;
    await writeForUser(uid, data);
    invalidateOnNewsUpdate(uid).catch(() => {});
  },

  // ---- Admin / Cron ----
  /**
   * 列出所有用户 uid，供 cron 遍历用。
   * - KV 模式：扫描 `store:*` 前缀（限 1000）
   * - 文件模式：扫描 `data/store_*.json`
   *
   * 返回的 uid 不带前缀，可直接给 readByUid / writeByUid 使用。
   */
  listAllUids: async (): Promise<string[]> => {
    if (kv) {
      try {
        const keys: string[] = [];
        // @vercel/kv 暴露 keys API（基于 Upstash SCAN，单次最多 1000）
        const found = await kv.keys("store:*");
        for (const k of found) {
          const uid = k.startsWith("store:") ? k.slice(6) : k;
          if (uid) keys.push(uid);
        }
        return keys;
      } catch (e) {
        console.error("[store/listAllUids kv]", (e as Error).message);
        return [];
      }
    }
    ensureFsDir();
    try {
      return fs
        .readdirSync(FS_DIR)
        .filter((f) => f.startsWith("store_") && f.endsWith(".json"))
        .map((f) => f.slice("store_".length, -".json".length))
        .filter((u) => u && u !== "anonymous");
    } catch { return []; }
  },

  /** 给定 uid 直接读（不依赖 cookie），cron 上下文用 */
  readByUid: async (uid: string): Promise<StoreData> => readForUser(uid),

  /** 给定 uid 直接写（不依赖 cookie），cron 上下文用 */
  writeByUid: async (uid: string, data: StoreData): Promise<void> => writeForUser(uid, data),

  /** cron 专用：给指定 uid 追加 brief，自动裁剪到 30 条 */
  addBriefForUid: async (uid: string, brief: DailyBrief): Promise<void> => {
    const data = await readForUser(uid);
    data.dailyBriefs.push(brief);
    if (data.dailyBriefs.length > 30) data.dailyBriefs.shift();
    await writeForUser(uid, data);
  },
};
