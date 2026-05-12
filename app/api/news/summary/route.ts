// 基于持仓 + 最新热点资讯，生成"是否有异动风险"的 AI 摘要
// 输入从 KOL 观点换成 HotNewsItem（带 bullish/bearish 板块标签的资讯）
// 输出和 /api/kol/summary 兼容，方便前端复用 SummaryBlock 组件
import { NextResponse } from "next/server";
import { store } from "@/lib/store";
import { llmCall, parseJsonLoose } from "@/lib/llm/adapter";
import { buildFundIndustryMap } from "@/lib/agent/personalization";

export const dynamic = "force-dynamic";
export const revalidate = 0;

interface SummaryResult {
  generatedAt: string;
  fundRisk: { level: "low" | "medium" | "high"; bullets: string[] };
  stockRisk: { level: "low" | "medium" | "high"; bullets: string[] };
  source: "llm" | "rule";
  llm_provider?: string;
  llm_error?: string;
}

function ruleFallback(personalizedCount: number, totalCount: number): SummaryResult {
  let level: "low" | "medium" | "high" = "low";
  if (personalizedCount >= 5) level = "high";
  else if (personalizedCount >= 2) level = "medium";

  return {
    generatedAt: new Date().toISOString(),
    fundRisk: {
      level,
      bullets:
        personalizedCount === 0
          ? ["近期 " + totalCount + " 条热点资讯中未检测到与持仓基金 / 板块直接相关的明显异动信号。"]
          : [`检测到约 ${personalizedCount} 条资讯涉及你的持仓板块，建议浏览下方个性化列表逐条复核。`],
    },
    stockRisk: {
      level: "low",
      bullets: ["重仓股个股层面的异动需要结合公告 / 季报，当前数据源覆盖偏宏观。"],
    },
    source: "rule",
  };
}

export async function GET() {
  const positions = await store.getPositions();
  const news = await store.getHotNews();

  if (positions.length === 0) {
    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      fundRisk: { level: "low", bullets: ["暂无持仓数据，无法生成异动风险摘要。"] },
      stockRisk: { level: "low", bullets: ["暂无持仓数据。"] },
      source: "rule",
    } as SummaryResult);
  }

  if (news.length === 0) {
    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      fundRisk: { level: "low", bullets: ["暂无热点资讯数据，先点击「一键抓取」获取。"] },
      stockRisk: { level: "low", bullets: ["暂无热点资讯数据。"] },
      source: "rule",
    } as SummaryResult);
  }

  // 构建持仓的板块覆盖
  const fundIndustryMap = await buildFundIndustryMap(positions);
  const myIndustries = new Set<string>();
  fundIndustryMap.forEach((m) => m.industries.forEach((i) => myIndustries.add(i)));

  // 挑出与持仓板块有交集的资讯（最多 20 条，节省 token）
  const personalizedNews = news.filter((n) =>
    [...(n.bullishSectors ?? []), ...(n.bearishSectors ?? [])].some((s) => myIndustries.has(s)),
  );
  const sample = (personalizedNews.length > 0 ? personalizedNews : news).slice(0, 20);

  const positionStr = positions.map((p) => `${p.name}(${p.code})`).join("、");
  const industriesStr = Array.from(myIndustries).join("、") || "（未穿透到行业）";
  const newsStr = sample
    .map((n, i) => {
      const tags = [
        ...(n.bullishSectors ?? []).map((s) => `利好:${s}`),
        ...(n.bearishSectors ?? []).map((s) => `利空:${s}`),
      ].join(" ");
      return `${i + 1}. [${n.source}] ${n.title}${tags ? `（${tags}）` : ""}`;
    })
    .join("\n");

  const prompt = `你是 GrowBot 投顾分析师。基于用户持仓的板块画像 + 最近的热点资讯，输出异动风险摘要。

【持仓】${positionStr}
【组合覆盖的高级行业】${industriesStr}

【最近热点资讯（最多 20 条，已带 AI 标注的利好/利空板块）】
${newsStr}

请输出严格 JSON（不要 markdown 代码块）：
{
  "fundRisk": {
    "level": "low|medium|high",
    "bullets": [
      "持仓基金 / 板块 / 经理 是否有异动风险（最多 3 个 bullet，每个 60 字内，必须引用资讯编号或资讯标题关键词）"
    ]
  },
  "stockRisk": {
    "level": "low|medium|high",
    "bullets": [
      "持仓基金的重仓股是否有异动风险（最多 3 个 bullet，每个 60 字内）"
    ]
  }
}

要求：
1) 只关注与持仓直接相关的异动（"组合覆盖的高级行业"中的板块、知名基金经理或重仓股）
2) 没有相关信号时如实说"未检测到明显异动"，不要编造
3) 每条 bullet 必须有依据（来自第 N 条资讯）
4) 利好集中 → level=low；多条利空叠加 → level=high；混合 → medium`;

  const llm = await llmCall(prompt, { tier: "standard", maxTokens: 1000 });
  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<{ fundRisk?: SummaryResult["fundRisk"]; stockRisk?: SummaryResult["stockRisk"] }>(llm.text);
    if (parsed?.fundRisk && parsed.stockRisk) {
      return NextResponse.json({
        generatedAt: new Date().toISOString(),
        fundRisk: parsed.fundRisk,
        stockRisk: parsed.stockRisk,
        source: "llm",
        llm_provider: llm.provider,
      } as SummaryResult);
    }
  }
  console.warn("[news-summary] LLM unavailable, rule fallback:", llm.provider, llm.error || "invalid JSON");
  return NextResponse.json({
    ...ruleFallback(personalizedNews.length, news.length),
    llm_provider: llm.provider,
    llm_error: llm.error || (llm.text ? "返回内容无法解析为 JSON" : "返回为空"),
  });
}
