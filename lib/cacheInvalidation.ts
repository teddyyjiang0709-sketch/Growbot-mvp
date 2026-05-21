// 缓存失效钩子：当用户数据变更时，清除相关的 API 缓存
import { invalidateByPrefix } from "./apiCache";

/** 持仓变更 → 清除穿透、建议、洞察、摘要缓存 */
export async function invalidateOnPositionChange(uid: string): Promise<void> {
  await Promise.all([
    invalidateByPrefix(`api:${uid}:lookthrough`),
    invalidateByPrefix(`api:${uid}:advice`),
    invalidateByPrefix(`api:${uid}:funds-insight`),
    invalidateByPrefix(`api:${uid}:news-summary`),
  ]);
}

/** 用户画像变更 → 清除简报、建议、摘要缓存 */
export async function invalidateOnProfileChange(uid: string): Promise<void> {
  await Promise.all([
    invalidateByPrefix(`api:${uid}:advice`),
    invalidateByPrefix(`api:${uid}:news-summary`),
    invalidateByPrefix(`api:global:market`),
  ]);
}

/** 资讯更新 → 清除热点、摘要缓存 */
export async function invalidateOnNewsUpdate(uid: string): Promise<void> {
  await Promise.all([
    invalidateByPrefix(`api:${uid}:news-hot`),
    invalidateByPrefix(`api:${uid}:news-summary`),
  ]);
}
