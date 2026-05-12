import type { KolOpinion } from "@/lib/store";
const JIN10_HEADERS = { "x-app-id": "bVBF4FyRTn5NJF5n", "x-version": "1.0.0", Referer: "https://www.jin10.com/", "User-Agent": "Mozilla/5.0" };
const KEYWORDS = ["A股","沪深","创业板","科创板","上证","深证","基金","ETF","公募","私募","央行","降息","降准","MLF","LPR","政策","监管","证监会","人民币","汇率","GDP","CPI","PMI","美联储","北向资金","外资","涨停","跌停","大盘","牛市","熊市","板块","概念股"];
function isRelevant(t: string) { return KEYWORDS.some(k => t.includes(k)); }
function stripHtml(h: string) { return h.replace(/<[^>]+>/g,"").replace(/&nbsp;/g," ").trim(); }
function guessSentiment(t: string): "bullish"|"bearish"|"neutral" {
  const b=["降息","降准","利好","上涨","反弹","新高","宽松","救市"].filter(w=>t.includes(w)).length;
  const d=["加息","收紧","利空","下跌","暴跌","风险","违约","衰退"].filter(w=>t.includes(w)).length;
  return b>d?"bullish":d>b?"bearish":"neutral";
}
function extractTopics(t: string): string[] {
  const map: Record<string,string[]> = {"宏观政策":["央行","降准","降息","LPR","政策","证监会"],"人民币":["人民币","汇率"],"A股":["A股","上证","沪深","大盘","创业板"],"基金":["基金","ETF","公募"],"美联储":["美联储","美元"],"科技":["AI","芯片","半导体"]};
  return Object.entries(map).filter(([,kws])=>kws.some(k=>t.includes(k))).map(([topic])=>topic).slice(0,3);
}
export async function fetchJin10(count=30): Promise<KolOpinion[]> {
  try {
    const res = await fetch(`https://flash-api.jin10.com/get_flash_list?category=1&vip=0&rn=${count}`, { headers: JIN10_HEADERS });
    const json = await res.json() as { data: Array<{time:string;data:{content?:string;title?:string}}> };
    return (json.data??[]).map(it=>({time:it.time,content:stripHtml(it.data?.content??it.data?.title??"")}))
      .filter(it=>it.content.length>10&&isRelevant(it.content)).slice(0,10)
      .map(it=>({ kol:"金十数据", platform:"金十数据", content:`[${it.time.slice(5,16)}] ${it.content}`, sentiment:guessSentiment(it.content), topics:extractTopics(it.content), manualInput:false }));
  } catch(e) { console.error("[jin10]",e); return []; }
}
