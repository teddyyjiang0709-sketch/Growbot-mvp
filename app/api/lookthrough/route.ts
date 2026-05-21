// 组合穿透：行业分布 + 主要公司覆盖（前十大重仓股）
// 借鉴 investassist3 PortfolioLookthroughService，单独成一个接口避免拖慢 /api/diagnosis
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { store } from "@/lib/store";
import { lookthroughPortfolio, EMPTY_LOOKTHROUGH } from "@/lib/agent/lookthrough";
import { getOrCompute, hashStr } from "@/lib/apiCache";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const positions = await store.getPositions();
    if (positions.length === 0) return NextResponse.json(EMPTY_LOOKTHROUGH);

    const uid = (await cookies()).get("uid")?.value ?? "anonymous";
    const posHash = hashStr(positions.map((p) => `${p.code}:${p.shares}`).sort().join("|"));

    const result = await getOrCompute(
      `lookthrough:${posHash}`,
      () => lookthroughPortfolio(positions),
      { scope: "user", uid, ttlMs: 86_400_000 },
    );
    return NextResponse.json(result);
  } catch (e) {
    console.warn("[api/lookthrough]", (e as Error).message);
    return NextResponse.json(EMPTY_LOOKTHROUGH);
  }
}
