// 基于持仓 + 最新热点资讯，生成"是否有异动风险"的 AI 摘要
// 输入从 KOL 观点换成 HotNewsItem（带 bullish/bearish 板块标签的资讯）
// 输出和 /api/kol/summary 兼容，方便前端复用 SummaryBlock 组件
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { store } from "@/lib/store";
import { llmCall, parseJsonLoose } from "@/lib/llm/adapter";
import { buildFundIndustryMap } from "@/lib/agent/personalization";
import { classifyHeuristic } from "@/lib/agent/newsRelevance";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// in-memory 缓存，key = uid + 日期 + 持仓 hash + 资讯 id 集合 hash
// 同一天同样的持仓 + 同样的资讯集 → 直接返回（毫秒级），避免重复 30s+ 的 LLM 调用。
const summaryCache = new Map<string, { result: SummaryResult; ts: number }>();
const CACHE_TTL_MS = 4 * 3600 * 1000; // 4h

export type SummaryBulletKind = "bullish" | "bearish" | "neutral";
export interface SummaryBullet {
  text: string;
  /** 该 bullet 的整体倾向：利好 / 利空 / 中性。前端用箭头颜色区分 */
  kind: SummaryBulletKind;
}

interface SummaryResult {
  generatedAt: string;
  /** 合并 fundRisk + stockRisk → 单一 bullets 列表（含持仓基金/板块/经理/重仓股的异动） */
  level: "low" | "medium" | "high" | "none";
  /** 结构化版（新）：含 sentiment */
  bullets: SummaryBullet[];
  /** 兼容旧字段（前端如果还用 fundRisk/stockRisk 渲染不会崩） */
  fundRisk: { level: "low" | "medium" | "high"; bullets: string[] };
  stockRisk: { level: "low" | "medium" | "high"; bullets: string[] };
  source: "llm" | "rule";
  llm_provider?: string;
  llm_error?: string;
}

function fallbackEmpty(): SummaryResult {
  const msg = "本周暂无异动资讯，请您放心持有。";
  return {
    generatedAt: new Date().toISOString(),
    level: "none",
    bullets: [{ text: msg, kind: "neutral" }],
    fundRisk: { level: "low", bullets: [msg] },
    stockRisk: { level: "low", bullets: [] },
    source: "rule",
  };
}

function ruleFallback(personalizedCount: number, totalCount: number): SummaryResult {
  if (personalizedCount === 0) return fallbackEmpty();
  const level: "low" | "medium" | "high" = personalizedCount >= 5 ? "high" : personalizedCount >= 2 ? "medium" : "low";
  const msg = `本周检测到约 ${personalizedCount} 条资讯涉及您的持仓板块（共 ${totalCount} 条），建议留意下方持仓相关列表。`;
  return {
    generatedAt: new Date().toISOString(),
    level,
    bullets: [{ text: msg, kind: "neutral" }],
    fundRisk: { level, bullets: [msg] },
    stockRisk: { level: "low", bullets: [] },
    source: "rule",
  };
}

/** 启发式判断 bullet 倾向：基于关键词出现频率 */
function classifyBulletKind(text: string): SummaryBulletKind {
  // 净加分计数：利好 +1，利空 -1
  let score = 0;
  const bullishKw = ["利好", "受益", "提振", "回暖", "向上", "改善", "增长", "突破", "扩张", "新高", "走强", "复苏", "兑现"];
  const bearishKw = ["利空", "拖累", "承压", "回撤", "走弱", "下跌", "下行", "缩减", "降速", "失速", "风险", "调整", "回调", "警惕", "压制"];
  for (const k of bullishKw) if (text.includes(k)) score++;
  for (const k of bearishKw) if (text.includes(k)) score--;
  if (score > 0) return "bullish";
  if (score < 0) return "bearish";
  return "neutral";
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const forceRefresh = url.searchParams.get("refresh") === "1";
  const uid = (await cookies()).get("uid")?.value ?? "anonymous";

  const positions = await store.getPositions();
  const news = await store.getHotNews();

  if (positions.length === 0) {
    return NextResponse.json({
      ...fallbackEmpty(),
      bullets: [{ text: "暂无持仓数据，无法生成异动摘要。先在「持仓」录入基金。", kind: "neutral" as const }],
    } satisfies SummaryResult);
  }

  if (news.length === 0) {
    return NextResponse.json({
      ...fallbackEmpty(),
      bullets: [{ text: "暂无热点资讯数据，先点击「一键抓取」获取。", kind: "neutral" as const }],
    } satisfies SummaryResult);
  }

  // 只保留近 7 天的资讯（"本周"口径）
  const oneWeekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const recentNews = news.filter((n) => new Date(n.publishedAt).getTime() >= oneWeekAgo);
  if (recentNews.length === 0) {
    return NextResponse.json(fallbackEmpty());
  }

  // 缓存命中
  const today = new Date().toISOString().slice(0, 10);
  const posHash = positions.map((p) => `${p.code}:${p.shares}`).sort().join("|");
  const newsHash = recentNews.map((n) => n.id).sort().join("|").slice(0, 100);
  const cacheKey = `${uid}:${today}:${posHash}:${newsHash}`;
  if (!forceRefresh) {
    const hit = summaryCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      return NextResponse.json(hit.result);
    }
  }

  // 构建持仓的板块覆盖
  const fundIndustryMap = await buildFundIndustryMap(positions);
  const myIndustries = new Set<string>();
  fundIndustryMap.forEach((m) => m.industries.forEach((i) => myIndustries.add(i)));

  // 关键：与 /api/news/hot 的"持仓相关 tab"使用同一套过滤 + 归一化标题去重，
  // 否则 LLM 会引用前端看不见的资讯（单股事件 / 重复条目）。
  // relevance 字段缺失时（老存量）走启发式分类，保证和 hot 路由的展示一致。
  const seenTitles = new Set<string>();
  const normTitle = (s: string) => s.replace(/[\s，。、,.《》【】<>()（）"'""''!！?？]/g, "").slice(0, 18);
  const displayableNews = recentNews.filter((n) => {
    const rel = n.relevance ?? classifyHeuristic(n.title, n.summary);
    if (rel === "noise") return false;
    if (rel === "stock_event") return false;
    if ((n.summary?.length ?? 0) < 15) return false;
    const sig = normTitle(n.title);
    if (seenTitles.has(sig)) return false;
    seenTitles.add(sig);
    return true;
  });

  // 再挑出与持仓板块有交集的近 7 天资讯
  const personalizedNews = displayableNews.filter((n) =>
    [...(n.bullishSectors ?? []), ...(n.bearishSectors ?? [])].some((s) => myIndustries.has(s)),
  );
  if (personalizedNews.length === 0) {
    return NextResponse.json(fallbackEmpty());
  }
  const sample = personalizedNews.slice(0, 15);

  const positionStr = positions.map((p) => `${p.name}(${p.code})`).join("、");
  const industriesStr = Array.from(myIndustries).join("、") || "（未穿透到行业）";
  // 用短标题代替"第N条"，避免引用编号与前端列表对不上
  const newsStr = sample
    .map((n) => {
      const tags = [
        ...(n.bullishSectors ?? []).map((s) => `利好:${s}`),
        ...(n.bearishSectors ?? []).map((s) => `利空:${s}`),
      ].join(" ");
      return `· 「${n.title}」${tags ? `（${tags}）` : ""}`;
    })
    .join("\n");

  const prompt = `您是 GrowBot 投顾分析师，**直接对客户讲解**。基于客户持仓的板块画像 + 最近的热点资讯，输出异动风险摘要。全程使用"您 / 您的"，禁止第三人称转述。

【您的持仓】${positionStr}
【您组合覆盖的高级行业】${industriesStr}

【本周与您持仓相关的资讯（这些标题与前端列表完全一致）】
${newsStr}

请输出严格 JSON（不要 markdown 代码块）：
{
  "level": "low | medium | high",
  "bullets": [
    {
      "kind": "bullish | bearish | neutral",
      "text": "把您持仓相关的【基金 / 板块 / 经理 / 重仓股】异动合并成 2-4 条要点。每条 60-100 字。"
    }
  ]
}

要求：
1) **直接对客户讲解**：全程使用 "您 / 您的"，禁止"用户"等第三人称
2) **只能基于上面给出的资讯标题作答**，禁止编造或引用未列出的资讯
3) 引用资讯时用 **短标题片段（4-8 字）** 而非"第N条"编号，例如："油价推升通胀"、"南向资金净买入"
4) 没有相关信号时返回 bullets = [{"kind":"neutral","text":"本周暂无异动资讯，请您放心持有。"}]，level = "low"
5) **每条 bullet 都要打 kind 标签**：净利好 → bullish；净利空 → bearish；混合或纯陈述 → neutral
6) 利好集中 → level=low；多条利空叠加 → level=high；混合 → medium
7) 基金名 / 板块名 / 经理名 用 \`**xxx**\` 加粗`;

  const llm = await llmCall(prompt, { tier: "standard", maxTokens: 1000, tag: "news-summary" });
  if (llm.text && !llm.error) {
    type RawBullet = string | { text?: string; kind?: SummaryBulletKind };
    const parsed = parseJsonLoose<{ level?: "low" | "medium" | "high"; bullets?: RawBullet[] }>(llm.text);
    if (parsed?.bullets && parsed.bullets.length > 0) {
      const lvl = parsed.level ?? "low";
      const structured: SummaryBullet[] = parsed.bullets.map((b) => {
        if (typeof b === "string") {
          return { text: b, kind: classifyBulletKind(b) };
        }
        const text = (b.text ?? "").toString().trim();
        const kind: SummaryBulletKind =
          b.kind === "bullish" || b.kind === "bearish" || b.kind === "neutral"
            ? b.kind
            : classifyBulletKind(text);
        return { text, kind };
      }).filter((b) => b.text.length > 0);

      const result: SummaryResult = {
        generatedAt: new Date().toISOString(),
        level: lvl,
        bullets: structured,
        // 旧字段兼容
        fundRisk: { level: lvl, bullets: structured.map((b) => b.text) },
        stockRisk: { level: "low", bullets: [] },
        source: "llm",
        llm_provider: llm.provider,
      };
      summaryCache.set(cacheKey, { result, ts: Date.now() });
      return NextResponse.json(result);
    }
  }
  console.warn("[news-summary] LLM unavailable, rule fallback:", llm.provider, llm.error || "invalid JSON");
  const result: SummaryResult = {
    ...ruleFallback(personalizedNews.length, recentNews.length),
    llm_provider: llm.provider,
    llm_error: llm.error || (llm.text ? "返回内容无法解析为 JSON" : "返回为空"),
  };
  summaryCache.set(cacheKey, { result, ts: Date.now() });
  return NextResponse.json(result);
}
