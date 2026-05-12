// 财联社电报：参考 AKShare stock_telegraph_cls 的接口路径
// 公开接口：https://www.cls.cn/nodeapi/updateTelegraphList?app=CailianpressWeb&os=web&sv=8.4.6
// 数据形态：{ data: { roll_data: [{ ctime, descr, title, type, ... }] } }
import type { KolOpinion } from "@/lib/store";

const CLS_HEADERS = { Referer: "https://www.cls.cn/telegraph", "User-Agent": "Mozilla/5.0" };

// 关键词同 jin10 复用一份本地集合，避免相互依赖
const KEYWORDS = [
  "A股", "沪深", "创业板", "科创", "上证", "深证", "中证", "纳指", "美联储", "降息", "降准", "MLF", "LPR",
  "央行", "证监会", "财政部", "发改委", "工信部", "国常会", "政治局",
  "北向", "外资", "南向", "公募", "私募", "ETF", "REITs",
  "AI", "算力", "半导体", "光伏", "新能源", "白酒", "医药", "军工", "消费", "金融", "银行", "保险",
  "涨停", "跌停", "题材", "概念", "板块", "政策", "数据", "PMI", "CPI", "GDP",
];
function isRelevant(t: string): boolean {
  return KEYWORDS.some((k) => t.includes(k));
}

function guessSentiment(t: string): "bullish" | "bearish" | "neutral" {
  const b = ["利好", "降息", "降准", "宽松", "支持", "增长", "回暖", "突破", "新高", "上调"].filter((w) => t.includes(w)).length;
  const d = ["利空", "加息", "收紧", "下调", "回落", "暴跌", "新低", "违约", "退市", "风险"].filter((w) => t.includes(w)).length;
  return b > d ? "bullish" : d > b ? "bearish" : "neutral";
}

const TOPIC_MAP: Record<string, string[]> = {
  "宏观政策": ["央行", "证监会", "财政部", "发改委", "国常会", "政治局", "降准", "降息", "LPR"],
  "AI算力": ["AI", "算力", "GPU", "大模型", "英伟达", "ChatGPT"],
  "半导体": ["半导体", "芯片", "存储", "晶圆", "光刻"],
  "新能源": ["光伏", "锂电", "新能源", "储能", "电动车"],
  "消费": ["白酒", "消费", "餐饮", "白电"],
  "医药": ["医药", "创新药", "CXO", "集采"],
  "金融": ["银行", "券商", "保险", "金融"],
  "外资": ["北向", "外资", "MSCI", "富时"],
};
function extractTopics(t: string): string[] {
  return Object.entries(TOPIC_MAP)
    .filter(([, kws]) => kws.some((k) => t.includes(k)))
    .map(([topic]) => topic)
    .slice(0, 3);
}

interface ClsItem {
  ctime: number;
  descr?: string;
  title?: string;
  type?: number;
  is_ad?: number;
}
interface ClsResp { data?: { roll_data?: ClsItem[] } }

export async function fetchCls(count = 30): Promise<KolOpinion[]> {
  try {
    const url = `https://www.cls.cn/nodeapi/updateTelegraphList?app=CailianpressWeb&os=web&sv=8.4.6&last_time=&refresh_type=1&rn=${count}`;
    const res = await fetch(url, { headers: CLS_HEADERS, signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) {
      console.warn("[cls] status", res.status);
      return [];
    }
    const json = (await res.json()) as ClsResp;
    const items = json.data?.roll_data ?? [];
    return items
      .filter((it) => !it.is_ad)
      .map((it) => {
        const text = (it.descr || it.title || "").trim();
        const time = new Date(it.ctime * 1000).toISOString().slice(11, 16);
        return { text, time };
      })
      .filter((x) => x.text.length > 10 && isRelevant(x.text))
      .slice(0, 12)
      .map((x) => ({
        kol: "财联社",
        platform: "财联社电报",
        content: `[${x.time}] ${x.text}`,
        sentiment: guessSentiment(x.text),
        topics: extractTopics(x.text),
        manualInput: false,
      }));
  } catch (e) {
    console.error("[cls]", (e as Error).message);
    return [];
  }
}
