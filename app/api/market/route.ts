import { NextResponse } from "next/server";
import { getMarketSnapshot } from "@/lib/providers/marketProvider";
import { store } from "@/lib/store";
import type { InvestedRegion } from "@/lib/store";
import { getOrCompute } from "@/lib/apiCache";

// 强制每次请求重新执行（防 Next.js 路由级缓存）
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const profile = await store.getProfile();
  const regions: InvestedRegion[] = (profile?.investedRegions && profile.investedRegions.length > 0)
    ? profile.investedRegions
    : ["A股"];
  const regionsHash = [...regions].sort().join(",");

  const result = await getOrCompute(
    `market:${regionsHash}`,
    async () => {
      const snapshot = await getMarketSnapshot();
      const filteredIndices = snapshot.indices.filter((idx) => regions.includes(idx.region as InvestedRegion));
      return { ...snapshot, indices: filteredIndices, regions };
    },
    { scope: "global", ttlMs: 300_000 },
  );

  return NextResponse.json(result);
}
