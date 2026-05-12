import type { KolOpinion } from "@/lib/store";
const EM_HEADERS = { Referer:"https://data.eastmoney.com/report/", "User-Agent":"Mozilla/5.0" };
const RATING_MAP: Record<string,"bullish"|"bearish"|"neutral"> = { "买入":"bullish","强烈推荐":"bullish","增持":"bullish","中性":"neutral","持有":"neutral","推荐":"bullish","减持":"bearish","卖出":"bearish","回避":"bearish" };
interface ReportItem { orgSName:string; stockName:string; title:string; emRatingName:string; publishDate:string; industryName:string; }
export async function fetchAnalystReports(count=10): Promise<KolOpinion[]> {
  try {
    const today=new Date().toISOString().split("T")[0];
    const start=new Date(Date.now()-3*864e5).toISOString().split("T")[0];
    const url=`https://reportapi.eastmoney.com/report/list?cb=datatable9527&industryCode=*&pageSize=${count}&pageNo=1&fields=&qType=0&rateType=0&beginTime=${start}&endTime=${today}`;
    const text=await(await fetch(url,{headers:EM_HEADERS})).text();
    const m=text.match(/datatable\d+\(([\s\S]*)\)/);
    if(!m) return [];
    const items=(JSON.parse(m[1]) as {data:ReportItem[]}).data??[];
    return items.slice(0,count).map(it=>({
      kol:it.orgSName||"匿名机构", platform:"东财研报",
      content:`【${it.orgSName}】${it.stockName}：${it.title}。评级：${it.emRatingName||"未披露"}`,
      sentiment:RATING_MAP[it.emRatingName?.trim()]??"neutral",
      topics:[it.industryName,it.stockName].filter(Boolean).slice(0,3),
      manualInput:false,
    }));
  } catch(e) { console.error("[eastmoney]",e); return []; }
}
