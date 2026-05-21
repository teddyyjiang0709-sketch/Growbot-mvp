// 客户端缓存：模块级 in-memory 单例 + localStorage 持久层。
//
// 路由切换（dashboard ↔ portfolio）时 React 会卸载组件 → useState 清零。
// 模块级变量在浏览器 JS context 里全局存活，下次组件挂载时同步读出来，
// 第一次渲染就有内容，彻底消除"空白等待 → 出内容"的体验。
// localStorage 作为兜底（页面硬刷新后恢复）。

const PREFIX = "growbot:";

interface CacheEntry<T> {
  value: T;
  expiresAt: number | null;
}

// 模块级缓存：JS 进程内存活，比 localStorage 快、不受 SSR/hydration 影响
const memCache = new Map<string, CacheEntry<unknown>>();

export function readCache<T>(key: string): T | null {
  // 1) 优先读内存
  if (memCache.has(key)) {
    const entry = memCache.get(key) as CacheEntry<T>;
    if (entry.expiresAt !== null && Date.now() > entry.expiresAt) {
      memCache.delete(key);
      if (typeof window !== "undefined") {
        try { window.localStorage.removeItem(PREFIX + key); } catch {}
      }
      return null;
    }
    return entry.value;
  }
  // 2) 兜底读 localStorage（页面刷新后第一次进来用）
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    // 兼容旧格式（没有 expiresAt 字段的直接当 value 用）
    if (!("value" in parsed) || !("expiresAt" in parsed)) {
      const legacy = parsed as unknown as T;
      memCache.set(key, { value: legacy, expiresAt: null });
      return legacy;
    }
    if (parsed.expiresAt !== null && Date.now() > parsed.expiresAt) {
      window.localStorage.removeItem(PREFIX + key);
      return null;
    }
    memCache.set(key, parsed); // 回填内存
    return parsed.value;
  } catch {
    return null;
  }
}

export function writeCache<T>(key: string, value: T, ttlMs?: number): void {
  const expiresAt = ttlMs ? Date.now() + ttlMs : null;
  const entry: CacheEntry<T> = { value, expiresAt };
  // 1) 始终更新内存（同步、无成本）
  memCache.set(key, entry as CacheEntry<unknown>);
  // 2) 持久化到 localStorage（异步、可失败）
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(entry));
  } catch {
    // 配额满 / 隐私模式 → 静默；内存还在，体验不受影响
  }
}
