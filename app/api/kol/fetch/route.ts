import { NextResponse } from "next/server";
import { store } from "@/lib/store";
import { fetchJin10 } from "@/lib/scrapers/jin10";
import { fetchAnalystReports } from "@/lib/scrapers/eastmoney";
import { fetchCls } from "@/lib/scrapers/cls";
import { fetchXueqiuHot } from "@/lib/scrapers/xueqiu";

type SourceName = "jin10" | "analyst" | "cls" | "xueqiu" | "all";

// 兼容 GET：方便首页/KOL 页一进入就触发自动抓取
async function runFetch(source: SourceName = "all") {
  const results: { source: string; added: number; error?: string }[] = [];
  const all = source === "all";

  if (all || source === "jin10") {
    try {
      const o = await fetchJin10(30);
      for (const x of o) await store.addKolOpinion(x);
      results.push({ source: "金十快讯", added: o.length });
    } catch (e) {
      results.push({ source: "金十快讯", added: 0, error: (e as Error).message });
    }
  }
  if (all || source === "cls") {
    try {
      const o = await fetchCls(30);
      for (const x of o) await store.addKolOpinion(x);
      results.push({ source: "财联社电报", added: o.length });
    } catch (e) {
      results.push({ source: "财联社电报", added: 0, error: (e as Error).message });
    }
  }
  if (all || source === "analyst") {
    try {
      const o = await fetchAnalystReports(10);
      for (const x of o) await store.addKolOpinion(x);
      results.push({ source: "机构研报", added: o.length });
    } catch (e) {
      results.push({ source: "机构研报", added: 0, error: (e as Error).message });
    }
  }
  if (all || source === "xueqiu") {
    try {
      const o = await fetchXueqiuHot(105, 20);
      for (const x of o) await store.addKolOpinion(x);
      results.push({ source: "雪球热门", added: o.length });
    } catch (e) {
      results.push({ source: "雪球热门", added: 0, error: (e as Error).message });
    }
  }
  const opinions = (await store.getKolOpinions()).slice(0, 30);
  return { ok: true, total: results.reduce((s, r) => s + r.added, 0), results, opinions };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const source = (url.searchParams.get("source") as SourceName) || "all";
  return NextResponse.json(await runFetch(source));
}

export async function POST(req: Request) {
  const { source } = (await req.json()) as { source: SourceName };
  return NextResponse.json(await runFetch(source));
}
