// 客户端缓存：模块级 in-memory 单例 + localStorage 持久层。
//
// 路由切换（dashboard ↔ portfolio）时 React 会卸载组件 → useState 清零。
// 模块级变量在浏览器 JS context 里全局存活，下次组件挂载时同步读出来，
// 第一次渲染就有内容，彻底消除"空白等待 → 出内容"的体验。
// localStorage 作为兜底（页面硬刷新后恢复）。

const PREFIX = "growbot:";

// 模块级缓存：JS 进程内存活，比 localStorage 快、不受 SSR/hydration 影响
const memCache = new Map<string, unknown>();

export function readCache<T>(key: string): T | null {
  // 1) 优先读内存
  if (memCache.has(key)) return memCache.get(key) as T;
  // 2) 兜底读 localStorage（页面刷新后第一次进来用）
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    memCache.set(key, parsed); // 回填内存
    return parsed;
  } catch {
    return null;
  }
}

export function writeCache<T>(key: string, value: T): void {
  // 1) 始终更新内存（同步、无成本）
  memCache.set(key, value);
  // 2) 持久化到 localStorage（异步、可失败）
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // 配额满 / 隐私模式 → 静默；内存还在，体验不受影响
  }
}
