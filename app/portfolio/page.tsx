"use client";
import { useEffect, useState, useCallback, type ReactNode } from "react";
import { Plus, Trash2, TrendingUp, Camera, Loader2, X, Upload, RefreshCw, Compass, BarChart3 } from "lucide-react";
import type { FundPosition, DailyBrief } from "@/lib/store";
import type { FundHistory } from "@/lib/providers/fundProvider";
import type { PortfolioDiagnosis } from "@/lib/agent/diagnosis";
import type { PortfolioLookthrough } from "@/lib/agent/lookthrough";
import Nav, { SideNav } from "@/components/Nav";
import Sparkline from "@/components/Sparkline";
import { inferDirection } from "@/lib/textColor";
// 从 dashboard 复用持仓诊断的 4 个核心组件（命名导出）
import {
  HeadlineBlock,
  AssetCompositionCard,
  IndustryDistributionCard,
  TopCompaniesCard,
} from "@/app/dashboard/page";
import type { EnrichedSector } from "@/lib/analysis/sectorAdvice";
import { readCache, writeCache } from "@/lib/clientCache";

const DEMO_FUNDS = [
  { code: "110022", name: "易方达消费行业" },
  { code: "161725", name: "招商中证白酒" },
  { code: "001938", name: "中欧时代先锋" },
  { code: "000961", name: "天弘沪深300" },
];

function Pct({ v, className = "" }: { v: number; className?: string }) {
  const cls = v > 0 ? "up" : v < 0 ? "down" : "flat";
  return <span className={`${cls} ${className}`}>{v > 0 ? "+" : ""}{v.toFixed(2)}%</span>;
}

// 注：旧的"持仓集中度 / 行业分布 / 主要公司覆盖"三张体检卡已迁移到 Dashboard 的
// "持仓诊断" tab；本页只保留"我的持仓总览 + 个基诊断"。

/** ===== 操作建议 verdict 颜色映射 ===== */
const VERDICT_BADGE: Record<string, { bg: string; text: string; emoji: string }> = {
  "加仓": { bg: "bg-red-100",     text: "text-red-700",     emoji: "📈" },
  "维持": { bg: "bg-sky-100",     text: "text-sky-700",     emoji: "✅" },
  "减仓": { bg: "bg-emerald-100", text: "text-emerald-700", emoji: "📉" },
  "观察": { bg: "bg-slate-100",   text: "text-slate-600",   emoji: "👀" },
};

type Insight = {
  performance: string;
  sector_heat: string;
  advice: string;
  verdict?: "加仓" | "维持" | "减仓" | "观察";
  source: "llm" | "rule";
  llm_provider?: string;
  llm_error?: string;
};

/** ===== 单基金诊断卡片：合并表现+板块（涨绿/跌绿底色），加仓/维持/减仓 verdict ===== */
function FundCard({ p, onRemove, active }: { p: FundPosition; onRemove: (id: string) => void; active: boolean }) {
  const value = p.shares * p.currentNav;
  const ret = ((p.currentNav - p.costPrice) / p.costPrice) * 100;
  const dayChg = ((p.currentNav - p.previousNav) / p.previousNav) * 100;
  const profit = (p.currentNav - p.costPrice) * p.shares;

  const [history, setHistory] = useState<FundHistory | null>(null);
  const [range, setRange] = useState<"1m" | "1y">("1m");
  const [insight, setInsight] = useState<Insight | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const r = await fetch(`/api/funds/history?code=${p.code}&range=${range}`, { cache: "no-store" });
      const h = await r.json();
      setHistory(h);
    } catch { /* swallow */ }
  }, [p.code, range]);

  const loadInsight = useCallback(async () => {
    setInsightLoading(true);
    setInsight(null);
    try {
      const r = await fetch(`/api/funds/insight?code=${p.code}&range=${range}`, { cache: "no-store" });
      const j = await r.json();
      setInsight(j);
    } catch { /* swallow */ }
    finally { setInsightLoading(false); }
  }, [p.code, range]);

  const [loadedRange, setLoadedRange] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    if (loadedRange === range) return;
    setLoadedRange(range);
    loadHistory();
    loadInsight();
  }, [active, range, loadedRange, loadHistory, loadInsight]);

  // 表现块背景色：区间累计上涨 → 淡红；下跌 → 淡绿
  const rangeRet = history?.rangeReturnPct ?? ret;
  const perfBg = rangeRet >= 0 ? "bg-red-50 border-red-100" : "bg-emerald-50 border-emerald-100";

  const verdict = insight?.verdict ?? "观察";
  const vBadge = VERDICT_BADGE[verdict];

  return (
    <div className="card">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <h3 className="font-bold text-slate-900 text-base tracking-tight">{p.name}</h3>
            <span className="tag bg-sky-50 text-sky-600">{p.category}</span>
          </div>
          <p className="text-xs text-slate-400">{p.code} · {p.sector}</p>
        </div>
        <button onClick={() => onRemove(p.id)} className="p-1.5 rounded-lg hover:bg-red-50 text-slate-300 hover:text-red-400 transition-colors shrink-0">
          <Trash2 size={15} />
        </button>
      </div>

      <div className="grid grid-cols-3 gap-3 mt-3 pt-3 border-t border-slate-50">
        <div>
          <p className="text-[11px] text-slate-400">持有份额</p>
          <p className="text-base font-bold text-slate-900 font-mono">{p.shares.toFixed(2)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-400">当前净值</p>
          <p className="text-base font-bold text-slate-900 font-mono">{p.currentNav.toFixed(4)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-400">今日涨跌</p>
          <Pct v={dayChg} className="text-base font-mono" />
        </div>
        <div>
          <p className="text-[11px] text-slate-400">市值</p>
          <p className="text-base font-bold text-slate-900 font-mono">¥{value.toFixed(0)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-400">持仓收益</p>
          <p className={`text-base font-bold font-mono ${profit >= 0 ? "up" : "down"}`}>
            {profit >= 0 ? "+" : ""}¥{profit.toFixed(0)}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-slate-400">收益率</p>
          <Pct v={ret} className="text-base font-mono" />
        </div>
      </div>

      <div className="mt-4 pt-3 border-t border-slate-50">
        <div className="flex items-center justify-between mb-2">
          <div className="flex gap-1">
            {(["1m", "1y"] as const).map((r) => (
              <button
                key={r}
                onClick={() => setRange(r)}
                className={`text-[11px] px-2.5 py-1 rounded-md transition-colors ${range === r ? "bg-sky-100 text-sky-700 font-semibold" : "text-slate-400 hover:bg-slate-50"}`}
              >
                {r === "1m" ? "近1月" : "近1年"}
              </button>
            ))}
          </div>
          <div className="flex gap-3 text-[11px] text-slate-400">
            {history?.maxGain && (
              <span>区间最高 <span className="up">+{history.maxGain.pct.toFixed(1)}%</span></span>
            )}
            {history?.maxDrawdown && (
              <span>最大回撤 <span className="down">{history.maxDrawdown.pct.toFixed(1)}%</span></span>
            )}
          </div>
        </div>
        {/* 专业模式 sparkline：蓝色底线 + 红色连续上涨段 + 绿色回撤背景，铺满整行
             关键：显式 width: '100%' + minWidth: 0 + key={range} 强制 ResponsiveContainer 重新测算
             避免切换 1月/1年 时 recharts 沿用旧的宽度只渲染左半 */}
        <div className="w-full" style={{ width: "100%", minWidth: 0, height: 112 }}>
          {history && history.points.length > 1 ? (
            <Sparkline key={range} data={history.points} width="100%" height={112} highlightStretches strokeWidth={2.6} />
          ) : (
            <div className="h-full flex items-center justify-center text-[11px] text-slate-300">加载走势中...</div>
          )}
        </div>

        {/* AI 深度分析：个基表现 + AI 投资建议 */}
        {insight ? (
          <div className="mt-3 space-y-2.5">
            <div className={`rounded-xl border px-3.5 py-3 ${perfBg}`}>
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                {/* 上涨基金时"个基表现"标题红色；下跌时绿色；区间累计跟在后面以 chip 形式呈现 */}
                <h5 className={`text-[15px] font-bold ${rangeRet >= 0 ? "text-red-600" : "text-green-600"}`}>📊 个基表现</h5>
                <span className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-full ${rangeRet >= 0 ? "bg-red-100 text-red-700" : "bg-green-100 text-green-700"}`}>
                  区间累计 {rangeRet >= 0 ? "+" : ""}{rangeRet.toFixed(2)}%
                </span>
              </div>
              <BulletParagraph text={insight.performance} />
            </div>

            <div className="bg-white border border-slate-100 rounded-xl px-3.5 py-3">
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <h5 className="text-[15px] font-bold text-sky-700">🧭 AI 投资建议</h5>
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${vBadge.bg} ${vBadge.text}`}>
                  {vBadge.emoji} {verdict}
                </span>
              </div>
              <p className="text-[13px] text-slate-700 leading-relaxed">{highlightInline(insight.advice)}</p>
            </div>

            {insight.source === "rule" && (
              <p className="text-[10px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1 leading-relaxed" title={insight.llm_error ?? ""}>
                ⚠ AI 不可用（{insight.llm_provider ?? "claude"}），已降级为规则分析
                {insight.llm_error ? `：${insight.llm_error}` : ""}
              </p>
            )}
          </div>
        ) : insightLoading ? (
          <p className="text-[11px] text-slate-400 mt-3 flex items-center gap-1.5">
            <Loader2 size={11} className="animate-spin" /> AI 分析生成中...
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** ===== 添加持仓弹窗 ===== */
function AddPositionModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ code: "", shares: "", costPrice: "" });
  const [saving, setSaving] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrCandidates, setOcrCandidates] = useState<Array<{
    fund_code: string;
    fund_name: string;
    shares: number;
    cost_price: number;
    current_nav: number;
    market_value: number;
    return_pct: number;
    return_amount: number;
    resolved_from: "direct" | "value_pct" | "value_amount" | "value_only";
    note?: string;
  }>>([]);
  const [ocrWarning, setOcrWarning] = useState<string | null>(null);
  const [ocrInfo, setOcrInfo] = useState<string | null>(null);

  async function add() {
    if (!form.code || !form.shares || !form.costPrice) return;
    setSaving(true);
    await fetch("/api/positions", {
      method: "POST",
      body: JSON.stringify({ code: form.code, shares: form.shares, costPrice: form.costPrice }),
      headers: { "Content-Type": "application/json" },
    });
    setSaving(false);
    setForm({ code: "", shares: "", costPrice: "" });
    onSaved();
  }

  async function batchAdd() {
    setSaving(true);
    let imported = 0;
    for (const c of ocrCandidates) {
      if (!c.fund_code || !c.shares || !c.cost_price) continue;
      const r = await fetch("/api/positions", {
        method: "POST",
        body: JSON.stringify({ code: c.fund_code, shares: c.shares, costPrice: c.cost_price, name: c.fund_name }),
        headers: { "Content-Type": "application/json" },
      });
      if (r.ok) imported++;
    }
    setSaving(false);
    setOcrCandidates([]);
    setOcrInfo(`✓ 已成功导入 ${imported} 只基金到持仓`);
    setTimeout(() => onSaved(), 600);
  }

  const resolvedFromLabel: Record<string, string> = {
    direct: "直接识别",
    value_pct: "收益率反推",
    value_amount: "收益金额反推",
    value_only: "成本待校对",
  };

  async function onUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setOcrLoading(true);
    setOcrCandidates([]);
    setOcrWarning(null);
    setOcrInfo(null);
    try {
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = reader.result as string;
        const r = await fetch("/api/ocr", {
          method: "POST",
          body: JSON.stringify({ imageBase64: dataUrl }),
          headers: { "Content-Type": "application/json" },
        });
        const j = await r.json();
        setOcrLoading(false);
        if (!j.ok) {
          setOcrWarning(j.error || "识别失败，请尝试更清晰的截图");
          return;
        }
        const safe = (Array.isArray(j.items) ? j.items : []).filter(
          (c: unknown) => c && typeof c === "object" && (c as { fund_code?: string }).fund_code,
        );
        setOcrCandidates(safe);
        if (j.warning) setOcrWarning(j.warning);
        if (safe.length === 0 && !j.warning) setOcrWarning("未识别到可用基金。请尝试更清晰的截图，或手动添加。");
      };
      reader.readAsDataURL(file);
    } catch (err) {
      setOcrLoading(false);
      setOcrWarning("上传出错：" + (err as Error).message);
    }
  }

  const totalMarketValue = ocrCandidates.reduce((s, c) => s + (c.market_value ?? 0), 0);
  const totalReturnAmount = ocrCandidates.reduce((s, c) => s + (c.return_amount ?? 0), 0);

  return (
    <div className="fixed inset-0 bg-black/40 flex items-end md:items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-slate-800 text-lg">添加持仓</h3>
          <button onClick={onClose} className="p-1.5 hover:bg-slate-100 rounded-lg"><X size={16} /></button>
        </div>

        <div className="border-2 border-dashed border-sky-200 rounded-xl p-4 text-center bg-sky-50/50">
          <Camera size={22} className="text-sky-500 mx-auto mb-1.5" />
          <p className="text-xs text-slate-600 mb-1">上传持仓截图，AI 自动识别全部字段</p>
          <p className="text-[10px] text-slate-400 mb-2">支付宝 / 天天基金 / 蛋卷 / 雪球 等均可</p>
          <label className="btn-primary inline-flex items-center gap-1.5 cursor-pointer text-xs">
            <Upload size={13} />
            {ocrLoading ? "识别中..." : "选择截图"}
            <input type="file" accept="image/*" onChange={onUpload} className="hidden" disabled={ocrLoading} />
          </label>
          {ocrLoading && <Loader2 size={14} className="inline-block ml-2 animate-spin text-sky-600" />}
        </div>

        {ocrWarning && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 text-xs text-amber-800">
            ⚠ {ocrWarning}
          </div>
        )}
        {ocrInfo && (
          <div className="bg-sky-50 border border-sky-200 rounded-xl px-3 py-2 text-xs text-sky-800">
            {ocrInfo}
          </div>
        )}

        {ocrCandidates.length > 0 && (
          <div className="space-y-3">
            {/* 顶部摘要 + 一键导入按钮 */}
            <div className="rounded-2xl bg-gradient-to-br from-sky-50 via-white to-blue-50 border border-sky-100 p-4">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <p className="text-[11px] text-slate-500">识别成功</p>
                  <p className="text-sm font-semibold text-slate-800">共 {ocrCandidates.length} 只基金</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] text-slate-500">合计市值</p>
                  <p className="text-sm font-bold text-slate-800 font-mono">¥{totalMarketValue.toFixed(0)}</p>
                </div>
              </div>
              <div className="flex items-center gap-2 text-[11px] mb-3">
                <span className="text-slate-500">合计盈亏</span>
                <span className={`font-bold font-mono ${totalReturnAmount >= 0 ? "up" : "down"}`}>
                  {totalReturnAmount >= 0 ? "+" : ""}¥{totalReturnAmount.toFixed(0)}
                </span>
              </div>
              <button onClick={batchAdd} disabled={saving} className="btn-primary w-full disabled:opacity-60 text-sm">
                {saving ? "导入中..." : `一键导入 ${ocrCandidates.length} 只基金`}
              </button>
              <p className="text-[10px] text-slate-400 text-center mt-2">下方为详细信息，可滑动查看；如有偏差，导入后可在持仓页编辑</p>
            </div>

            {/* 详细候选项卡片 */}
            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {ocrCandidates.filter(Boolean).map((c, i) => (
                <div key={i} className="bg-white border border-slate-100 rounded-xl p-3">
                  {/* 第一行：名称 + 代码 + 来源 */}
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-slate-800 truncate">{c.fund_name}</p>
                      <p className="text-[10px] text-slate-400 font-mono">{c.fund_code}</p>
                    </div>
                    <span className="text-[10px] bg-sky-50 text-sky-700 px-1.5 py-0.5 rounded shrink-0">
                      {resolvedFromLabel[c.resolved_from] ?? c.resolved_from}
                    </span>
                  </div>

                  {/* 第二行：6 个核心字段 */}
                  <div className="grid grid-cols-3 gap-2 text-xs bg-slate-50 rounded-lg p-2">
                    <div>
                      <p className="text-[10px] text-slate-400">最新净值</p>
                      <p className="font-semibold text-slate-700 font-mono">{c.current_nav.toFixed(4)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">成本价</p>
                      <p className="font-semibold text-slate-700 font-mono">{c.cost_price.toFixed(4)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">持有份额</p>
                      <p className="font-semibold text-slate-700 font-mono">{c.shares.toFixed(2)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">当前市值</p>
                      <p className="font-semibold text-slate-700 font-mono">¥{c.market_value.toFixed(0)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">持仓收益</p>
                      <p className={`font-semibold font-mono ${c.return_amount >= 0 ? "up" : "down"}`}>
                        {c.return_amount >= 0 ? "+" : ""}¥{c.return_amount.toFixed(0)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">收益率</p>
                      <p className={`font-semibold font-mono ${c.return_pct >= 0 ? "up" : "down"}`}>
                        {c.return_pct >= 0 ? "+" : ""}{c.return_pct.toFixed(2)}%
                      </p>
                    </div>
                  </div>

                  {c.note && (
                    <p className="text-[10px] text-slate-400 mt-1.5 truncate">{c.note}</p>
                  )}
                </div>
              ))}
            </div>

            <button
              onClick={() => { setOcrCandidates([]); setOcrWarning(null); }}
              className="text-[11px] text-slate-400 hover:text-slate-600 w-full text-center"
            >
              清空重新识别
            </button>
          </div>
        )}

        <div className="text-xs text-slate-400 text-center">— 或手动添加 —</div>

        <div>
          <p className="text-xs text-slate-400 mb-1.5">快速选择</p>
          <div className="flex flex-wrap gap-1.5">
            {DEMO_FUNDS.map((f) => (
              <button
                key={f.code}
                onClick={() => setForm((x) => ({ ...x, code: f.code }))}
                className="text-xs px-2 py-1 rounded-lg bg-sky-50 text-sky-600 hover:bg-sky-100"
              >
                {f.name}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="text-xs text-slate-500 mb-1 block">基金代码 *</label>
            <input className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500" placeholder="如 110022" value={form.code} onChange={(e) => setForm((x) => ({ ...x, code: e.target.value }))} />
          </div>
          <div>
            <label className="text-xs text-slate-500 mb-1 block">持有份额 *</label>
            <input type="number" className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500" placeholder="如 5000" value={form.shares} onChange={(e) => setForm((x) => ({ ...x, shares: e.target.value }))} />
          </div>
          <div>
            <label className="text-xs text-slate-500 mb-1 block">持仓成本价 *</label>
            <input type="number" step="0.0001" className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500" placeholder="如 2.3000" value={form.costPrice} onChange={(e) => setForm((x) => ({ ...x, costPrice: e.target.value }))} />
          </div>
        </div>

        <div className="flex gap-3">
          <button onClick={onClose} className="flex-1 btn-secondary">取消</button>
          <button onClick={add} disabled={saving || !form.code || !form.shares || !form.costPrice} className="flex-1 btn-primary disabled:opacity-60">
            {saving ? "保存中..." : "添加"}
          </button>
        </div>
      </div>
    </div>
  );
}

type PortfolioTab = "composition" | "advice" | "funds";

interface EnrichedSnapshot {
  sectors: EnrichedSector[];
  swL1Sectors?: EnrichedSector[];
}

export default function Portfolio() {
  // useState lazy init 从模块级缓存（+localStorage 兜底）同步读历史数据，
  // 路由切换回 portfolio 时第一次渲染就有内容，根本不出现空白闪烁。
  // 与 dashboard 共用同一份 cache key（"positions"/"brief"/"lookthrough"），切换页面也共享。
  const cachedPositions = readCache<FundPosition[]>("positions");
  const [positions, setPositions] = useState<FundPosition[]>(() => cachedPositions ?? []);
  // 区分"还没加载完，positions 暂时是空数组" 和 "确认用户无持仓" —— 避免首次进入闪一下"添加第一支基金"
  const [hasLoadedPositions, setHasLoadedPositions] = useState<boolean>(() => cachedPositions !== null);
  const [diagnosis, setDiagnosis] = useState<PortfolioDiagnosis | null>(() => readCache<PortfolioDiagnosis>("diagnosis"));
  const [brief, setBrief] = useState<DailyBrief | null>(() => readCache<DailyBrief>("brief"));
  const [enriched, setEnriched] = useState<EnrichedSnapshot | null>(() => readCache<EnrichedSnapshot>("enriched"));
  const [lookthrough, setLookthrough] = useState<PortfolioLookthrough | null>(() => readCache<PortfolioLookthrough>("lookthrough"));
  const [lookthroughLoading, setLookthroughLoading] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [hideValue, setHideValue] = useState(false);
  // 默认 tab 为"资产组合"（迁移自 dashboard 持仓诊断），最常用入口
  const [activeTab, setActiveTab] = useState<PortfolioTab>("composition");

  // 各 fetch 独立触发独立 setState —— 慢的 API 不会拖累快的，每次成功后写回 localStorage。
  const load = useCallback(() => {
    fetch("/api/positions").then((r) => r.json()).then((j) => {
      setHasLoadedPositions(true);
      // API 异常返回非数组时不要拿 [] 覆盖缓存 —— 否则会闪一下"添加第一只基金"
      if (!Array.isArray(j)) return;
      setPositions(j);
      writeCache("positions", j);
    }).catch(() => setHasLoadedPositions(true));

    fetch("/api/diagnosis").then((r) => r.json()).then((j: PortfolioDiagnosis | null) => {
      if (j) {
        setDiagnosis(j);
        writeCache("diagnosis", j);
      }
    }).catch(() => undefined);

    // 简报：GET 读 KV 缓存；首次用户无简报时兜底 POST。dashboard 顶部"刷新"才强制 POST。
    fetch("/api/brief").then((r) => r.json()).then(async (b: DailyBrief | null) => {
      if (b?.sections && b.date) {
        setBrief(b);
        writeCache("brief", b);
        return;
      }
      const fresh: DailyBrief | null = await fetch("/api/brief", { method: "POST" })
        .then((r) => r.json()).catch(() => null);
      if (fresh?.sections) {
        setBrief(fresh);
        writeCache("brief", fresh);
      }
    }).catch(() => undefined);

    fetch("/api/sectors/enriched").then((r) => r.json()).then((j: EnrichedSnapshot | null) => {
      if (j) {
        setEnriched(j);
        writeCache("enriched", j);
      }
    }).catch(() => undefined);
  }, []);

  // 穿透分析：单独触发（接口耗时较长，不阻塞首屏）。有缓存就不显示 loading。
  const loadLookthrough = useCallback(async () => {
    if (!readCache<PortfolioLookthrough>("lookthrough")) setLookthroughLoading(true);
    try {
      const r = await fetch("/api/lookthrough");
      const j: PortfolioLookthrough = await r.json();
      setLookthrough(j);
      writeCache("lookthrough", j);
    } catch { /* swallow */ }
    finally { setLookthroughLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  // 进入"资产组合" tab 且有持仓时拉穿透（懒加载，避免首屏等待）
  const posSignature = positions.map((p) => `${p.code}:${p.shares}`).sort().join("|");
  useEffect(() => {
    if (activeTab === "composition" && positions.length > 0 && !lookthrough && !lookthroughLoading) {
      loadLookthrough();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, posSignature]);

  async function removePosition(id: string) {
    await fetch("/api/positions", { method: "DELETE", body: JSON.stringify({ id }), headers: { "Content-Type": "application/json" } });
    setPositions((p) => p.filter((x) => x.id !== id));
    load();
  }

  async function refreshNav() {
    setRefreshing(true);
    try {
      await fetch("/api/positions", { method: "PATCH" });
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  const totalCost = positions.reduce((s, p) => s + p.shares * p.costPrice, 0);
  const totalValue = positions.reduce((s, p) => s + p.shares * p.currentNav, 0);
  const totalReturn = totalCost > 0 ? ((totalValue - totalCost) / totalCost) * 100 : 0;
  const todayChange = positions.reduce((s, p) => s + p.shares * (p.currentNav - p.previousNav), 0);

  const maskValue = (s: string) => hideValue ? "****" : s;

  return (
    <div className="flex min-h-screen bg-slate-50">
      <SideNav />
      <main className="flex-1 pb-20 md:pb-0">
        {/* ===== 蓝色 hero 头部（支付宝基金风格）===== */}
        {positions.length > 0 ? (
          <div className="relative bg-gradient-to-br from-sky-500 via-blue-500 to-blue-600 text-white pb-12">
            <div className="max-w-3xl mx-auto px-4 md:px-6 pt-4 pb-2 flex items-center justify-end">
              <div className="flex items-center gap-2.5">
                <button
                  onClick={refreshNav}
                  disabled={refreshing}
                  className="text-sm px-3.5 py-1.5 rounded-full bg-white/15 hover:bg-white/25 disabled:opacity-60 flex items-center gap-1.5 transition-colors"
                >
                  <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
                  刷新
                </button>
                <button
                  onClick={() => setShowAdd(true)}
                  className="text-sm px-3.5 py-1.5 rounded-full bg-white text-sky-700 hover:bg-sky-50 flex items-center gap-1.5 font-semibold transition-colors"
                >
                  <Plus size={14} /> 添加
                </button>
              </div>
            </div>

            <div className="max-w-3xl mx-auto px-4 md:px-6 pt-6 text-center">
              <div className="inline-flex items-center gap-1.5 text-xs text-white/70 mb-1">
                <span>总市值（元）</span>
                <button onClick={() => setHideValue((v) => !v)} className="text-white/60 hover:text-white" title="切换隐藏">
                  {hideValue ? "👁" : "🙈"}
                </button>
              </div>
              <p className="text-[40px] leading-none font-bold tracking-tight tabular-nums">
                {maskValue(totalValue.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}
              </p>
              <div className="grid grid-cols-3 gap-4 mt-7 text-white/90">
                <div>
                  <p className="text-[11px] text-white/60 mb-1">今日盈亏(元)</p>
                  <p className={`text-base font-bold tabular-nums ${todayChange >= 0 ? "text-rose-100" : "text-emerald-100"}`}>
                    {maskValue((todayChange >= 0 ? "+" : "") + todayChange.toFixed(2))}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-white/60 mb-1">累计盈亏(元)</p>
                  <p className={`text-base font-bold tabular-nums ${totalValue - totalCost >= 0 ? "text-rose-100" : "text-emerald-100"}`}>
                    {maskValue((totalValue - totalCost >= 0 ? "+" : "") + (totalValue - totalCost).toFixed(2))}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-white/60 mb-1">总收益率</p>
                  <p className={`text-base font-bold tabular-nums ${totalReturn >= 0 ? "text-rose-100" : "text-emerald-100"}`}>
                    {maskValue((totalReturn >= 0 ? "+" : "") + totalReturn.toFixed(2) + "%")}
                  </p>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="max-w-3xl mx-auto px-4 md:px-6 pt-4 flex items-center justify-between">
            <h1 className="text-xl font-bold text-slate-800">我的持仓</h1>
            <button onClick={() => setShowAdd(true)} className="btn-primary flex items-center gap-1 text-sm">
              <Plus size={14} /> 添加
            </button>
          </div>
        )}

        {/* ===== Tab 卡片：资产组合建议 / 个基诊断 ===== */}
        <div className={`max-w-3xl mx-auto px-4 md:px-6 ${positions.length > 0 ? "-mt-6 relative z-10" : "mt-4"}`}>
          {positions.length === 0 && !hasLoadedPositions ? (
            // 加载未完成、缓存也没有：显示骨架，避免误导用户以为"没有持仓"
            <div className="card text-center py-12 mt-4">
              <Loader2 size={32} className="text-slate-300 mx-auto mb-3 animate-spin" />
              <p className="text-slate-400 text-sm">加载持仓中…</p>
            </div>
          ) : positions.length === 0 ? (
            <div className="card text-center py-12 mt-4">
              <TrendingUp size={40} className="text-slate-200 mx-auto mb-3" />
              <p className="text-slate-400 mb-2">还没有持仓</p>
              <p className="text-sm text-slate-300 mb-4">添加你的基金持仓，开始智能分析</p>
              <button onClick={() => setShowAdd(true)} className="btn-primary">添加第一只基金</button>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
              {/* 顶部 tab 切换：3 个 tab——资产组合 / AI 综合诊断 / 个基诊断 */}
              <div className="grid grid-cols-3 border-b border-slate-100">
                {([
                  { key: "composition" as const, label: "资产组合", icon: <BarChart3 size={14} /> },
                  { key: "advice"       as const, label: "AI 综合诊断", icon: <Compass size={14} /> },
                  { key: "funds"        as const, label: "个基诊断", icon: <TrendingUp size={14} />, count: positions.length },
                ]).map((t) => {
                  const active = activeTab === t.key;
                  return (
                    <button
                      key={t.key}
                      onClick={() => setActiveTab(t.key)}
                      className={`flex items-center justify-center gap-1.5 px-2 py-3 text-sm font-medium transition-colors relative ${
                        active ? "bg-sky-50 text-sky-700" : "bg-white text-slate-500 hover:text-slate-700"
                      }`}
                    >
                      <span className={active ? "text-sky-600" : "text-slate-400"}>{t.icon}</span>
                      <span>{t.label}</span>
                      {t.count !== undefined && (
                        <span className={`text-[10px] font-mono ${active ? "text-sky-500" : "text-slate-400"}`}>{t.count}</span>
                      )}
                      {active && <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-12 h-0.5 bg-sky-500 rounded-full" />}
                    </button>
                  );
                })}
              </div>

              {/* ===== Tab 1: 资产组合（迁移自首页"持仓诊断"，T-1 收盘口径） ===== */}
              <div className="p-4 md:p-5 space-y-3 bg-sky-50/40" style={{ display: activeTab === "composition" ? undefined : "none" }}>
                {brief?.sections?.portfolio && (
                  <HeadlineBlock emoji="🎯" sec={{
                    ...brief.sections.portfolio,
                    bullets: brief.sections.portfolio.bullets.filter((b) => !b.text.startsWith("模拟备选")),
                  }} />
                )}
                {diagnosis ? (
                  <>
                    <AssetCompositionCard
                      diagnosis={diagnosis}
                      positions={positions}
                      enriched={enriched?.sectors ?? []}
                      perFund={lookthrough?.perFund ?? {}}
                      perFundFine={lookthrough?.perFundFine ?? {}}
                    />
                    <IndustryDistributionCard
                      data={lookthrough}
                      loading={lookthroughLoading && !lookthrough}
                      etfOverlapNote={diagnosis.sectorCoverage.etfOverlapNote}
                    />
                    <TopCompaniesCard
                      data={lookthrough}
                      loading={lookthroughLoading && !lookthrough}
                    />
                  </>
                ) : (
                  <p className="text-xs text-slate-400 text-center py-6 flex items-center justify-center gap-1.5">
                    <Loader2 size={12} className="animate-spin" /> 加载组合诊断中…
                  </p>
                )}
              </div>

              {/* ===== Tab 2: AI 综合诊断（原"资产组合建议"，决策卡） ===== */}
              <div className="p-4 md:p-5 bg-sky-50/40" style={{ display: activeTab === "advice" ? undefined : "none" }}>
                {diagnosis ? (
                  <AdvicePanel diagnosis={diagnosis} positions={positions} />
                ) : (
                  <p className="text-xs text-slate-400 text-center py-6 flex items-center justify-center gap-1.5">
                    <Loader2 size={12} className="animate-spin" /> 加载 AI 综合诊断中…
                  </p>
                )}
              </div>

              {/* ===== Tab 3: 个基诊断 ===== */}
              <div className="p-4 md:p-5 space-y-3 bg-sky-50/40" style={{ display: activeTab === "funds" ? undefined : "none" }}>
                {positions.map((p) => <FundCard key={p.id} p={p} onRemove={removePosition} active={activeTab === "funds"} />)}
              </div>
            </div>
          )}

          {showAdd && <AddPositionModal onClose={() => setShowAdd(false)} onSaved={() => { setShowAdd(false); load(); }} />}
        </div>
        <Nav />
      </main>
    </div>
  );
}

/**
 * 文本渲染规则（与 dashboard HighlightText 对齐）：
 *   - **基金名/板块名** → 蓝色胶囊
 *   - **+12.3%** / **-5%** / **¥+123** → 涨红跌绿加粗（不胶囊）
 *   - **1234.56**（指数点位 4 位+）→ 仅加粗
 *   - 裸百分比 +5% / -3.2% → 涨红跌绿加粗
 *   - 其他文字按原样
 */
function highlightInline(text: string): ReactNode {
  const parts: Array<{ s: string; chip?: boolean; up?: boolean; down?: boolean; bold?: boolean }> = [];
  const re = /(\*\*[^*]+\*\*|[+\-]?\d+(?:\.\d+)?%|\¥[+\-]?\d+(?:\.\d+)?)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push({ s: text.slice(last, m.index) });
    const tok = m[0];
    const before = text.slice(Math.max(0, m.index - 14), m.index);
    if (tok.startsWith("**")) {
      const inner = tok.slice(2, -2);
      if (/^[+\-]?\d+(?:\.\d+)?%$/.test(inner)) {
        const dir = inferDirection(before, parseFloat(inner), inner);
        parts.push({ s: inner, up: dir.isUp, down: dir.isDown, bold: true });
      } else if (/^\¥[+\-]?\d+(?:\.\d+)?$/.test(inner)) {
        const dir = inferDirection(before, parseFloat(inner.replace("¥", "")), inner);
        parts.push({ s: inner, up: dir.isUp, down: dir.isDown, bold: true });
      } else if (/^\d{4,}(?:\.\d+)?$/.test(inner)) {
        parts.push({ s: inner, bold: true });
      } else {
        parts.push({ s: inner, chip: true });
      }
    } else if (tok.endsWith("%")) {
      const dir = inferDirection(before, parseFloat(tok), tok);
      parts.push({ s: tok, up: dir.isUp, down: dir.isDown, bold: true });
    } else if (tok.includes("¥")) {
      const dir = inferDirection(before, parseFloat(tok.replace("¥", "")), tok);
      parts.push({ s: tok, up: dir.isUp, down: dir.isDown, bold: true });
    } else {
      parts.push({ s: tok });
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push({ s: text.slice(last) });
  return parts.map((p, i) => {
    if (p.up) return <span key={i} className="up font-mono">{p.s}</span>;
    if (p.down) return <span key={i} className="down font-mono">{p.s}</span>;
    if (p.chip) return (
      <span key={i} className="inline-block px-1.5 py-0.5 mx-0.5 rounded bg-sky-50 text-sky-700 font-semibold text-[0.92em] border border-sky-100">{p.s}</span>
    );
    if (p.bold) return <span key={i} className="font-mono font-semibold text-slate-800">{p.s}</span>;
    return <span key={i}>{p.s}</span>;
  });
}

interface DecisionCard {
  suggestions: string[];
  backtest: string[];
  risks: string[];
  source: "llm" | "rule";
  llm_provider?: string;
  llm_error?: string;
}

/**
 * 自动把含有 \n 或以 "·" 开头的多行文本渲染成 bullet 列表；
 * 单行/连贯段落则原样作为 paragraph。
 */
function BulletParagraph({ text }: { text: string }) {
  // 标准化：先把全角 · / • / - 都视作 bullet
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  const lines = cleaned.split(/\n+/).map((l) => l.trim()).filter(Boolean);

  // 启发：如果只有 1 行 或 行都没有 bullet 前缀且 ≤ 70 字，就当连贯段落
  const looksLikeBullets = lines.length >= 2 && lines.some((l) => /^[·•\-*]\s?/.test(l));
  if (!looksLikeBullets) {
    return <p className="text-[13px] text-slate-700 leading-relaxed">{highlightInline(text)}</p>;
  }
  return (
    <ul className="space-y-1.5">
      {lines.map((l, i) => {
        const t = l.replace(/^[·•\-*]\s?/, "");
        return (
          <li key={i} className="text-[13px] text-slate-700 leading-relaxed flex gap-2">
            <span className="text-sky-400 shrink-0">·</span>
            <span className="flex-1">{highlightInline(t)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 决策卡正文渲染：
 *   - "建议N：xxx" / "建议N: xxx" 开头的，把"建议N："加粗深色
 *   - **xxx** 仍渲染成浅蓝胶囊
 *   - 数字百分比不再红绿色（避免决策卡里太花哨），统一深色加粗
 */
function decisionInline(text: string, colorize: boolean = true): ReactNode {
  // 切出"建议N："前缀
  const labelMatch = text.match(/^(建议\s*\d+\s*[：:])(.*)$/);
  const prefix = labelMatch ? <span className="font-bold text-slate-900">{labelMatch[1]}</span> : null;
  const body = labelMatch ? labelMatch[2] : text;

  const parts: Array<{ s: string; chip?: boolean; up?: boolean; down?: boolean; bold?: boolean }> = [];
  const re = /(\*\*[^*]+\*\*|[+\-]?\d+(?:\.\d+)?%|\¥[+\-]?\d+(?:\.\d+)?)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    if (m.index > last) parts.push({ s: body.slice(last, m.index) });
    const tok = m[0];
    if (tok.startsWith("**")) {
      const inner = tok.slice(2, -2);
      if (/^[+\-]?\d+(?:\.\d+)?%$/.test(inner)) {
        const num = parseFloat(inner);
        parts.push({ s: inner, up: colorize && num > 0, down: colorize && num < 0, bold: true });
      } else if (/^\¥[+\-]?\d+(?:\.\d+)?$/.test(inner)) {
        const num = parseFloat(inner.replace("¥", ""));
        parts.push({ s: inner, up: colorize && num > 0, down: colorize && num < 0, bold: true });
      } else if (/^\d{4,}(?:\.\d+)?$/.test(inner)) {
        parts.push({ s: inner, bold: true });
      } else {
        parts.push({ s: inner, chip: true });
      }
    } else if (tok.endsWith("%")) {
      const num = parseFloat(tok);
      parts.push({ s: tok, up: colorize && num > 0, down: colorize && num < 0, bold: true });
    } else if (tok.includes("¥")) {
      const num = parseFloat(tok.replace("¥", ""));
      parts.push({ s: tok, up: colorize && num > 0, down: colorize && num < 0, bold: true });
    } else {
      parts.push({ s: tok, bold: true });
    }
    last = m.index + tok.length;
  }
  if (last < body.length) parts.push({ s: body.slice(last) });

  return (
    <>
      {prefix}
      {parts.map((p, i) => {
        if (p.up) return <span key={i} className="up tabular-nums font-semibold">{p.s}</span>;
        if (p.down) return <span key={i} className="down tabular-nums font-semibold">{p.s}</span>;
        if (p.chip) return (
          <span key={i} className="inline-block px-1.5 py-0.5 mx-0.5 rounded bg-sky-50 text-sky-700 font-semibold text-[0.92em] border border-sky-100">{p.s}</span>
        );
        if (p.bold) return <span key={i} className="tabular-nums font-semibold text-slate-800">{p.s}</span>;
        return <span key={i}>{p.s}</span>;
      })}
    </>
  );
}

/** 决策卡分段：标题蓝色加粗，正文 bullet 列表 */
function DecisionSection({ emoji, title, items, colorize = true }: { emoji: string; title: string; items: string[]; colorize?: boolean }) {
  return (
    <div className="bg-white rounded-xl border border-slate-100 p-3.5">
      <h5 className="text-[15px] font-bold text-sky-700 mb-2 flex items-center gap-1.5">
        <span>{emoji}</span><span>{title}</span>
      </h5>
      <ul className="space-y-2">
        {items.map((it, i) => (
          <li key={i} className="text-[13px] text-slate-700 leading-relaxed flex gap-2">
            <span className="text-sky-400 shrink-0 pt-0.5">·</span>
            <span className="flex-1">{decisionInline(it, colorize)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** ===== 资产组合建议面板：定性总体诊断 + 主要贡献基金表 + 亏损召唤 + AI 决策卡 3 段 ===== */
function AdvicePanel({ diagnosis, positions }: { diagnosis: PortfolioDiagnosis; positions: FundPosition[] }) {
  const { summary, concentration, sectorCoverage } = diagnosis;
  const [card, setCard] = useState<DecisionCard | null>(null);
  const [loading, setLoading] = useState(false);
  // 基金 code → 近一周涨幅（%）；为 null 表示加载中
  const [weekly, setWeekly] = useState<Record<string, number | null>>({});

  const loadCard = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/portfolio/advice${refresh ? "?refresh=1" : ""}`, { cache: "no-store" });
      const j: DecisionCard = await r.json();
      setCard(j);
    } catch { /* swallow */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { loadCard(false); }, [loadCard]);

  // 定性判断：激进 / 稳健 / 保守
  const equityShare =
    positions
      .filter((p) => /股票|混合|指数|QDII/.test(p.category))
      .reduce((s, p) => s + p.shares * p.currentNav, 0) / (summary.totalValue || 1);
  let style: "激进" | "稳健" | "保守";
  let styleCls: string;
  if (equityShare > 0.75 || concentration.level === "high" || sectorCoverage.level === "high") {
    style = "激进"; styleCls = "bg-red-50 text-red-700 border-red-200";
  } else if (equityShare > 0.4) {
    style = "稳健"; styleCls = "bg-amber-50 text-amber-700 border-amber-200";
  } else {
    style = "保守"; styleCls = "bg-sky-50 text-sky-700 border-sky-200";
  }

  const losers = positions
    .map((p) => ({ p, ret: ((p.currentNav - p.costPrice) / p.costPrice) * 100, pl: (p.currentNav - p.costPrice) * p.shares }))
    .filter((x) => x.ret < 0)
    .sort((a, b) => a.ret - b.ret);

  const winners = positions
    .map((p) => ({ p, pl: (p.currentNav - p.costPrice) * p.shares, ret: ((p.currentNav - p.costPrice) / p.costPrice) * 100 }))
    .filter((x) => x.pl > 0)
    .sort((a, b) => b.pl - a.pl)
    .slice(0, 3);

  // 拉本期主要贡献基金的近 1 周涨幅
  useEffect(() => {
    if (winners.length === 0) return;
    winners.forEach((w) => {
      if (weekly[w.p.code] !== undefined) return;
      setWeekly((s) => ({ ...s, [w.p.code]: null }));
      fetch(`/api/funds/history?code=${w.p.code}&range=1m`, { cache: "no-store" })
        .then((r) => r.json())
        .then((h: FundHistory) => {
          // 近 1 周 = 最后 5 个交易日的累计涨幅
          const pts = h.points ?? [];
          if (pts.length < 2) return;
          const last = pts[pts.length - 1].v;
          const idx = Math.max(0, pts.length - 1 - 5);
          const base = pts[idx].v;
          if (!base) return;
          setWeekly((s) => ({ ...s, [w.p.code]: ((last - base) / base) * 100 }));
        })
        .catch(() => undefined);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [winners.map((w) => w.p.code).join("|")]);

  return (
    <div className="space-y-3">
      {/* ===== 总体诊断：白底，定性 + 主要贡献基金表 + 亏损召唤 ===== */}
      <div className="bg-white rounded-xl border border-slate-100 p-3.5">
        <div className="flex items-center justify-between mb-2.5">
          <h5 className="text-[15px] font-bold text-sky-700">📋 总体诊断</h5>
          <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${styleCls}`}>{style} 型</span>
        </div>
        <p className="text-[13px] text-slate-700 leading-relaxed mb-3">
          您共持有 <span className="font-semibold tabular-nums">{summary.positionCount}</span> 只基金，
          累计收益 <span className={`font-semibold tabular-nums ${summary.totalReturn >= 0 ? "up" : "down"}`}>
            {summary.totalReturn >= 0 ? "+" : ""}{summary.totalReturn.toFixed(2)}%
          </span>。
          集中度{concentration.level === "high" ? "偏高" : concentration.level === "medium" ? "中等" : "良好"}（Top3 <span className="font-semibold tabular-nums">{concentration.top3Pct}%</span>），
          板块覆盖{sectorCoverage.level === "high" ? "偏集中" : sectorCoverage.level === "medium" ? "中等" : "均衡"}（共 {sectorCoverage.items.length} 个）。
        </p>

        {/* 主要贡献盈利的基金（≤3） */}
        {winners.length > 0 && (
          <div className="mt-2">
            <p className="text-[12px] font-medium text-slate-500 mb-1.5">本期主要贡献</p>
            {winners.length >= 3 ? (
              <div className="overflow-hidden rounded-lg border border-slate-100">
                <table className="w-full text-[12px]">
                  <thead className="bg-slate-50 text-slate-500 text-[10.5px]">
                    <tr>
                      <th className="text-left py-1.5 px-2 font-normal">基金</th>
                      <th className="text-right py-1.5 px-2 font-normal">近一周</th>
                      <th className="text-right py-1.5 px-2 font-normal">累计盈亏</th>
                      <th className="text-right py-1.5 px-2 font-normal">收益率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {winners.map((w) => {
                      const wk = weekly[w.p.code];
                      return (
                        <tr key={w.p.id} className="border-t border-slate-100">
                          <td className="py-1.5 px-2 truncate max-w-[160px]" title={w.p.name}>{w.p.name}</td>
                          <td className={`py-1.5 px-2 text-right tabular-nums font-semibold ${wk === null || wk === undefined ? "text-slate-300" : wk >= 0 ? "up" : "down"}`}>
                            {wk === null ? "…" : wk === undefined ? "—" : (wk >= 0 ? "+" : "") + wk.toFixed(2) + "%"}
                          </td>
                          <td className="py-1.5 px-2 text-right up tabular-nums font-semibold">+¥{w.pl.toFixed(0)}</td>
                          <td className="py-1.5 px-2 text-right up tabular-nums font-semibold">+{w.ret.toFixed(2)}%</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-[12px] text-slate-600 leading-relaxed">
                仅 <span className="font-semibold">{winners.length}</span> 只基金浮盈：
                {winners.map((w, i) => (
                  <span key={w.p.id}>
                    {i > 0 && "，"}
                    <span className="text-slate-800">{w.p.name}</span>
                    <span className="up font-semibold tabular-nums ml-1">+¥{w.pl.toFixed(0)}</span>
                  </span>
                ))}
              </p>
            )}
          </div>
        )}

        {/* 亏损基金醒目提示：标题加粗，正文基金名不加粗（保持轻量） */}
        {losers.length > 0 && (
          <div className="mt-3 bg-emerald-50/70 border border-emerald-200 rounded-lg px-3 py-2">
            <p className="text-[12.5px] font-bold text-emerald-800 mb-1">⚠ 您有 {losers.length} 只基金浮亏，建议重点关注</p>
            <p className="text-[12.5px] text-emerald-900 leading-relaxed">
              {losers.slice(0, 3).map((x, i) => (
                <span key={x.p.id}>
                  {i > 0 && "、"}
                  <span>{x.p.name}</span>
                  <span className="down tabular-nums ml-0.5">({x.ret.toFixed(1)}%)</span>
                </span>
              ))}
              {losers.length > 3 && <span className="text-slate-500">…等</span>}
            </p>
          </div>
        )}
      </div>

      {/* ===== AI 投资建议：3 段卡片 ===== */}
      <div>
        <div className="flex items-center justify-between px-1 mb-2">
          <h5 className="text-[15px] font-bold text-sky-700">🧭 AI 投资建议</h5>
          <button
            onClick={() => loadCard(true)}
            disabled={loading}
            className="text-[11px] text-sky-600 hover:text-sky-700 disabled:opacity-50 flex items-center gap-1"
          >
            {loading && <Loader2 size={11} className="animate-spin" />}
            {card ? "重新分析" : "生成中"}
          </button>
        </div>

        {!card ? (
          <p className="text-xs text-slate-400 text-center py-6 flex items-center justify-center gap-1.5">
            <Loader2 size={12} className="animate-spin" /> AI 正在为您分析…
          </p>
        ) : (
          <div className="space-y-2.5">
            <DecisionSection emoji="🎯" title="持仓建议" items={card.suggestions} />
            <DecisionSection emoji="📊" title="历史回测 & 压力测试" items={card.backtest} colorize={false} />
            <DecisionSection emoji="🛡️" title="风险提示" items={card.risks} />

            {card.source === "rule" && (
              <p className="text-[10px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1.5 leading-relaxed">
                ⚠ AI 不可用（{card.llm_provider ?? "claude"}），已降级为规则版建议
                {card.llm_error ? `：${card.llm_error}` : ""}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
