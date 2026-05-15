// 单条热点资讯的 AI 影响分析
// 输入：title + summary
// 输出：一句话潜在影响 + 利好高级行业 + 利空高级行业
//
// 高级行业词表对齐 lib/providers/holdingsProvider.ts 的 INDUSTRY_ALIAS_MAP，
// 保证可以与"组合穿透"的行业一一对上，从而实现 UI 上的高亮匹配。
import type { HotNewsRaw, HotNewsItem, NewsRelevance } from "@/lib/store";
import { llmCall, parseJsonLoose } from "@/lib/llm/adapter";

const VALID_RELEVANCE: NewsRelevance[] = ["macro", "industry", "stock_event", "noise"];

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

const PROMPT_TEMPLATE = (title: string, summary: string) => `你是 GrowBot 投顾分析师。基于下面这条财经资讯，做深度影响分析。

【标题】${title}
【摘要】${summary.slice(0, 350)}

请输出严格 JSON（不要 markdown 代码块）：
{
  "relevance": "资讯类型四选一：macro（宏观政策/国家大事/经济指标/央行动作/国际局势）| industry（行业级利好或利空，影响整个板块）| stock_event（单家公司涨停/业绩/收购/异常波动）| noise（与投资决策无关：人事/广告/八卦/标题党）",
  "impact": "深度分析（80-150 字）。结构：先一句话点明对 A 股的方向性影响（利好 / 利空 / 中性），再说明传导逻辑（政策→行业→个股 或 产业链上下游），最后给一句操作启示。",
  "bullishSectors": ["利好板块名"],
  "bearishSectors": ["利空板块名"]
}

【板块词表】只能从下列高级行业里选（每边最多 3 个，没有就给空数组）：
${HIGH_LEVEL_INDUSTRIES.join("、")}

要求：
1. **relevance 必出**，严格按定义判断。识别标准：
   - macro：央行 / 财政部 / 证监会发声、利率变动、CPI/PMI 数据、政策文件、**国家领导人发言/会晤/通话/出访（习近平/李强/拜登/特朗普/普京/泽连斯基等）**、**两国元首交谈或双边/多边外交事件**、关税/制裁/战争停火等国际大事 → 即使可能利好/利空某个具体板块，relevance 也必须填 macro
   - industry：影响**整个行业**的事件（如"AI 算力需求强劲"、"光伏新政"、"白酒消费回暖"），**且发起方不是国家领导人/中央部委**
   - stock_event：单家公司涨停 / 季报 / 收购 / 个股异常（即使影响板块，也优先归 stock_event）
   - noise：八卦 / 人事调整 / 标题党 / 与 A 股无明显关联
2. impact 必须基于资讯内容，不能编造数据；如信息不足说"信息不足以判断"
3. **传导逻辑**必须显式写出来——不要只说"利好半导体"，要说"AMD 财报超预期 → 验证 AI 算力需求强劲 → 国内算力链跟随受益"
4. 利好/利空板块必须能从资讯直接推出。可同时存在（如降息利好非银利空银行净息差）。资讯无关 A 股或 relevance=noise 时两数组返回 []
5. 词表外的板块名一律不写
6. 严禁绝对化语言，用"或、可能、建议留意"`;

interface RawLLMOutput {
  relevance?: unknown;
  impact?: string;
  bullishSectors?: unknown;
  bearishSectors?: unknown;
}

function normalizeRelevance(v: unknown): NewsRelevance | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim() as NewsRelevance;
  return VALID_RELEVANCE.includes(t) ? t : undefined;
}

export async function analyzeOneNews(news: HotNewsRaw): Promise<HotNewsItem> {
  const prompt = PROMPT_TEMPLATE(news.title, news.summary);
  const llm = await llmCall(prompt, { tier: "bulk", maxTokens: 700, tag: "news-impact" });

  let impact = "";
  let bullish: HighLevelIndustry[] = [];
  let bearish: HighLevelIndustry[] = [];
  let relevance: NewsRelevance | undefined;

  if (llm.text && !llm.error) {
    const parsed = parseJsonLoose<RawLLMOutput>(llm.text);
    if (parsed) {
      impact = (parsed.impact ?? "").toString().trim();
      bullish = normalizeSectorList(parsed.bullishSectors);
      bearish = normalizeSectorList(parsed.bearishSectors);
      relevance = normalizeRelevance(parsed.relevance);
    }
  }

  if (!impact) {
    impact = news.summary.slice(0, 60) || news.title.slice(0, 60);
  }

  return {
    ...news,
    aiImpact: impact,
    bullishSectors: bullish,
    bearishSectors: bearish,
    relevance,
    analysis_provider: llm.provider + (llm.error ? `(${llm.error.slice(0, 40)})` : ""),
    analyzedAt: new Date().toISOString(),
  };
}

/** 并发分析多条；默认 8 条/批以提升吞吐。失败的条目仍返回（带兜底文案）。 */
export async function analyzeManyNews(items: HotNewsRaw[], concurrency = 8): Promise<HotNewsItem[]> {
  const results: HotNewsItem[] = [];
  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    const batchResults = await Promise.all(batch.map((it) => analyzeOneNews(it).catch((e) => ({
      ...it,
      aiImpact: it.summary.slice(0, 60) || it.title.slice(0, 60),
      bullishSectors: [],
      bearishSectors: [],
      relevance: undefined,
      analysis_provider: `error:${(e as Error).message.slice(0, 40)}`,
      analyzedAt: new Date().toISOString(),
    } as HotNewsItem))));
    results.push(...batchResults);
  }
  return results;
}
