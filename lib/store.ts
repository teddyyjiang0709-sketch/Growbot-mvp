// 用户隔离的 store：
// - 内部读取 cookie 的 `uid` 字段定位用户
// - 后端双模式：生产环境（配了任一 KV / Upstash env）走远程 KV；否则走本地 fs，按 uid 分文件
// - 同时兼容 `KV_REST_API_URL`（旧）和 `UPSTASH_REDIS_REST_URL`（Vercel Marketplace 新版默认）
// - 所有方法都是 async；调用方在 server-side（API route / RSC）即可用
import fs from "fs";
import path from "path";
import { cookies } from "next/headers";
import { createClient } from "@vercel/kv";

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
}

export interface BriefBullet {
  type: "fact" | "inference" | "advice";
  text: string;
}

export interface BriefSection {
  title: string;
  summary?: string;
  bullets: BriefBullet[];
}

export interface DailyBrief {
  date: string;
  marketSummary?: string;
  sectorAnalysis?: string;
  recommendation?: string;
  portfolioAdvice?: string;
  sections?: {
    market: BriefSection;
    sector: BriefSection;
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

export interface HotNewsItem extends HotNewsRaw {
  aiImpact: string;
  bullishSectors: string[];
  bearishSectors: string[];
  analysis_provider?: string;
  analyzedAt?: string;
}

interface StoreData {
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
  },
};
