"use client";
import { useEffect, useState, useCallback } from "react";
import { Loader2, Sparkles, AlertTriangle, Download, ExternalLink, Newspaper, TrendingUp, TrendingDown } from "lucide-react";
import Nav, { SideNav } from "@/components/Nav";
import type { HotNewsResponseItem, SectorMatch } from "@/app/api/news/hot/route";

interface NewsSummary {
  generatedAt: string;
  fundRisk: { level: "low" | "medium" | "high"; bullets: string[] };
  stockRisk: { level: "low" | "medium" | "high"; bullets: string[] };
  source: "llm" | "rule";
  llm_provider?: string;
  llm_error?: string;
}

const RISK_BADGE: Record<string, { label: string; cls: string }> = {
  low: { label: "低风险", cls: "bg-sky-100 text-sky-700" },
  medium: { label: "需关注", cls: "bg-amber-100 text-amber-700" },
  high: { label: "高风险", cls: "bg-red-100 text-red-700" },
};

const SOURCE_LABEL: Record<string, string> = { cls: "财联社", eastmoney: "东方财富" };

function SummaryBlock({ title, risk }: { title: string; risk: NewsSummary["fundRisk"] }) {
  const cfg = RISK_BADGE[risk.level] ?? RISK_BADGE.low;
  return (
    <div className="bg-white rounded-xl p-3">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-semibold text-slate-700">{title}</span>
        <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${cfg.cls}`}>{cfg.label}</span>
      </div>
      <ul className="space-y-1.5">
        {risk.bullets.map((b, i) => (
          <li key={i} className="text-xs text-slate-600 leading-relaxed flex gap-1.5">
            <AlertTriangle size={11} className="text-sky-500 mt-0.5 shrink-0" />
            <span>{b}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 板块标签：未命中持仓时灰色；命中时高亮 + hover 弹出基金列表 tooltip */
function SectorTag({ match, kind }: { match: SectorMatch; kind: "bullish" | "bearish" }) {
  const matched = match.funds.length > 0 || match.isPreferred;
  const base = "text-[11px] px-1.5 py-0.5 rounded-md inline-flex items-center gap-0.5";
  if (!matched) {
    const color = kind === "bullish" ? "bg-red-50 text-red-400" : "bg-green-50 text-green-500";
    return <span className={`${base} ${color} opacity-70`}>{match.sector}</span>;
  }
  // 命中：高亮 + 加✦角标 + hover tooltip
  const highlight =
    kind === "bullish"
      ? "bg-red-500 text-white shadow-sm ring-1 ring-red-300"
      : "bg-green-600 text-white shadow-sm ring-1 ring-green-300";
  const tipLines: string[] = [];
  if (match.funds.length > 0) {
    tipLines.push("涉及持仓：");
    match.funds.forEach((f) => tipLines.push(`  · ${f.fundName}`));
  }
  if (match.isPreferred) tipLines.push(match.funds.length > 0 ? "（同时是你的偏好板块）" : "你的偏好板块");
  return (
    <span className="relative group inline-block">
      <span className={`${base} ${highlight} cursor-help font-semibold`}>
        ✦ {match.sector}
        {match.funds.length > 0 && <span className="opacity-75">·{match.funds.length}</span>}
      </span>
      <span className="hidden group-hover:block absolute z-30 left-0 top-full mt-1 bg-slate-800 text-white text-[11px] leading-relaxed rounded-lg px-2.5 py-1.5 shadow-lg whitespace-pre w-max max-w-[260px]">
        {tipLines.join("\n")}
      </span>
    </span>
  );
}

function NewsCard({ n }: { n: HotNewsResponseItem }) {
  const time = new Date(n.publishedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return (
    <div className={`card transition-colors ${n.isPersonalized ? "ring-1 ring-sky-100 bg-sky-50/30" : ""}`}>
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="tag bg-slate-100 text-slate-500">{SOURCE_LABEL[n.source] ?? n.source}</span>
          <span className="text-[10px] text-slate-400">{time}</span>
          {n.isPersonalized && <span className="tag bg-sky-100 text-sky-700 font-semibold">✦ 涉及持仓</span>}
        </div>
        {n.url && (
          <a href={n.url} target="_blank" rel="noopener noreferrer" className="text-slate-300 hover:text-sky-500 shrink-0">
            <ExternalLink size={13} />
          </a>
        )}
      </div>
      <h4 className="text-sm font-bold text-slate-800 leading-relaxed mb-1.5">{n.title}</h4>
      {n.summary && n.summary !== n.title && (
        <p className="text-xs text-slate-500 leading-relaxed mb-2 line-clamp-3">{n.summary}</p>
      )}

      {/* AI 一句话分析 */}
      <div className="bg-gradient-to-r from-sky-50 to-blue-50 rounded-lg px-2.5 py-1.5 mb-2">
        <div className="flex items-start gap-1.5">
          <Sparkles size={11} className="text-sky-600 shrink-0 mt-0.5" />
          <p className="text-xs text-slate-700 leading-relaxed flex-1">{n.aiImpact}</p>
        </div>
      </div>

      {/* 板块标签 */}
      {(n.bullishMatches.length > 0 || n.bearishMatches.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {n.bullishMatches.length > 0 && (
            <span className="text-slate-400 inline-flex items-center gap-0.5">
              <TrendingUp size={10} className="text-red-500" />
              利好
            </span>
          )}
          {n.bullishMatches.map((m) => (
            <SectorTag key={"b_" + m.sector} match={m} kind="bullish" />
          ))}
          {n.bearishMatches.length > 0 && (
            <span className="text-slate-400 inline-flex items-center gap-0.5 ml-2">
              <TrendingDown size={10} className="text-green-600" />
              利空
            </span>
          )}
          {n.bearishMatches.map((m) => (
            <SectorTag key={"r_" + m.sector} match={m} kind="bearish" />
          ))}
        </div>
      )}
    </div>
  );
}

export default function NewsPage() {
  const [items, setItems] = useState<HotNewsResponseItem[]>([]);
  const [counts, setCounts] = useState({ total: 0, personalized: 0 });
  const [scope, setScope] = useState<"personal" | "all">("personal");
  const [summary, setSummary] = useState<NewsSummary | null>(null);
  const [fetching, setFetching] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [firstLoading, setFirstLoading] = useState(true);

  const load = useCallback(async (s: "personal" | "all") => {
    const r = await fetch(`/api/news/hot?filter=${s}`);
    const j = await r.json();
    setItems(j.items ?? []);
    setCounts(j.counts ?? { total: 0, personalized: 0 });
  }, []);

  const loadSummary = useCallback(async () => {
    setSummarizing(true);
    try {
      const r = await fetch("/api/news/summary");
      setSummary(await r.json());
    } finally {
      setSummarizing(false);
    }
  }, []);

  const autoFetch = useCallback(async () => {
    setFetching(true);
    try {
      await fetch("/api/news/fetch", { method: "POST" });
      await load(scope);
    } finally {
      setFetching(false);
    }
  }, [load, scope]);

  // 首屏：先加载已有数据；空则自动抓一次
  useEffect(() => {
    (async () => {
      await load("personal");
      const r = await fetch("/api/news/hot?filter=all");
      const j = await r.json();
      if ((j.counts?.total ?? 0) === 0) {
        await autoFetch();
      }
      await loadSummary();
      setFirstLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // scope 切换时重新拉
  useEffect(() => { load(scope); }, [scope, load]);

  return (
    <div className="flex min-h-screen">
      <SideNav />
      <main className="flex-1 pb-20 md:pb-0">
        <div className="p-4 md:p-6 max-w-3xl mx-auto space-y-4">
          <div className="flex items-center justify-between pt-2">
            <div>
              <h1 className="text-xl font-bold text-slate-800">热点资讯</h1>
              <p className="text-xs text-slate-400 mt-0.5">财联社 + 东方财富 实时热点 · AI 标注利好/利空板块</p>
            </div>
            <button onClick={autoFetch} disabled={fetching} className="btn-secondary flex items-center gap-1 text-sm disabled:opacity-60">
              {fetching ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {fetching ? "抓取中" : "一键抓取"}
            </button>
          </div>

          {/* ===== AI 持仓异动摘要 ===== */}
          <div className="card border-sky-100 bg-gradient-to-br from-sky-50 to-blue-50">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center">
                  <Sparkles size={15} className="text-white" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-800">AI 持仓异动摘要</h3>
                  <p className="text-[10px] text-slate-500">基于持仓 + 最新热点资讯交叉分析</p>
                </div>
              </div>
              <button onClick={loadSummary} disabled={summarizing} className="text-xs text-sky-600 hover:text-sky-700 disabled:opacity-50 flex items-center gap-1">
                {summarizing && <Loader2 size={11} className="animate-spin" />}
                {summary ? "重新分析" : "生成"}
              </button>
            </div>
            {summary ? (
              <div className="space-y-3">
                <SummaryBlock title="🎯 持仓基金 / 板块 / 经理 异动" risk={summary.fundRisk} />
                <SummaryBlock title="📊 重仓股异动" risk={summary.stockRisk} />
                {summary.source === "rule" && (
                  <p className="text-[10px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1" title={summary.llm_error ?? ""}>
                    ⚠ AI 不可用（{summary.llm_provider ?? "claude"}），已降级为规则匹配{summary.llm_error ? `：${summary.llm_error}` : ""}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500 text-center py-3">{summarizing ? "AI 分析中..." : "点击右上角生成"}</p>
            )}
          </div>

          {/* ===== 个性化 / 全部 切换 ===== */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex bg-slate-100 rounded-xl p-0.5">
              {(["personal", "all"] as const).map((opt) => (
                <button
                  key={opt}
                  onClick={() => setScope(opt)}
                  className={`px-3 py-1 text-xs font-medium rounded-lg transition-colors ${scope === opt ? "bg-white text-sky-700 shadow-sm" : "text-slate-500"}`}
                >
                  {opt === "personal" ? `个性化 (${counts.personalized})` : `全部 (${counts.total})`}
                </button>
              ))}
            </div>
            {scope === "personal" && items.length === 0 && !firstLoading && (
              <p className="text-[11px] text-slate-400">未匹配到与持仓相关的资讯，可切到「全部」</p>
            )}
          </div>

          {/* ===== 资讯卡片列表 ===== */}
          {firstLoading || fetching ? (
            <div className="card text-center py-12">
              <Loader2 size={20} className="animate-spin text-sky-500 mx-auto mb-2" />
              <p className="text-slate-400 text-sm">{fetching ? "抓取并分析中..." : "加载中..."}</p>
            </div>
          ) : items.length === 0 ? (
            <div className="card text-center py-12">
              <Newspaper size={36} className="text-slate-200 mx-auto mb-3" />
              <p className="text-slate-400 mb-2">暂无资讯</p>
              <button onClick={autoFetch} className="btn-primary text-sm">立即抓取</button>
            </div>
          ) : (
            <div className="space-y-3">
              {items.map((n) => (
                <NewsCard key={n.id} n={n} />
              ))}
            </div>
          )}
        </div>
        <Nav />
      </main>
    </div>
  );
}
