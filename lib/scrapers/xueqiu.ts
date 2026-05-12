// 雪球热门讨论 / 大V 时间线
// 雪球公开接口需要先访问首页获取 cookie（Set-Cookie: xq_a_token），再带着访问 v4/statuses/public_timeline_by_category.json
// 参考开源项目：
//   - https://github.com/uname-yang/pysnowball
//   - https://github.com/decaywood/XueQiuSuperSpider
// 当前实现：抓取"热门"频道（category_id=-1 全部 / 105 沪深 / 102 港股 / 103 美股）
import type { KolOpinion } from "@/lib/store";

const XQ_HOME = "https://xueqiu.com";
const XQ_HEADERS_BASE = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  Referer: "https://xueqiu.com/",
  Accept: "application/json, text/plain, */*",
};

let cachedCookie: { value: string; expiresAt: number } | null = null;

async function getCookie(): Promise<string> {
  if (cachedCookie && Date.now() < cachedCookie.expiresAt) return cachedCookie.value;
  const res = await fetch(XQ_HOME, { headers: XQ_HEADERS_BASE, signal: AbortSignal.timeout(8000) });
  // Next.js fetch 暴露 Set-Cookie via headers.getSetCookie() 不一定可用；用 raw header
  const setCookie = res.headers.get("set-cookie") ?? "";
  // 提取关键 cookie：xq_a_token, xqat, xq_r_token, u
  const parts: string[] = [];
  for (const piece of setCookie.split(/,(?=\s*\w+=)/)) {
    const kv = piece.split(";")[0].trim();
    if (/^(xq_a_token|xqat|xq_r_token|u|s)=/.test(kv)) parts.push(kv);
  }
  const value = parts.join("; ");
  cachedCookie = { value, expiresAt: Date.now() + 30 * 60_000 }; // 缓存 30 分钟
  return value;
}

interface XqStatus {
  id: number;
  user?: { screen_name?: string };
  text?: string;
  description?: string;
  title?: string;
  created_at?: number;
  retweet_status?: XqStatus;
  source?: string;
}
interface XqResp { list?: XqStatus[] }

function strip(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

function classify(t: string): "bullish" | "bearish" | "neutral" {
  const b = ["看多", "买入", "加仓", "底部", "起涨", "突破", "反转", "受益"].filter((w) => t.includes(w)).length;
  const d = ["看空", "卖出", "减仓", "顶部", "见顶", "高估", "回避", "套牢"].filter((w) => t.includes(w)).length;
  return b > d ? "bullish" : d > b ? "bearish" : "neutral";
}

function topics(t: string): string[] {
  const map: Record<string, string[]> = {
    "AI算力": ["AI", "算力", "英伟达", "GPU"],
    "半导体": ["半导体", "芯片", "存储"],
    "新能源": ["光伏", "锂电", "新能源", "储能"],
    "消费": ["白酒", "消费"],
    "医药": ["医药", "创新药", "CXO"],
    "金融": ["银行", "券商", "保险"],
    "港股": ["港股", "恒生"],
    "美股": ["美股", "纳指", "标普"],
  };
  return Object.entries(map).filter(([, kws]) => kws.some((k) => t.includes(k))).map(([k]) => k).slice(0, 3);
}

/** 抓取雪球某分类下的公开热门时间线 */
export async function fetchXueqiuHot(categoryId = 105, count = 20): Promise<KolOpinion[]> {
  try {
    const cookie = await getCookie();
    if (!cookie) {
      console.warn("[xueqiu] no cookie acquired");
      return [];
    }
    const url = `https://xueqiu.com/v4/statuses/public_timeline_by_category.json?since_id=-1&max_id=-1&count=${count}&category=${categoryId}`;
    const res = await fetch(url, {
      headers: { ...XQ_HEADERS_BASE, Cookie: cookie },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!res.ok) {
      console.warn("[xueqiu] hot status", res.status);
      return [];
    }
    const json = (await res.json()) as XqResp;
    const items = json.list ?? [];
    return items
      .map((s) => {
        const src = s.retweet_status ?? s;
        const raw = src.text || src.description || src.title || "";
        return { text: strip(raw), kol: src.user?.screen_name || "雪球用户", time: src.created_at ?? Date.now() };
      })
      .filter((x) => x.text.length > 20)
      .slice(0, 12)
      .map((x) => ({
        kol: x.kol,
        platform: "雪球热门",
        content: `${x.text.slice(0, 200)}${x.text.length > 200 ? "..." : ""}`,
        sentiment: classify(x.text),
        topics: topics(x.text),
        manualInput: false,
      }));
  } catch (e) {
    console.error("[xueqiu]", (e as Error).message);
    return [];
  }
}

/** 抓取指定大V用户主页时间线（需要 user_id；未来可由 settings 配置一份白名单） */
export async function fetchXueqiuUser(userId: string, count = 10): Promise<KolOpinion[]> {
  try {
    const cookie = await getCookie();
    const url = `https://xueqiu.com/v4/statuses/user_timeline.json?user_id=${userId}&page=1&count=${count}`;
    const res = await fetch(url, {
      headers: { ...XQ_HEADERS_BASE, Cookie: cookie },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { statuses?: XqStatus[] };
    const items = json.statuses ?? [];
    return items
      .map((s) => {
        const src = s.retweet_status ?? s;
        const raw = src.text || src.description || "";
        return { text: strip(raw), kol: src.user?.screen_name || `用户${userId}` };
      })
      .filter((x) => x.text.length > 20)
      .slice(0, count)
      .map((x) => ({
        kol: x.kol,
        platform: "雪球大V",
        content: `${x.text.slice(0, 220)}${x.text.length > 220 ? "..." : ""}`,
        sentiment: classify(x.text),
        topics: topics(x.text),
        manualInput: false,
      }));
  } catch (e) {
    console.error("[xueqiu/user]", (e as Error).message);
    return [];
  }
}
