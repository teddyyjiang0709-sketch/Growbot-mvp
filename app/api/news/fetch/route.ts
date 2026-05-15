// 抓取热点资讯（财联社 + 东财） + LLM 影响分析 + 入库
// 触发方式：POST 或 GET（前端点击"一键抓取"或首次进入页面）
import { NextResponse } from "next/server";
import { store } from "@/lib/store";
import { fetchClsHotNews } from "@/lib/scrapers/clsHotNews";
import { fetchEastmoneyHotNews } from "@/lib/scrapers/eastmoneyNews";
import { analyzeManyNews } from "@/lib/agent/newsImpact";

export const dynamic = "force-dynamic";

async function run() {
  // 1) 双源抓取（并发），各取 15 条 → 总量 30 条，平衡覆盖面与 LLM 成本
  const [cls, em] = await Promise.all([fetchClsHotNews(15), fetchEastmoneyHotNews(15)]);
  const raw = [...cls, ...em];

  // 2) 与已分析过的 id 做去重，节省 LLM 调用
  const existing = await store.getHotNews();
  const analyzedIds = new Set(existing.map((x) => x.id));
  const toAnalyze = raw.filter((x) => !analyzedIds.has(x.id));

  // 3) 并发分析（默认 8 条/批，吞吐 ≈ 旧版的 2.5×）
  const analyzed = await analyzeManyNews(toAnalyze);

  // 4) 合并入库（upsert 内部按 publishedAt 排序裁 80 条）
  await store.upsertHotNews(analyzed);

  return {
    fetched: raw.length,
    new_analyzed: analyzed.length,
    total_in_store: (await store.getHotNews()).length,
    sources: { cls: cls.length, eastmoney: em.length },
  };
}

export async function POST() {
  try {
    return NextResponse.json({ ok: true, ...(await run()) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...(await run()) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
