// 统一 API 级缓存：基于 globalCache 的 getGlobal/setGlobal 后端
// 支持 global / user 两种 scope，自动处理 TTL 和 forceRefresh
import fs from "fs";
import path from "path";
import { getGlobal, setGlobal, isStale } from "./globalCache";

export type CacheScope = "global" | "user";

export interface CacheOpts {
  scope: CacheScope;
  uid?: string; // required when scope="user"
  ttlMs: number;
  forceRefresh?: boolean;
}

/** djb2 字符串哈希 → 8 位 hex */
export function hashStr(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function buildKey(key: string, opts: CacheOpts): string {
  if (opts.scope === "user") {
    if (!opts.uid) throw new Error("[apiCache] scope=user requires uid");
    return `api:${opts.uid}:${key}`;
  }
  return `api:global:${key}`;
}

export async function getOrCompute<T>(
  key: string,
  computeFn: () => Promise<T>,
  opts: CacheOpts,
): Promise<T> {
  const fullKey = buildKey(key, opts);

  if (!opts.forceRefresh) {
    const entry = await getGlobal<T>(fullKey);
    if (!isStale(entry, opts.ttlMs)) {
      return entry!.payload;
    }
  }

  const value = await computeFn();
  await setGlobal(fullKey, value);
  return value;
}

/** 删除所有匹配 prefix 的缓存 key（KV 用 keys scan，fs 用文件名匹配） */
export async function invalidateByPrefix(prefix: string): Promise<void> {
  // 复用 globalCache 同样的 env 探测逻辑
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

  if (KV_URL && KV_TOKEN) {
    const { createClient } = await import("@vercel/kv");
    const kv = createClient({ url: KV_URL, token: KV_TOKEN });
    try {
      const keys = await kv.keys(`cache:${prefix}*`);
      if (keys.length > 0) {
        await Promise.all(keys.map((k) => kv.del(k)));
      }
    } catch (e) {
      console.error("[apiCache/invalidateByPrefix kv]", (e as Error).message);
    }
    return;
  }

  // Filesystem fallback: globalCache stores as data/global_{sanitized_key}.json
  const FS_DIR = path.join(process.cwd(), "data");
  if (!fs.existsSync(FS_DIR)) return;
  const sanitized = prefix.replace(/[^a-zA-Z0-9._-]/g, "_");
  try {
    const files = fs.readdirSync(FS_DIR);
    for (const f of files) {
      if (f.startsWith(`global_${sanitized}`) && f.endsWith(".json")) {
        fs.unlinkSync(path.join(FS_DIR, f));
      }
    }
  } catch (e) {
    console.error("[apiCache/invalidateByPrefix fs]", (e as Error).message);
  }
}