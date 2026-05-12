// 东财财经要闻 7×24（column=102）
// 端点：https://newsapi.eastmoney.com/kuaixun/v1/getlist_102_ajaxResult_50_1_.html
// 返回 JSONP-style：`var ajaxResult={...};`
// 结构：{ LivesList: [{ id, newsid, title, simtitle, digest, simdigest, url_w, showtime, ... }] }
import type { HotNewsRaw } from "@/lib/store";

const HEADERS = { Referer: "https://kuaixun.eastmoney.com/", "User-Agent": "Mozilla/5.0" };

interface EmLiveItem {
  id?: string;
  newsid?: string;
  title?: string;
  simtitle?: string;
  digest?: string;
  simdigest?: string;
  url_w?: string;
  url_unique?: string;
  showtime?: string;
}

function stripJsonp(text: string): string {
  // 去掉 `var ajaxResult=` 前缀和尾部分号
  return text.replace(/^[^=]*=\s*/, "").replace(/;\s*$/, "").trim();
}

export async function fetchEastmoneyHotNews(count = 50): Promise<HotNewsRaw[]> {
  try {
    const url = `https://newsapi.eastmoney.com/kuaixun/v1/getlist_102_ajaxResult_${count}_1_.html`;
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) return [];
    const text = await res.text();
    const json = JSON.parse(stripJsonp(text)) as { LivesList?: EmLiveItem[] };
    const list = json.LivesList ?? [];
    return list
      .filter((item) => item.title && item.newsid)
      .map((item) => ({
        id: `em_${item.newsid}`,
        title: item.simtitle || item.title!,
        summary: (item.simdigest || item.digest || item.title!).replace(/^【[^】]+】/, "").trim(),
        source: "eastmoney" as const,
        publishedAt: item.showtime ? new Date(item.showtime.replace(" ", "T") + "+08:00").toISOString() : new Date().toISOString(),
        url: item.url_w,
      }));
  } catch (e) {
    console.warn("[eastmoneyNews]", (e as Error).message);
    return [];
  }
}
