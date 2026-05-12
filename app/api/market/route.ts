import { NextResponse } from "next/server";
import { getMarketSnapshot } from "@/lib/providers/marketProvider";
import { store } from "@/lib/store";
import type { InvestedRegion } from "@/lib/store";

// 强制每次请求重新执行（防 Next.js 路由级缓存）
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const snapshot = await getMarketSnapshot();

  // 按用户选择的投资区域过滤指数；未设置则默认 A 股
  const profile = await store.getProfile();
  const regions: InvestedRegion[] = (profile?.investedRegions && profile.investedRegions.length > 0)
    ? profile.investedRegions
    : ["A股"];
  const filteredIndices = snapshot.indices.filter((idx) => regions.includes(idx.region as InvestedRegion));

  return NextResponse.json({ ...snapshot, indices: filteredIndices, regions });
}
