// 单条热点资讯的 AI 影响分析
// 输入：title + summary
// 输出：一句话潜在影响 + 利好高级行业 + 利空高级行业
//
// 高级行业词表对齐 lib/providers/holdingsProvider.ts 的 INDUSTRY_ALIAS_MAP，
// 保证可以与"组合穿透"的行业一一对上，从而实现 UI 上的高亮匹配。
import type { HotNewsRaw, HotNewsItem } from "@/lib/store";
import { llmCall, parseJsonLoose } from "@/lib/llm/adapter";

// 与 holdingsProvider 的高级行业完全对齐
export const HIGH_LEVEL_INDUSTRIES = [
  "消费",
  "TMT",
  "新能源设备",
  "高端制造",
  "汽车产业链",
  "医药",
  "银行",
  "非银金融",
  "周期资源",
  "地产链",
  "公用事业",
  "交通运输",
  "农林牧渔",
  "社会服务",
] as const;

export type HighLevelIndustry = (typeof HIGH_LEVEL_INDUSTRIES)[number];

function normalizeSectorList(arr: unknown): HighLevelIndustry[] {
  if (!Array.isArray(arr)) return [];
  const out: HighLevelIndustry[] = [];
  for (const v of arr) {
    if (typeof v !== "string") continue;
    const trimmed = v.trim() as HighLevelIndustry;
    if ((HIGH_LEVEL_INDUSTRIES as readonly string[]).includes(trimmed)) {
      if (!out.includes(trimmed)) out.push(trimmed);
    }
  }
  return out.slice(0, 5);
}

const PROMPT_TEMPLATE = (title: string, summary: string) => `你是 GrowBot 投顾分析师。请基于下面这条财经资讯，判断它对 A 股的潜在影响。

【标题】${title}
【摘要】${summary.slice(0, 280)}

请输出严格 JSON（不要 markdown 代码块）：
{
  "impact": "一句话说明潜在影响（30-70 字），说清楚利好/利空逻辑，禁绝对化语言",
  "bullishSectors": ["利好板块名"],
  "bearishSectors": ["利空板块名"]
}

【板块词表】只能从下列高级行业里选（每边最多 3 个，没有就给空数组）：
${HIGH_LEVEL_INDUSTRIES.join("、")}

要求：
1. impact 必须基于资讯内容，不能编造数据
2. 利好 / 利空板块必须能从资讯内容直接推出来，不要硬塞
3. 利好和利空可以同时存在（比如降息利好非银金融但利空银行净息差）
4. 若资讯过于中性或与 A 股无关，两个数组都返回 []
5. 词表外的板块名一律不要写`;

interface RawLLMOutput {
  impact?: string;
  bullishSectors?: unknown;
  bearishSectors?: unknown;
}

export async function analyzeOneNews(news: HotNewsRaw): Promise<HotNewsItem> {
  const prompt = PROMPT_TEMPLATE(news.title, news.summary);
  const llm = await llmCall(prompt, { tier: "bulk", maxTokens: 400 });

  let impact = "";
  let bullish: HighLevelIndustry[] = [];
  let bearish: HighLevelIndustry[] = [];

  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<RawLLMOutput>(llm.text);
    if (parsed) {
      impact = (parsed.impact ?? "").toString().trim();
      bullish = normalizeSectorList(parsed.bullishSectors);
      bearish = normalizeSectorList(parsed.bearishSectors);
    }
  }

  if (!impact) {
    // 兜底：截断摘要做 impact，板块留空
    impact = news.summary.slice(0, 60) || news.title.slice(0, 60);
  }

  return {
    ...news,
    aiImpact: impact,
    bullishSectors: bullish,
    bearishSectors: bearish,
    analysis_provider: llm.provider + (llm.error ? `(${llm.error.slice(0, 40)})` : ""),
    analyzedAt: new Date().toISOString(),
  };
}

/** 并发分析多条；做了 3 条/批的小并发避免打爆 LLM 限流。失败的条目仍返回（带兜底文案）。 */
export async function analyzeManyNews(items: HotNewsRaw[], concurrency = 3): Promise<HotNewsItem[]> {
  const results: HotNewsItem[] = [];
  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    const batchResults = await Promise.all(batch.map((it) => analyzeOneNews(it).catch((e) => ({
      ...it,
      aiImpact: it.summary.slice(0, 60) || it.title.slice(0, 60),
      bullishSectors: [],
      bearishSectors: [],
      analysis_provider: `error:${(e as Error).message.slice(0, 40)}`,
      analyzedAt: new Date().toISOString(),
    }))));
    results.push(...batchResults);
  }
  return results;
}
