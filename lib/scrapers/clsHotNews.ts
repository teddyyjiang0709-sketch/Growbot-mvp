// 财联社电报（输出 HotNewsRaw 用于热点资讯模块）
// 端点：https://www.cls.cn/nodeapi/updateTelegraphList
// 与 lib/scrapers/cls.ts 区分：那个面向旧的"大V观点"流（带 kol/sentiment 字段），
// 这个只取原始标题 + 摘要 + 时间，把情绪/标签留给 LLM 阶段。
import type { HotNewsRaw } from "@/lib/store";

const HEADERS = { Referer: "https://www.cls.cn/telegraph", "User-Agent": "Mozilla/5.0" };

interface ClsItem {
  id?: number;
  ctime?: number;
  modified_time?: number;
  descr?: string;
  title?: string;
  type?: number;
  is_ad?: number;
  shareurl?: string;
}

interface ClsResp { data?: { roll_data?: ClsItem[] } }

export async function fetchClsHotNews(count = 40): Promise<HotNewsRaw[]> {
  try {
    const url = `https://www.cls.cn/nodeapi/updateTelegraphList?app=CailianpressWeb&os=web&sv=8.4.6&last_time=&refresh_type=1&rn=${count}`;
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) return [];
    const json = (await res.json()) as ClsResp;
    const items = json.data?.roll_data ?? [];
    return items
      .filter((it) => !it.is_ad && (it.descr || it.title))
      .map((it) => {
        const title = (it.title || it.descr || "").trim().slice(0, 80);
        const summary = (it.descr || it.title || "").replace(/^【[^】]+】/, "").trim();
        const ts = (it.ctime ?? it.modified_time ?? 0) * 1000;
        return {
          id: `cls_${it.id ?? ts}`,
          title,
          summary,
          source: "cls" as const,
          publishedAt: ts > 0 ? new Date(ts).toISOString() : new Date().toISOString(),
          url: it.shareurl,
        };
      })
      .filter((x) => x.summary.length >= 8);
  } catch (e) {
    console.warn("[clsHotNews]", (e as Error).message);
    return [];
  }
}
