"use client";
import { useEffect, useState, useCallback } from "react";
import { RefreshCw, Sparkles, BarChart3, Newspaper, Activity, Globe2, Gauge } from "lucide-react";
import type { UserProfile, FundPosition, DailyBrief, BriefBullet, BriefSection } from "@/lib/store";
import type { ExtendedMarketIndex } from "@/lib/providers/marketProvider";
import type { Temperature, ZoneTag } from "@/lib/analysis/industryClassifier";
import type { SignalRow, SignalState } from "@/lib/analysis/topSignals";
import type { EnrichedSector } from "@/lib/analysis/sectorAdvice";
import Sparkline from "@/components/Sparkline";

/** 涨红跌绿，自动加粗 */
function Pct({ v, className = "", showSign = true }: { v: number; className?: string; showSign?: boolean }) {
  const cls = v > 0 ? "up" : v < 0 ? "down" : "flat";
  return <span className={`${cls} ${className}`}>{showSign && v > 0 ? "+" : ""}{v.toFixed(2)}%</span>;
}

/** 文本中的 +0.42% / -1.85% / **xxx** 高亮加粗 */
function HighlightText({ text }: { text: string }) {
  const parts: Array<{ s: string; isUp?: boolean; isDown?: boolean; bold?: boolean }> = [];
  const regex = /([+\-]?\d+(?:\.\d+)?%|\¥[+\-]?\d+(?:\.\d+)?|\*\*[^*]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) parts.push({ s: text.slice(last, m.index) });
    const tok = m[0];
    if (tok.startsWith("**")) parts.push({ s: tok.slice(2, -2), bold: true });
    else if (tok.endsWith("%")) {
      const num = parseFloat(tok);
      parts.push({ s: tok, isUp: num > 0, isDown: num < 0, bold: true });
    } else parts.push({ s: tok, bold: true });
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push({ s: text.slice(last) });
  return (
    <>
      {parts.map((p, i) => {
        if (p.isUp) return <span key={i} className="up">{p.s}</span>;
        if (p.isDown) return <span key={i} className="down">{p.s}</span>;
        if (p.bold) return <span key={i} className="font-bold">{p.s}</span>;
        return <span key={i}>{p.s}</span>;
      })}
    </>
  );
}

/** 一段简报：summary 蓝色加粗在最上面，bullets 紧凑灰底 */
function BriefSectionCard({ icon: Icon, sec }: { icon: React.ComponentType<{ size?: number; className?: string }>; sec: BriefSection }) {
  return (
    <div className="bg-slate-50/60 rounded-2xl p-4">
      <div className="flex items-center gap-2 mb-3">
        <Icon size={15} className="text-sky-600" />
        <span className="text-sm font-semibold text-slate-700">{sec.title}</span>
      </div>
      {sec.summary && (
        <div className="bg-sky-50 border-l-4 border-sky-500 rounded-r-lg px-3 py-2.5 mb-3">
          <p className="text-sm font-bold text-sky-900 leading-relaxed">
            <HighlightText text={sec.summary} />
          </p>
        </div>
      )}
      <ul className="space-y-1.5">
        {sec.bullets.map((b: BriefBullet, i: number) => (
          <li key={i} className="text-xs text-slate-600 leading-relaxed flex gap-1.5">
            <span className="text-slate-300 mt-1.5 shrink-0">•</span>
            <span className="flex-1"><HighlightText text={b.text} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 大盘指数：分区域 + 国旗 + sparkline */
function GroupedIndices({ indices }: { indices: ExtendedMarketIndex[] }) {
  if (indices.length === 0) {
    return (
      <p className="text-sm text-slate-400 text-center py-6">
        当前未选择投资市场。可在「投资风格」开启港股 / 美股等。
      </p>
    );
  }
  const regions: Record<string, ExtendedMarketIndex[]> = {};
  indices.forEach((idx) => { (regions[idx.region] ||= []).push(idx); });
  const order: ExtendedMarketIndex["region"][] = ["A股", "港股", "美股", "亚太", "欧洲", "全球"];

  return (
    <div className="space-y-4">
      {order.filter((r) => regions[r]?.length).map((region) => (
        <div key={region}>
          <p className="text-[11px] text-slate-400 mb-2 font-medium">{region}</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {regions[region].map((idx) => (
              <div key={idx.code} className="bg-slate-50 rounded-xl p-2.5 flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 mb-0.5">
                    <span className="text-base shrink-0">{idx.flag}</span>
                    <span className="text-xs text-slate-700 font-medium truncate">{idx.name}</span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-sm font-bold text-slate-800 tabular-nums">{idx.current.toFixed(2)}</span>
                    <Pct v={idx.changePct} className="text-[11px]" />
                  </div>
                  <div className="flex gap-2 text-[10px] text-slate-400 mt-0.5">
                    {idx.weekChangePct !== undefined && <span>周 <Pct v={idx.weekChangePct} className="text-[10px]" /></span>}
                    {idx.monthChangePct !== undefined && <span>月 <Pct v={idx.monthChangePct} className="text-[10px]" /></span>}
                  </div>
                </div>
                <div className="w-24 shrink-0">
                  <Sparkline data={idx.trend ?? []} height={36} />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** ==== 板块卡片：每个板块独立卡 + 主题色圆形 logo + PE/PB ==== */
const SECTOR_THEMES: Array<{ kw: string[]; emoji: string; color: string }> = [
  { kw: ["航天", "航空", "军工", "导弹", "兵器"], emoji: "✈️", color: "from-blue-500 to-indigo-600" },
  { kw: ["半导体", "芯片", "集成电路", "光学", "光刻"], emoji: "💎", color: "from-violet-500 to-purple-600" },
  { kw: ["AI", "人工智能", "机器人", "云计算", "通信", "通信线缆", "其他通信"], emoji: "🤖", color: "from-cyan-500 to-blue-600" },
  { kw: ["新能源", "光伏", "电池", "锂电", "风电", "储能"], emoji: "⚡", color: "from-emerald-500 to-teal-600" },
  { kw: ["白酒", "食品", "饮料", "家电", "纺织", "服装", "纺织服饰", "家居", "印染", "印刷"], emoji: "🍷", color: "from-rose-500 to-pink-600" },
  { kw: ["医药", "生物", "医疗", "医疗器械", "诊断", "中药"], emoji: "💊", color: "from-fuchsia-500 to-rose-500" },
  { kw: ["银行", "保险", "证券", "金融"], emoji: "🏦", color: "from-amber-500 to-orange-600" },
  { kw: ["地产", "房产", "建筑", "建材", "水泥", "钢铁"], emoji: "🏗️", color: "from-stone-500 to-zinc-600" },
  { kw: ["汽车", "车身", "整车", "汽车零部件"], emoji: "🚗", color: "from-red-500 to-orange-600" },
  { kw: ["煤炭", "石油", "油田", "化工", "塑料"], emoji: "🛢️", color: "from-yellow-600 to-amber-700" },
  { kw: ["农林", "牧渔", "种业", "畜牧"], emoji: "🌾", color: "from-lime-500 to-green-600" },
  { kw: ["旅游", "餐饮", "酒店", "传媒", "影视", "游戏"], emoji: "🎮", color: "from-pink-500 to-rose-600" },
  { kw: ["铁路", "公路", "物流", "航运", "港口"], emoji: "🚂", color: "from-sky-500 to-blue-600" },
  { kw: ["电力", "公用事业", "环保"], emoji: "💡", color: "from-yellow-400 to-amber-500" },
];

function pickTheme(sectorName: string): { emoji: string; color: string } {
  for (const t of SECTOR_THEMES) {
    if (t.kw.some((k) => sectorName.includes(k))) return { emoji: t.emoji, color: t.color };
  }
  return { emoji: "📊", color: "from-slate-400 to-slate-500" };
}

/* ==== 板块卡片：表现 + 估值分位 + 决策建议（新版统一视图）==== */
const TEMP_BADGE: Record<Temperature, { bg: string; text: string; label: string }> = {
  "极热": { bg: "bg-red-100",     text: "text-red-700",     label: "🔴极热" },
  "过热": { bg: "bg-orange-100",  text: "text-orange-700",  label: "🟠过热" },
  "温":   { bg: "bg-amber-100",   text: "text-amber-700",   label: "🟡温" },
  "中性": { bg: "bg-emerald-100", text: "text-emerald-700", label: "🟢中性" },
  "凉":   { bg: "bg-sky-100",     text: "text-sky-700",     label: "🔵凉" },
  "极冷": { bg: "bg-indigo-100",  text: "text-indigo-700",  label: "🟦极冷" },
};

const ZONE_BADGE: Record<ZoneTag, { bg: string; text: string; label: string }> = {
  "A_强者突破": { bg: "bg-orange-50",  text: "text-orange-700",  label: "A 强者突破" },
  "B_普通过热": { bg: "bg-amber-50",   text: "text-amber-700",   label: "B 普通过热" },
  "C_危险泡沫": { bg: "bg-red-50",     text: "text-red-700",     label: "C 危险泡沫" },
  "D_强者错杀": { bg: "bg-emerald-50", text: "text-emerald-700", label: "D 强者错杀" },
  "E_价值陷阱": { bg: "bg-zinc-100",   text: "text-zinc-700",    label: "E 价值陷阱" },
  "F_待催化":   { bg: "bg-sky-50",     text: "text-sky-700",     label: "F 待催化" },
  "中性":       { bg: "bg-slate-100",  text: "text-slate-600",   label: "中性" },
};

type SectorFilter = "all" | "alert" | "ambush";

function pctLabel(p?: number): string { return p === undefined ? "—" : `${(p * 100).toFixed(0)}%`; }

function SectorCards({ sectors, filter }: { sectors: EnrichedSector[]; filter: SectorFilter }) {
  let list = sectors;
  if (filter === "alert") {
    list = sectors.filter((s) => s.zone === "A_强者突破" || s.zone === "B_普通过热" || s.zone === "C_危险泡沫");
  } else if (filter === "ambush") {
    list = sectors.filter((s) => s.zone === "D_强者错杀" || s.zone === "E_价值陷阱" || s.zone === "F_待催化");
  }

  // 排序：警惕区按 pe 分位倒序（最贵在前），埋伏区按正序（最便宜在前），默认按今日涨跌
  if (filter === "alert") list = [...list].sort((a, b) => (b.pePctile ?? 0) - (a.pePctile ?? 0));
  else if (filter === "ambush") list = [...list].sort((a, b) => (a.pePctile ?? 1) - (b.pePctile ?? 1));
  else list = [...list].sort((a, b) => b.changePct - a.changePct);

  if (list.length === 0) {
    return <p className="text-sm text-slate-400 text-center py-6">该筛选下暂无板块</p>;
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {list.map((s) => {
        const theme = pickTheme(s.name);
        const tBadge = TEMP_BADGE[s.temperature];
        const zBadge = ZONE_BADGE[s.zone];
        return (
          <div key={s.code} className="bg-white rounded-2xl border border-slate-100 p-3.5 hover:shadow-sm transition-shadow">
            {/* 第一行：logo + 名字 + 今日 */}
            <div className="flex items-center gap-3">
              <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${theme.color} flex items-center justify-center text-lg shrink-0 shadow-sm`}>
                <span>{theme.emoji}</span>
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2 mb-0.5">
                  <h4 className="text-sm font-bold text-slate-800 truncate">{s.name}</h4>
                  <Pct v={s.changePct} className="text-base shrink-0 tabular-nums" />
                </div>
                <div className="flex gap-2 items-center text-[10px] text-slate-400">
                  {s.weekChangePct !== undefined && <span>周 <Pct v={s.weekChangePct} className="text-[10px]" /></span>}
                  {s.monthChangePct !== undefined && <span>月 <Pct v={s.monthChangePct} className="text-[10px]" /></span>}
                  {s.swIndustry && <span className="text-slate-300">· 申万 {s.swIndustry}</span>}
                </div>
              </div>
            </div>

            {/* 标签条：温度 + 区域 */}
            <div className="mt-2.5 flex items-center gap-1.5 flex-wrap">
              <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${tBadge.bg} ${tBadge.text}`}>{tBadge.label}</span>
              <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${zBadge.bg} ${zBadge.text}`}>{zBadge.label}</span>
              {s.adviceSource === "估值规则" && (
                <span className="text-[10px] text-slate-400">⚠ 无历史分位，仅用 PE 绝对值近似</span>
              )}
            </div>

            {/* 估值四宫格：PE-TTM / PB / PE 分位 / PB 分位 */}
            <div className="mt-3 grid grid-cols-4 gap-1.5 text-[11px]">
              <div className="bg-slate-50 rounded-lg px-2 py-1.5">
                <div className="text-slate-400 text-[10px]">PE-TTM</div>
                <div className="font-semibold text-slate-700">{s.peTtm !== undefined ? s.peTtm.toFixed(1) : "—"}</div>
              </div>
              <div className="bg-slate-50 rounded-lg px-2 py-1.5">
                <div className="text-slate-400 text-[10px]">PB</div>
                <div className="font-semibold text-slate-700">{s.pb !== undefined ? s.pb.toFixed(2) : "—"}</div>
              </div>
              <div className="bg-slate-50 rounded-lg px-2 py-1.5">
                <div className="text-slate-400 text-[10px]">PE 分位</div>
                <div className={`font-semibold ${s.pePctile === undefined ? "text-slate-300" : s.pePctile >= 0.8 ? "text-red-600" : s.pePctile <= 0.2 ? "text-emerald-600" : "text-slate-700"}`}>
                  {pctLabel(s.pePctile)}
                </div>
              </div>
              <div className="bg-slate-50 rounded-lg px-2 py-1.5">
                <div className="text-slate-400 text-[10px]">PB 分位</div>
                <div className={`font-semibold ${s.pbPctile === undefined ? "text-slate-300" : s.pbPctile >= 0.8 ? "text-red-600" : s.pbPctile <= 0.2 ? "text-emerald-600" : "text-slate-700"}`}>
                  {pctLabel(s.pbPctile)}
                </div>
              </div>
            </div>

            {/* 走势 sparkline */}
            {s.trend && s.trend.length > 1 && (
              <div className="mt-2 h-6">
                <Sparkline data={s.trend} height={24} />
              </div>
            )}

            {/* 决策建议（核心）*/}
            <div className="mt-2.5 bg-sky-50 border-l-4 border-sky-500 rounded-r-lg px-2.5 py-2">
              <p className="text-[12px] font-medium text-sky-900 leading-relaxed">{s.advice}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface MarketSnapshot {
  indices: ExtendedMarketIndex[];
  source: "eastmoney" | "mock";
  fetchedAt: string;
  regions?: string[];
}

/* ==== 板块分析综合数据（来自 /api/sectors/enriched）==== */
interface EnrichedResp {
  fetchedAt: string;
  sectors: EnrichedSector[];
  heat: {
    source: string;
    asOf?: string;
    summary: { total: number; byTemperature: Record<Temperature, number>; byZone: Record<ZoneTag, number> };
    warnings: string[];
  };
  topSignals: {
    score: number;
    verdict: string;
    rows: SignalRow[];
    warnings: string[];
  };
  warnings?: string[];
}

const TEMP_STYLE: Record<Temperature, { bg: string; text: string; short: string }> = {
  "极热": { bg: "bg-red-100",     text: "text-red-700",     short: "🔴极热" },
  "过热": { bg: "bg-orange-100",  text: "text-orange-700",  short: "🟠过热" },
  "温":   { bg: "bg-amber-100",   text: "text-amber-700",   short: "🟡温" },
  "中性": { bg: "bg-emerald-100", text: "text-emerald-700", short: "🟢中性" },
  "凉":   { bg: "bg-sky-100",     text: "text-sky-700",     short: "🔵凉" },
  "极冷": { bg: "bg-indigo-100",  text: "text-indigo-700",  short: "🟦极冷" },
};

const SIGNAL_STATE_STYLE: Record<SignalState, string> = {
  "支持顶部": "bg-red-100 text-red-700",
  "部分支持": "bg-amber-100 text-amber-700",
  "不支持":   "bg-emerald-100 text-emerald-700",
  "数据缺失": "bg-slate-100 text-slate-400",
};

/* ==== 市场温度 + 顶部信号 mini banner（融合在板块分析上方）==== */
function MarketTempBanner({ data }: { data: EnrichedResp }) {
  const top = data.topSignals;
  const scoreColor = top.score >= 6 ? "text-red-600" : top.score >= 4 ? "text-orange-600" : top.score >= 2 ? "text-amber-600" : "text-emerald-600";
  const tempEntries = (Object.keys(TEMP_STYLE) as Temperature[]).map((t) => ({
    t, n: data.heat.summary.byTemperature[t] ?? 0,
  }));
  const [showSignals, setShowSignals] = useState(false);

  return (
    <div className="space-y-3 mb-4">
      {/* 顶部信号摘要：分数 + verdict + 折叠详情 */}
      <div className="bg-gradient-to-br from-slate-50 to-slate-100 rounded-xl p-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-baseline gap-2">
            <Gauge size={14} className="text-slate-500" />
            <span className="text-xs text-slate-500">市场顶部信号</span>
            <span className={`text-xl font-bold ${scoreColor}`}>{top.score}<span className="text-xs text-slate-400">/8</span></span>
          </div>
          <button onClick={() => setShowSignals((x) => !x)} className="text-[11px] text-sky-600 hover:underline">
            {showSignals ? "收起 8 维详情" : "查看 8 维详情"}
          </button>
        </div>
        <p className="text-xs font-semibold text-slate-700 mt-1">{top.verdict}</p>
        {showSignals && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="text-slate-400">
                <tr><th className="text-left py-1 pr-2">维度</th><th className="text-left py-1 pr-2">阈值</th><th className="text-left py-1 pr-2">当前</th><th className="text-left py-1">判定</th></tr>
              </thead>
              <tbody>
                {top.rows.map((r) => (
                  <tr key={r.id} className="border-t border-slate-200/50">
                    <td className="py-1 pr-2 text-slate-700">{r.name}</td>
                    <td className="py-1 pr-2 text-slate-500">{r.threshold}</td>
                    <td className="py-1 pr-2 font-semibold tabular-nums">{r.current}</td>
                    <td className="py-1"><span className={`px-1.5 py-0.5 rounded-full text-[10px] ${SIGNAL_STATE_STYLE[r.state]}`}>{r.state}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {top.warnings.length > 0 && (
              <p className="text-[10px] text-amber-700 mt-2">⚠ {top.warnings[0]}</p>
            )}
          </div>
        )}
      </div>

      {/* 申万行业温度分布条 */}
      <div className="bg-white rounded-xl border border-slate-100 p-3">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs text-slate-500">申万行业温度分布（共 {data.heat.summary.total} 个）</span>
          <span className="text-[10px] text-slate-400">数据：{data.heat.source}{data.heat.asOf ? ` · ${data.heat.asOf}` : ""}</span>
        </div>
        <div className="grid grid-cols-6 gap-1.5">
          {tempEntries.map(({ t, n }) => {
            const s = TEMP_STYLE[t];
            return (
              <div key={t} className={`${s.bg} rounded-lg px-1 py-1.5 text-center`}>
                <div className={`text-[10px] font-medium ${s.text}`}>{s.short}</div>
                <div className={`text-sm font-bold ${s.text}`}>{n}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [, setPositions] = useState<FundPosition[]>([]);
  const [market, setMarket] = useState<MarketSnapshot | null>(null);
  const [enriched, setEnriched] = useState<EnrichedResp | null>(null);
  const [enrichedLoading, setEnrichedLoading] = useState(false);
  const [brief, setBrief] = useState<DailyBrief | null>(null);
  const [generatingBrief, setGeneratingBrief] = useState(false);
  const [activeTab, setActiveTab] = useState<"market" | "sector">("market");
  const [sectorFilter, setSectorFilter] = useState<SectorFilter>("all");

  const load = useCallback(async () => {
    // 客户端加 cache: no-store 防浏览器缓存
    const opts: RequestInit = { cache: "no-store" };
    const [p, pos, m, b] = await Promise.all([
      fetch("/api/profile", opts).then((r) => r.json()),
      fetch("/api/positions", opts).then((r) => r.json()),
      fetch("/api/market", opts).then((r) => r.json()),
      fetch("/api/brief", opts).then((r) => r.json()),
    ]);
    setProfile(p);
    setPositions(pos);
    setMarket(m);
    setBrief(b);
  }, []);

  useEffect(() => {
    load();
    fetch("/api/kol/fetch?source=all", { cache: "no-store" }).catch(() => undefined);

    // 切换 tab 回到本页 / 窗口重新获焦 / 收到 settings 修改事件 → 重新拉数据
    const onVis = () => { if (!document.hidden) load(); };
    const onFocus = () => load();
    const onProfileUpdate = () => load();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onFocus);
    window.addEventListener("growbot:profile-updated", onProfileUpdate);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("growbot:profile-updated", onProfileUpdate);
    };
  }, [load]);

  // 懒加载：第一次切到"板块分析" tab 才请求 enriched 数据
  useEffect(() => {
    if (activeTab === "sector" && !enriched && !enrichedLoading) {
      setEnrichedLoading(true);
      fetch("/api/sectors/enriched", { cache: "no-store" })
        .then((r) => r.json())
        .then((j: EnrichedResp) => setEnriched(j))
        .catch(() => undefined)
        .finally(() => setEnrichedLoading(false));
    }
  }, [activeTab, enriched, enrichedLoading]);

  async function generateBrief() {
    setGeneratingBrief(true);
    try {
      const r = await fetch("/api/brief", { method: "POST" });
      const b = await r.json();
      if (b?.sections) setBrief(b);
    } finally {
      setGeneratingBrief(false);
    }
  }

  return (
    <div className="p-4 md:p-6 max-w-4xl mx-auto space-y-4">
      <div className="flex items-center justify-between pt-2">
        <div>
          <h1 className="text-xl font-bold text-slate-800">早上好{profile?.name ? `，${profile.name}` : ""} 🌱</h1>
          <p className="text-sm text-slate-400">
            {new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" })} · GrowBot 养基场
          </p>
        </div>
        <button onClick={load} className="p-2 rounded-xl hover:bg-slate-100 transition-colors" title="刷新">
          <RefreshCw size={18} className="text-slate-400" />
        </button>
      </div>

      {/* AI 每日简报 */}
      <div className="card border-sky-100">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center">
              <Sparkles size={16} className="text-white" />
            </div>
            <div>
              <h3 className="font-semibold text-slate-800">AI 每日简报</h3>
              <p className="text-[11px] text-slate-400">先结论，后依据</p>
            </div>
          </div>
          <button onClick={generateBrief} disabled={generatingBrief} className="flex items-center gap-1.5 text-xs btn-primary disabled:opacity-60">
            <RefreshCw size={12} className={generatingBrief ? "animate-spin" : ""} />
            {generatingBrief ? "生成中..." : brief?.sections ? "重新生成" : "生成简报"}
          </button>
        </div>

        {brief?.sections ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <span>{new Date(brief.generatedAt).toLocaleString("zh-CN")}</span>
              {brief.dataSource?.market && (
                <span className={`source-badge ${brief.dataSource.market === "eastmoney" ? "source-real" : "source-mock"}`}>
                  {brief.dataSource.market === "eastmoney" ? "实盘" : "模拟"}
                </span>
              )}
            </div>
            <BriefSectionCard icon={Newspaper} sec={brief.sections.market} />
            <BriefSectionCard icon={BarChart3} sec={brief.sections.sector} />
            <BriefSectionCard icon={Activity} sec={brief.sections.portfolio} />
            <p className="text-xs text-slate-300 text-center pt-1">仅供参考，不构成投资建议</p>
          </div>
        ) : (
          <div className="text-center py-10">
            <Sparkles size={32} className="text-slate-200 mx-auto mb-3" />
            <p className="text-sm text-slate-500 mb-2">点击「生成简报」获取今日 AI 投顾分析</p>
            <p className="text-xs text-slate-400">将综合你的持仓、大盘行情、板块轮动和大V观点</p>
          </div>
        )}
      </div>

      {/* 大盘指数 / 板块分析（融合：表现 + 估值分位 + 决策建议） */}
      {market && (
        <div className="card">
          <div className="flex items-center justify-between mb-4 border-b border-slate-100 pb-3 flex-wrap gap-2">
            <div className="flex items-center gap-3 flex-wrap">
              <Globe2 size={18} className="text-sky-600" />
              <div className="flex gap-4 flex-wrap">
                {(["market", "sector"] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => setActiveTab(t)}
                    className={`text-sm font-medium pb-1 border-b-2 transition-colors ${activeTab === t ? "border-sky-600 text-sky-700" : "border-transparent text-slate-400"}`}
                  >
                    {t === "market" ? "大盘指数" : "板块分析"}
                  </button>
                ))}
              </div>
            </div>
            {activeTab === "market" && (
              <span className={`source-badge ${market.source === "eastmoney" ? "source-real" : "source-mock"}`}>
                {market.source === "eastmoney" ? "东财实时" : "模拟数据"}
              </span>
            )}
          </div>

          {activeTab === "market" && <GroupedIndices indices={market.indices} />}

          {activeTab === "sector" && (
            <>
              {enrichedLoading && !enriched && (
                <p className="text-sm text-slate-400 text-center py-8">加载板块分析中…</p>
              )}
              {enriched && (
                <>
                  <MarketTempBanner data={enriched} />

                  {/* 顶层警告（数据源失败时显示）*/}
                  {((enriched.warnings && enriched.warnings.length > 0) || enriched.sectors.length === 0) && (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-3 text-xs text-amber-800 space-y-1">
                      <p className="font-semibold">⚠ 部分数据源无法访问，板块分析降级展示</p>
                      {(enriched.warnings ?? []).slice(0, 4).map((w, i) => <p key={i}>• {w}</p>)}
                      {enriched.heat.warnings.slice(0, 2).map((w, i) => <p key={`h${i}`}>• {w}</p>)}
                      {enriched.sectors.length === 0 && (
                        <p className="pt-1 text-amber-900">建议：检查网络（部分东财/乐咕乐股接口在境外或限频环境下可能无法访问）</p>
                      )}
                    </div>
                  )}

                  {/* 筛选 chips */}
                  <div className="flex items-center gap-2 mb-3 flex-wrap">
                    {(["all", "alert", "ambush"] as const).map((f) => {
                      const label = f === "all" ? "全部板块" : f === "alert" ? "🔴 警惕区(A/B/C)" : "🟢 埋伏区(D/E/F)";
                      const count = f === "all"
                        ? enriched.sectors.length
                        : f === "alert"
                        ? enriched.sectors.filter((s) => ["A_强者突破", "B_普通过热", "C_危险泡沫"].includes(s.zone)).length
                        : enriched.sectors.filter((s) => ["D_强者错杀", "E_价值陷阱", "F_待催化"].includes(s.zone)).length;
                      return (
                        <button
                          key={f}
                          onClick={() => setSectorFilter(f)}
                          className={`text-xs px-3 py-1 rounded-full transition-colors ${sectorFilter === f ? "bg-sky-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}
                        >
                          {label} <span className="opacity-70">{count}</span>
                        </button>
                      );
                    })}
                  </div>

                  <SectorCards sectors={enriched.sectors} filter={sectorFilter} />
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
