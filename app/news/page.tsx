"use client";
import { useEffect, useState, useCallback } from "react";
import { Loader2, Sparkles, RefreshCw, ExternalLink, Newspaper, TrendingUp, TrendingDown } from "lucide-react";
import Nav, { SideNav } from "@/components/Nav";
import type { HotNewsResponseItem, SectorMatch } from "@/app/api/news/hot/route";

type SummaryBulletKind = "bullish" | "bearish" | "neutral";
interface SummaryBullet { text: string; kind: SummaryBulletKind }

interface NewsSummary {
  generatedAt: string;
  level?: "low" | "medium" | "high" | "none";
  /** 新结构化版（带 kind） */
  bullets?: Array<SummaryBullet | string>;
  /** 旧字段兼容 */
  fundRisk?: { level: "low" | "medium" | "high"; bullets: string[] };
  stockRisk?: { level: "low" | "medium" | "high"; bullets: string[] };
  source: "llm" | "rule";
  llm_provider?: string;
  llm_error?: string;
}

const LEVEL_BADGE: Record<string, { label: string; cls: string }> = {
  none:   { label: "本周安心",   cls: "bg-emerald-100 text-emerald-700" },
  low:    { label: "低风险",   cls: "bg-sky-100 text-sky-700" },
  medium: { label: "需关注",   cls: "bg-amber-100 text-amber-700" },
  high:   { label: "高风险",   cls: "bg-red-100 text-red-700" },
};

const SOURCE_LABEL: Record<string, string> = { cls: "财联社", eastmoney: "东方财富" };

/** 把 **xxx** 转成蓝色加粗 chip */
function highlightBullets(text: string) {
  const parts: Array<{ s: string; chip?: boolean }> = [];
  const re = /(\*\*[^*]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push({ s: text.slice(last, m.index) });
    parts.push({ s: m[0].slice(2, -2), chip: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ s: text.slice(last) });
  return parts.map((p, i) =>
    p.chip ? (
      <span key={i} className="inline-block px-1.5 py-0.5 mx-0.5 rounded bg-sky-50 text-sky-700 font-semibold text-[0.92em] border border-sky-100">{p.s}</span>
    ) : <span key={i}>{p.s}</span>
  );
}

/** 板块 chip：未命中灰色；命中高亮 + tooltip 显示基金 */
function SectorTag({ match, kind }: { match: SectorMatch; kind: "bullish" | "bearish" }) {
  const matched = match.funds.length > 0 || match.isPreferred;
  const base = "text-[10.5px] px-1.5 py-0.5 rounded-md inline-flex items-center gap-0.5";
  if (!matched) {
    const color = kind === "bullish" ? "bg-red-50/80 text-red-500" : "bg-green-50/80 text-green-600";
    return <span className={`${base} ${color}`}>{match.sector}</span>;
  }
  const highlight =
    kind === "bullish"
      ? "bg-red-500 text-white shadow-sm ring-1 ring-red-300"
      : "bg-green-600 text-white shadow-sm ring-1 ring-green-300";
  const tip: string[] = [];
  if (match.funds.length > 0) {
    tip.push("涉及您的持仓：");
    match.funds.forEach((f) => tip.push(`  · ${f.fundName}`));
  }
  if (match.isPreferred) tip.push(match.funds.length > 0 ? "（也是您的偏好板块）" : "您的偏好板块");
  return (
    <span className="relative group inline-block">
      <span className={`${base} ${highlight} cursor-help font-semibold`}>
        ✦ {match.sector}
        {match.funds.length > 0 && <span className="opacity-75">·{match.funds.length}</span>}
      </span>
      <span className="hidden group-hover:block absolute z-30 left-0 top-full mt-1 bg-slate-800 text-white text-[11px] leading-relaxed rounded-lg px-2.5 py-1.5 shadow-lg whitespace-pre w-max max-w-[260px]">
        {tip.join("\n")}
      </span>
    </span>
  );
}

function NewsCard({ n }: { n: HotNewsResponseItem }) {
  const time = new Date(n.publishedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return (
    <div className="card transition-colors">
      {/* 顶部 meta：来源 + 时间（不再展示"涉及您持仓"chip，因为整 tab 都是持仓相关） */}
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="tag bg-slate-100 text-slate-500">{SOURCE_LABEL[n.source] ?? n.source}</span>
          <span className="text-[10px] text-slate-400">{time}</span>
        </div>
        {n.url && (
          <a href={n.url} target="_blank" rel="noopener noreferrer" className="text-slate-300 hover:text-sky-500 shrink-0">
            <ExternalLink size={13} />
          </a>
        )}
      </div>

      {/* 标题 */}
      <h4 className="text-[14px] font-bold text-slate-900 leading-snug mb-1.5">{n.title}</h4>

      {/* 灰色摘要（确保完整句子；过短时跳过） */}
      {n.summary && n.summary.length >= 12 && n.summary !== n.title && (
        <p className="text-[12px] text-slate-500 leading-relaxed mb-2.5">
          {n.summary}{!/[。！？.!?]$/.test(n.summary) ? "…" : ""}
        </p>
      )}

      {/* AI 分析高亮块：含 AI 分析 + 利好/利空 chip */}
      <div className="bg-gradient-to-r from-sky-50 to-blue-50 rounded-lg px-3 py-2.5 border border-sky-100/60">
        <div className="flex items-start gap-1.5 mb-2">
          <Sparkles size={12} className="text-sky-600 shrink-0 mt-0.5" />
          <p className="text-[12.5px] text-slate-700 leading-relaxed flex-1">
            <span className="text-sky-700 font-bold mr-1.5">AI 分析</span>
            {n.aiImpact}
          </p>
        </div>

        {(n.bullishMatches.length > 0 || n.bearishMatches.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 mt-2 pt-2 border-t border-sky-100/60">
            {n.bullishMatches.length > 0 && (
              <span className="text-[10.5px] text-slate-500 inline-flex items-center gap-0.5">
                <TrendingUp size={10} className="text-red-500" /> 利好
              </span>
            )}
            {n.bullishMatches.map((m) => <SectorTag key={"b_" + m.sector} match={m} kind="bullish" />)}
            {n.bearishMatches.length > 0 && (
              <span className="text-[10.5px] text-slate-500 inline-flex items-center gap-0.5 ml-1.5">
                <TrendingDown size={10} className="text-green-600" /> 利空
              </span>
            )}
            {n.bearishMatches.map((m) => <SectorTag key={"r_" + m.sector} match={m} kind="bearish" />)}
          </div>
        )}
      </div>
    </div>
  );
}

export default function NewsPage() {
  const [items, setItems] = useState<HotNewsResponseItem[]>([]);
  const [counts, setCounts] = useState({ total: 0, personalized: 0, macro: 0 });
  const [scope, setScope] = useState<"personal" | "all">("personal");
  const [summary, setSummary] = useState<NewsSummary | null>(null);
  const [fetching, setFetching] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [firstLoading, setFirstLoading] = useState(true);

  const load = useCallback(async (s: "personal" | "all") => {
    const r = await fetch(`/api/news/hot?filter=${s}&limit=5`);
    const j = await r.json();
    setItems(j.items ?? []);
    setCounts({
      total: j.counts?.total ?? 0,
      personalized: j.counts?.personalized ?? 0,
      macro: j.counts?.macro ?? 0,
    });
  }, []);

  const loadSummary = useCallback(async (refresh = false) => {
    setSummarizing(true);
    try {
      const r = await fetch(`/api/news/summary${refresh ? "?refresh=1" : ""}`);
      setSummary(await r.json());
    } finally {
      setSummarizing(false);
    }
  }, []);

  const autoFetch = useCallback(async () => {
    setFetching(true);
    try {
      await fetch("/api/news/fetch", { method: "POST" });
      // 抓完新资讯后并行：重新加载列表 + 重跑 AI 摘要（带 refresh=1 绕过缓存）
      await Promise.all([
        load(scope),
        loadSummary(true),
      ]);
    } finally {
      setFetching(false);
    }
  }, [load, scope, loadSummary]);

  useEffect(() => {
    (async () => {
      const [, total] = await Promise.all([
        load("personal"),
        fetch("/api/news/hot?filter=all&limit=1").then((r) => r.json()).then((j) => j.counts?.total ?? 0),
      ]);
      setFirstLoading(false);
      loadSummary();
      if (total === 0) autoFetch();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(scope); }, [scope, load]);

  // 关键词启发：和后端 classifyBulletKind 保持一致，给老缓存（纯 string）兜底
  const classifyKind = (t: string): SummaryBulletKind => {
    let score = 0;
    const bullish = ["利好", "受益", "提振", "回暖", "向上", "改善", "增长", "突破", "扩张", "新高", "走强", "复苏", "兑现"];
    const bearish = ["利空", "拖累", "承压", "回撤", "走弱", "下跌", "下行", "缩减", "降速", "失速", "风险", "调整", "回调", "警惕", "压制"];
    for (const k of bullish) if (t.includes(k)) score++;
    for (const k of bearish) if (t.includes(k)) score--;
    return score > 0 ? "bullish" : score < 0 ? "bearish" : "neutral";
  };

  // 合并后的 summary bullets（优先 level/bullets 字段；回退到旧 fundRisk）
  const rawBullets: Array<SummaryBullet | string> =
    summary?.bullets && summary.bullets.length > 0
      ? summary.bullets
      : (summary?.fundRisk?.bullets ?? []);
  const sumBullets: SummaryBullet[] = rawBullets.map((b) =>
    typeof b === "string"
      ? { text: b, kind: classifyKind(b) }
      : { text: b.text, kind: b.kind ?? classifyKind(b.text) },
  );
  const sumLevel = summary?.level ?? summary?.fundRisk?.level ?? "low";
  const lvlCfg = LEVEL_BADGE[sumLevel] ?? LEVEL_BADGE.low;

  return (
    <div className="flex min-h-screen">
      <SideNav />
      <main className="flex-1 pb-20 md:pb-0">
        <div className="p-4 md:p-6 max-w-3xl mx-auto space-y-4">
          <div className="flex items-center justify-between pt-2">
            <div>
              <h1 className="text-xl font-bold text-slate-800">热点资讯</h1>
              <p className="text-xs text-slate-400 mt-0.5">捕捉与您有关的行业热点</p>
            </div>
            <button onClick={autoFetch} disabled={fetching} className="btn-secondary flex items-center gap-1 text-sm disabled:opacity-60">
              {fetching ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
              {fetching ? "刷新中" : "刷新"}
            </button>
          </div>

          {fetching && items.length > 0 && (
            <div className="flex items-center gap-2 px-3 py-1.5 bg-sky-50 text-sky-700 rounded-lg text-[11px]">
              <Loader2 size={11} className="animate-spin" />
              <span>正在抓取最新资讯并重新分析，完成后自动刷新…</span>
            </div>
          )}

          {/* ===== AI 摘要（合并版）===== */}
          <div className="card border-sky-100 bg-gradient-to-br from-sky-50 to-blue-50">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center">
                  <Sparkles size={15} className="text-white" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-800">AI 摘要</h3>
                  <p className="text-[10px] text-slate-500">基于您持仓与本周热点的交叉分析</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${lvlCfg.cls}`}>{lvlCfg.label}</span>
                <button onClick={() => loadSummary(true)} disabled={summarizing} className="text-xs text-sky-600 hover:text-sky-700 disabled:opacity-50 flex items-center gap-1">
                  {summarizing && <Loader2 size={11} className="animate-spin" />}
                  {summary ? "重新分析" : "生成"}
                </button>
              </div>
            </div>
            {summary ? (
              <div className="bg-white rounded-xl p-3">
                <ul className="space-y-2">
                  {sumBullets.map((b, i) => (
                    <li key={i} className="text-[12.5px] text-slate-700 leading-relaxed flex gap-1.5">
                      <span className="shrink-0 mt-0.5">
                        {b.kind === "bullish"
                          ? <TrendingUp size={13} className="text-red-500" />
                          : b.kind === "bearish"
                          ? <TrendingDown size={13} className="text-green-600" />
                          : <span className="text-sky-400 inline-block w-[13px] text-center">·</span>}
                      </span>
                      <span className="flex-1">{highlightBullets(b.text)}</span>
                    </li>
                  ))}
                </ul>
                {summary.source === "rule" && summary.llm_error && (
                  <p className="text-[10px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1 mt-2" title={summary.llm_error}>
                    ⚠ AI 不可用（{summary.llm_provider ?? "claude"}），已降级为规则摘要
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500 text-center py-3">{summarizing ? "AI 分析中..." : "点击右上角生成"}</p>
            )}
          </div>

          {/* ===== 持仓相关 / 宏观热点 切换 ===== */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex bg-slate-100 rounded-xl p-0.5">
              {([
                { key: "personal" as const, label: "持仓相关", count: counts.personalized },
                { key: "all" as const,      label: "宏观热点", count: counts.macro },
              ]).map((opt) => (
                <button
                  key={opt.key}
                  onClick={() => setScope(opt.key)}
                  className={`px-3 py-1 text-xs font-medium rounded-lg transition-colors ${scope === opt.key ? "bg-white text-sky-700 shadow-sm" : "text-slate-500"}`}
                >
                  {opt.label} ({opt.count})
                </button>
              ))}
            </div>
            {scope === "personal" && items.length === 0 && !firstLoading && (
              <p className="text-[11px] text-slate-400">本日暂无与您持仓相关的资讯</p>
            )}
          </div>

          {/* ===== 资讯卡片列表（最多 5 条）===== */}
          {firstLoading || (fetching && items.length === 0) ? (
            <div className="card text-center py-12">
              <Loader2 size={20} className="animate-spin text-sky-500 mx-auto mb-2" />
              <p className="text-slate-400 text-sm">{fetching ? "抓取并分析中..." : "加载中..."}</p>
            </div>
          ) : items.length === 0 ? (
            <div className="card text-center py-10">
              <Newspaper size={32} className="text-slate-200 mx-auto mb-2" />
              <p className="text-slate-400 text-sm">今日暂无{scope === "personal" ? "持仓相关" : "宏观热点"}资讯</p>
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
