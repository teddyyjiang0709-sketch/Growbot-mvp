// 全局（非 per-user）缓存：用同一份 KV / 本地 fs 后端，但 key 不带 uid。
// 用途：每天 23:59 cron 预查询板块数据并存这里，所有用户共享读。
import fs from "fs";
import path from "path";
import { createClient } from "@vercel/kv";

function pickEnv(...candidates: string[]): string {
  for (const c of candidates) {
    if (process.env[c]) return process.env[c]!;
    const found = Object.keys(process.env).find((k) => k.endsWith(c));
    if (found && process.env[found]) return process.env[found]!;
  }
  return "";
}

const KV_URL = pickEnv("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL");
const KV_TOKEN = pickEnv("KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN");
const kv = KV_URL && KV_TOKEN ? createClient({ url: KV_URL, token: KV_TOKEN }) : null;

const FS_DIR = path.join(process.cwd(), "data");
const FS_FILE = (key: string) => path.join(FS_DIR, `global_${key.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`);

export interface GlobalCacheEntry<T> {
  /** 写入时间 ISO */
  storedAt: string;
  /** 业务数据 */
  payload: T;
  /** 可选元信息，例如 dataAsOf（业务口径日期） */
  meta?: Record<string, unknown>;
}

export async function getGlobal<T>(key: string): Promise<GlobalCacheEntry<T> | null> {
  if (kv) {
    try { return (await kv.get<GlobalCacheEntry<T>>(`cache:${key}`)) ?? null; }
    catch (e) { console.error("[globalCache/kv read]", (e as Error).message); return null; }
  }
  try {
    const file = FS_FILE(key);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf-8")) as GlobalCacheEntry<T>;
  } catch { return null; }
}

export async function setGlobal<T>(key: string, payload: T, meta?: Record<string, unknown>): Promise<void> {
  const entry: GlobalCacheEntry<T> = { storedAt: new Date().toISOString(), payload, meta };
  if (kv) {
    try { await kv.set(`cache:${key}`, entry); }
    catch (e) { console.error("[globalCache/kv write]", (e as Error).message); }
    return;
  }
  if (!fs.existsSync(FS_DIR)) fs.mkdirSync(FS_DIR, { recursive: true });
  fs.writeFileSync(FS_FILE(key), JSON.stringify(entry, null, 2));
}

/** 简单工具：缓存条目是否过期 */
export function isStale(entry: GlobalCacheEntry<unknown> | null, maxAgeMs: number): boolean {
  if (!entry) return true;
  return Date.now() - new Date(entry.storedAt).getTime() > maxAgeMs;
}
