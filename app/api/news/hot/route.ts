// 热点资讯列表 + 个性化匹配
// GET /api/news/hot?filter=personal|all
//
// 返回：每条新闻附带：
//   - matchedFunds: 命中持仓的基金（按 bullish/bearish 板块去匹配）
//   - isPersonalized: 是否命中持仓或偏好板块
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { store, type HotNewsItem, type NewsRelevance } from "@/lib/store";
import { buildFundIndustryMap, findFundsForSector } from "@/lib/agent/personalization";
import { classifyHeuristic } from "@/lib/agent/newsRelevance";
import { getOrCompute, hashStr } from "@/lib/apiCache";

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
  // 默认最多 5 条；前端可传 limit=N 覆盖
  const limit = Math.min(20, Math.max(1, parseInt(url.searchParams.get("limit") ?? "5", 10) || 5));

  const uid = (await cookies()).get("uid")?.value ?? "anonymous";
  const allNews = await store.getHotNews();
  const newsHash = hashStr(allNews.slice(0, 20).map((n) => n.id).join(",")).slice(0, 8);

  const result = await getOrCompute(
    `news-hot:${filter}:${newsHash}`,
    async () => computeHotNews(filter, limit, allNews),
    { scope: "user", uid, ttlMs: 600_000 },
  );

  // 重新 slice limit（缓存可能存了更大的结果集）
  return NextResponse.json({ ...result, items: result.items.slice(0, limit) });
}

async function computeHotNews(filter: string, limit: number, allNews: HotNewsItem[]) {
  // 只保留"今天 + 昨天"的资讯（容忍跨日，但保持时效性）
  const cutoff = Date.now() - 36 * 3600 * 1000;
  const news = allNews.filter((n) => new Date(n.publishedAt).getTime() >= cutoff);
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
    // 历史存量没有 relevance 时启发分类
    const relevance: NewsRelevance = n.relevance ?? classifyHeuristic(n.title, n.summary);
    // 个性化（持仓相关）严格定义：
    //   - 必须是 industry（行业级）资讯 —— macro 无论是否命中持仓板块都不算个性化
    //   - 且至少命中一只用户持仓基金（不再仅靠"偏好板块"，否则会把所有政策类都拉成个性化）
    const isPersonalized = relevance === "industry"
      && bullishMatches.concat(bearishMatches).some((m) => m.funds.length > 0);
    return { ...n, relevance, bullishMatches, bearishMatches, isPersonalized };
  });

  // 排序：scope=all 时把命中持仓的资讯顶到前面（同优先级内保留时间序）
  enriched.sort((a, b) => {
    if (a.isPersonalized !== b.isPersonalized) return a.isPersonalized ? -1 : 1;
    return a.publishedAt < b.publishedAt ? 1 : -1;
  });

  // 全局过滤：丢弃 noise + 所有单股事件 + 低质量摘要；再按归一化标题前 18 字去重
  const seenTitles = new Set<string>();
  const norm = (s: string) => s.replace(/[\s，。、,.《》【】<>()（）"'""''!！?？]/g, "").slice(0, 18);
  const filteredAll = enriched.filter((x) => {
    if (x.relevance === "noise") return false;
    if (x.relevance === "stock_event") return false;
    if ((x.summary?.length ?? 0) < 15) return false;
    const sig = norm(x.title);
    if (seenTitles.has(sig)) return false;
    seenTitles.add(sig);
    return true;
  });

  // 持仓相关：仅 industry 中命中您持仓基金的中微观资讯
  const personalizedNews = filteredAll.filter((x) => x.isPersonalized);

  // 宏观热点：所有 macro 类（政策 / 国家大事 / 经济指标 / 领导人发言 / 元首互动 / 关税 / 战争）
  // 即使其 bullish/bearishSectors 命中用户持仓板块也算宏观（与个性化互斥）
  const macroNews = filteredAll.filter((x) => x.relevance === "macro");

  const filtered = filter === "personal" ? personalizedNews : macroNews;

  return {
    items: filtered.slice(0, limit),
    counts: {
      total: enriched.length,
      personalized: personalizedNews.length,
      macro: macroNews.length,
    },
  };
}
