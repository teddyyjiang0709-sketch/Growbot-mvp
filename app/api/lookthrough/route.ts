// 组合穿透：行业分布 + 主要公司覆盖（前十大重仓股）
// 借鉴 investassist3 PortfolioLookthroughService，单独成一个接口避免拖慢 /api/diagnosis
import { NextResponse } from "next/server";
import { store } from "@/lib/store";
import { lookthroughPortfolio, EMPTY_LOOKTHROUGH } from "@/lib/agent/lookthrough";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const positions = await store.getPositions();
    if (positions.length === 0) return NextResponse.json(EMPTY_LOOKTHROUGH);
    const result = await lookthroughPortfolio(positions);
    return NextResponse.json(result);
  } catch (e) {
    console.warn("[api/lookthrough]", (e as Error).message);
    return NextResponse.json(EMPTY_LOOKTHROUGH);
  }
}
