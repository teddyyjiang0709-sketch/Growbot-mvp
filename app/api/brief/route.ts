import { NextResponse } from "next/server";
import { store } from "@/lib/store";
import { getMarketSnapshot } from "@/lib/providers/marketProvider";
import { generateDailyBrief } from "@/lib/claude";
import { diagnosePortfolio } from "@/lib/agent/diagnosis";

export async function GET() {
  return NextResponse.json(await store.getLatestBrief());
}

export async function POST() {
  const profile = await store.getProfile();
  if (!profile) {
    return NextResponse.json({ error: "请先完成投资风格设置" }, { status: 400 });
  }

  const positions = await store.getPositions();
  const market = await getMarketSnapshot();
  const kolOpinions = await store.getKolOpinions();
  const diagnosis = diagnosePortfolio(positions);

  const sections = await generateDailyBrief({
    profile,
    positions,
    marketIndices: market.indices,
    sectors: market.sectors,
    kolOpinions,
    diagnosis,
  });

  const brief = {
    date: new Date().toISOString().split("T")[0],
    sections,
    kolOpinions: kolOpinions.slice(0, 5),
    generatedAt: new Date().toISOString(),
    dataSource: { market: market.source },
  };

  await store.addDailyBrief(brief);
  return NextResponse.json(brief);
}
