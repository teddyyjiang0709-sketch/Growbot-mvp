// 基于持仓 + KOL 观点，生成"是否有异动风险"的 AI 摘要
// 改走 llmCall（Claude → DeepSeek 自动回落），失败原因透传到前端
import { NextResponse } from "next/server";
import { store } from "@/lib/store";
import { llmCall, parseJsonLoose } from "@/lib/llm/adapter";

interface SummaryResult {
  generatedAt: string;
  fundRisk: { level: "low" | "medium" | "high"; bullets: string[] };       // 持仓基金 / 板块 / 经理 异动
  stockRisk: { level: "low" | "medium" | "high"; bullets: string[] };      // 持仓基金的重仓股异动
  source: "llm" | "rule";
  llm_provider?: string;
  llm_error?: string;
}

function ruleFallback(positions: Awaited<ReturnType<typeof store.getPositions>>, opinions: Awaited<ReturnType<typeof store.getKolOpinions>>): SummaryResult {
  const fundNames = positions.map((p) => p.name);
  const sectors = Array.from(new Set(positions.map((p) => p.sector)));
  const hits: string[] = [];
  opinions.slice(0, 30).forEach((o) => {
    const matchedFund = fundNames.find((n) => o.content.includes(n.slice(0, 4)));
    const matchedSector = sectors.find((s) => o.content.includes(s));
    if (matchedFund) hits.push(`涉及持仓：${matchedFund} —— ${o.content.slice(0, 60)}`);
    else if (matchedSector) hits.push(`涉及板块：${matchedSector} —— ${o.content.slice(0, 60)}`);
  });
  return {
    generatedAt: new Date().toISOString(),
    fundRisk: {
      level: hits.length > 3 ? "medium" : "low",
      bullets: hits.length > 0 ? hits.slice(0, 3) : ["近期未在大V观点中检测到持仓基金 / 板块的明显异动信号。"],
    },
    stockRisk: {
      level: "low",
      bullets: ["持仓基金的重仓股需要基金披露季报数据，当前数据源未覆盖。建议关注季报公告。"],
    },
    source: "rule",
  };
}

export async function GET() {
  const positions = await store.getPositions();
  const opinions = (await store.getKolOpinions()).slice(0, 40);

  if (positions.length === 0) {
    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      fundRisk: { level: "low", bullets: ["暂无持仓数据，无法生成异动风险摘要。"] },
      stockRisk: { level: "low", bullets: ["暂无持仓数据。"] },
      source: "rule",
    } as SummaryResult);
  }

  if (opinions.length === 0) {
    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      fundRisk: { level: "low", bullets: ["暂无大V观点数据，先点击「一键抓取」获取。"] },
      stockRisk: { level: "low", bullets: ["暂无大V观点数据。"] },
      source: "rule",
    } as SummaryResult);
  }

  const positionStr = positions
    .map((p) => `${p.name}(${p.code}/${p.category}/${p.sector})`)
    .join("、");
  const opinionsStr = opinions
    .slice(0, 30)
    .map((o, i) => `${i + 1}. 【${o.kol}/${o.sentiment === "bullish" ? "看多" : o.sentiment === "bearish" ? "看空" : "中性"}】${o.content.slice(0, 100)}`)
    .join("\n");

  const prompt = `你是 GrowBot 投顾助手。请基于用户的【持仓】和最近的【大V/机构观点】，识别以下两个维度的异动风险：

【持仓】
${positionStr}

【大V/机构观点（最多 30 条）】
${opinionsStr}

请输出严格 JSON：
{
  "fundRisk": {
    "level": "low|medium|high",
    "bullets": [
      "持仓基金/板块/基金经理 是否有异动风险（最多 3 个 bullet，每个 50 字以内，必须引用具体观点编号或机构名）"
    ]
  },
  "stockRisk": {
    "level": "low|medium|high",
    "bullets": [
      "持仓基金的重仓股是否有异动风险（最多 3 个 bullet，每个 50 字以内）"
    ]
  }
}

要求：
1) 只关注与上述持仓直接相关的异动信号（基金本身、所属板块、基金经理、重仓股）
2) 没有相关信号时如实说"未检测到明显异动"，不要编造
3) 每条 bullet 必须有依据（来自哪个 KOL/机构）
4) 不要 markdown 代码块`;

  const llm = await llmCall(prompt, { tier: "standard", maxTokens: 1000, tag: "kol-summary" });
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
  console.warn("[kol-summary] LLM unavailable, fallback rule:", llm.provider, llm.error || "invalid JSON");
  return NextResponse.json({
    ...ruleFallback(positions, opinions),
    llm_provider: llm.provider,
    llm_error: llm.error || (llm.text ? "返回内容无法解析为 JSON" : "返回为空"),
  });
}
