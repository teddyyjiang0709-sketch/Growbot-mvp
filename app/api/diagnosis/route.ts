import { NextResponse } from "next/server";
import { store } from "@/lib/store";
import { diagnosePortfolio } from "@/lib/agent/diagnosis";
import { getMarketSnapshot } from "@/lib/providers/marketProvider";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const positions = await store.getPositions();
  // 取热门板块（涨幅前 6）作为 diagnosis 行动建议的输入
  let hotSectors: { name: string; changePct: number; weekChangePct?: number }[] = [];
  try {
    const market = await getMarketSnapshot(false); // 不要 trend，加快速度
    hotSectors = [...market.sectors]
      .sort((a, b) => b.changePct - a.changePct)
      .slice(0, 6)
      .map((s) => ({ name: s.name, changePct: s.changePct, weekChangePct: s.weekChangePct }));
  } catch {
    hotSectors = [];
  }
  return NextResponse.json(diagnosePortfolio(positions, { hotSectors }));
}
