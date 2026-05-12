// 热点资讯列表 + 个性化匹配
// GET /api/news/hot?filter=personal|all
//
// 返回：每条新闻附带：
//   - matchedFunds: 命中持仓的基金（按 bullish/bearish 板块去匹配）
//   - isPersonalized: 是否命中持仓或偏好板块
import { NextResponse } from "next/server";
import { store, type HotNewsItem } from "@/lib/store";
import { buildFundIndustryMap, findFundsForSector } from "@/lib/agent/personalization";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export interface SectorMatch {
  sector: string;
  funds: Array<{ fundCode: string; fundName: string }>;
  /** 是否是用户偏好板块（onboarding 时选的） */
  isPreferred: boolean;
}

export interface HotNewsResponseItem extends HotNewsItem {
  bullishMatches: SectorMatch[];
  bearishMatches: SectorMatch[];
  isPersonalized: boolean;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const filter = url.searchParams.get("filter") === "personal" ? "personal" : "all";

  const news = await store.getHotNews();
  const profile = await store.getProfile();
  const positions = await store.getPositions();
  const preferredSectors = new Set(profile?.preferredSectors ?? []);

  // 没有持仓 & 没设偏好 → 个性化等同全部
  const fundIndustryMap = positions.length > 0 ? await buildFundIndustryMap(positions) : [];

  const enriched: HotNewsResponseItem[] = news.map((n) => {
    const enrichSector = (sector: string): SectorMatch => ({
      sector,
      funds: findFundsForSector(fundIndustryMap, sector),
      isPreferred: preferredSectors.has(sector),
    });
    const bullishMatches = (n.bullishSectors ?? []).map(enrichSector);
    const bearishMatches = (n.bearishSectors ?? []).map(enrichSector);
    const isPersonalized = bullishMatches.concat(bearishMatches).some((m) => m.funds.length > 0 || m.isPreferred);
    return { ...n, bullishMatches, bearishMatches, isPersonalized };
  });

  const filtered = filter === "personal" ? enriched.filter((x) => x.isPersonalized) : enriched;

  return NextResponse.json({
    items: filtered,
    counts: {
      total: enriched.length,
      personalized: enriched.filter((x) => x.isPersonalized).length,
    },
  });
}
