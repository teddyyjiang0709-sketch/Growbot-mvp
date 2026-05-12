"use client";
import { useEffect, useState, useCallback } from "react";
import { Plus, Trash2, TrendingUp, Camera, Loader2, X, Upload, ShieldAlert, RefreshCw } from "lucide-react";
import type { FundPosition } from "@/lib/store";
import type { PortfolioDiagnosis } from "@/lib/agent/diagnosis";
import type { PortfolioLookthrough, LookthroughItem } from "@/lib/agent/lookthrough";
import type { FundHistory } from "@/lib/providers/fundProvider";
import Nav, { SideNav } from "@/components/Nav";
import Sparkline from "@/components/Sparkline";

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

const RISK_DOT: Record<string, string> = { low: "bg-sky-500", medium: "bg-amber-500", high: "bg-red-500" };
const RISK_LABEL: Record<string, string> = { low: "低风险", medium: "中风险", high: "高风险" };

/** ===== 体检卡片 1：持仓集中度 ===== */
function ConcentrationCard({ d }: { d: PortfolioDiagnosis["concentration"] }) {
  return (
    <div className="card">
      <div className="flex items-center justify-between mb-3">
        <h4 className="font-semibold text-slate-800 text-sm">持仓集中度</h4>
        <span className="flex items-center gap-1 text-[11px] text-slate-500">
          <span className={`w-1.5 h-1.5 rounded-full ${RISK_DOT[d.level]}`} />
          {RISK_LABEL[d.level]}
        </span>
      </div>
      {d.top3.length > 0 && (
        <div className="space-y-1.5 mb-3">
          {d.top3.map((t, i) => (
            <div key={t.code} className="flex items-center gap-2 text-[13px]">
              <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-mono flex items-center justify-center shrink-0">{i + 1}</span>
              <span className="font-medium text-slate-700 truncate flex-1">{t.name}</span>
              <span className="text-slate-500 text-xs shrink-0">{t.weight}%</span>
            </div>
          ))}
        </div>
      )}
      <div className="space-y-1.5 mb-3">
        <div>
          <div className="flex justify-between text-[11px] text-slate-500 mb-0.5"><span>Top1 集中度</span><span className="font-semibold text-slate-700">{d.top1Pct}%</span></div>
          <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full bg-sky-500 rounded-full" style={{ width: `${Math.min(d.top1Pct, 100)}%` }} />
          </div>
        </div>
        <div>
          <div className="flex justify-between text-[11px] text-slate-500 mb-0.5"><span>Top3 集中度</span><span className="font-semibold text-slate-700">{d.top3Pct}%</span></div>
          <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full bg-blue-700 rounded-full" style={{ width: `${Math.min(d.top3Pct, 100)}%` }} />
          </div>
        </div>
      </div>
      <p className="text-xs text-slate-600 leading-relaxed">{d.detail}</p>
    </div>
  );
}

/** ===== 体检卡片 2：行业分布（穿透至底层重仓股的行业聚合）===== */
function IndustryDistributionCard({
  data,
  loading,
  etfOverlapNote,
}: {
  data: PortfolioLookthrough | null;
  loading: boolean;
  etfOverlapNote?: string;
}) {
  const items = data?.industryItems ?? [];
  const coverage = data?.coverage ?? 0;
  const topIndustry = items[0];
  const maxWeight = items[0]?.weight ?? 1;
  let level: "low" | "medium" | "high" = "low";
  if (topIndustry && topIndustry.weight >= 35) level = "high";
  else if (topIndustry && topIndustry.weight >= 20) level = "medium";

  return (
    <div className="card">
      <div className="flex items-center justify-between mb-3">
        <h4 className="font-semibold text-slate-800 text-sm">行业分布</h4>
        <span className="flex items-center gap-1 text-[11px] text-slate-500">
          <span className={`w-1.5 h-1.5 rounded-full ${RISK_DOT[level]}`} />
          {RISK_LABEL[level]}
        </span>
      </div>
      {loading ? (
        <p className="text-[11px] text-slate-400 flex items-center gap-1.5"><Loader2 size={11} className="animate-spin" />穿透分析中（拉取基金重仓股 + 行业归类）...</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-slate-500">未能穿透到底层持仓（可能是货币/债券/新基金，或接口暂时不可用）。</p>
      ) : (
        <>
          <p className="text-[11px] text-slate-500 mb-2">
            组合底层穿透覆盖约 <span className="font-semibold text-slate-700">{coverage.toFixed(1)}%</span>，以下行业按"基金权重 × 个股权重"折算汇总。
          </p>
          <div className="space-y-1.5 mb-3">
            {items.slice(0, 8).map((s, i) => (
              <div key={s.name} className="flex items-center gap-2">
                <span className="w-4 text-[10px] font-mono text-slate-400 shrink-0 text-right">{i + 1}</span>
                <span className="text-xs text-slate-700 w-20 truncate shrink-0" title={s.sampleFunds.join("；")}>{s.name}</span>
                <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div className="h-full bg-sky-500 rounded-full" style={{ width: `${Math.min((s.weight / Math.max(maxWeight, 0.01)) * 100, 100)}%` }} />
                </div>
                <span className="text-[11px] text-slate-500 w-12 text-right shrink-0 font-semibold tabular-nums">{s.weight.toFixed(2)}%</span>
                <span className="text-[10px] text-slate-400 w-8 text-right shrink-0">×{s.sourceCount}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-600 leading-relaxed mb-1.5">
            {topIndustry
              ? level === "high"
                ? `${topIndustry.name} 折算权重 ${topIndustry.weight.toFixed(1)}%，行业暴露过于集中。`
                : level === "medium"
                ? `主要暴露 ${topIndustry.name}（${topIndustry.weight.toFixed(1)}%），行业偏向较明显。`
                : `共穿透到 ${items.length} 个行业，分布较为均衡。`
              : "行业分布偏均衡。"}
          </p>
          {data?.notes && data.notes.length > 0 && (
            <p className="text-[10px] text-slate-400 leading-relaxed">{data.notes.join(" ")}</p>
          )}
        </>
      )}
      {etfOverlapNote && (
        <p className="text-[11px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1.5 mt-1.5">⚠ {etfOverlapNote}</p>
      )}
    </div>
  );
}

/** ===== 体检卡片 3：主要公司覆盖（前十大重仓股穿透）===== */
function TopCompaniesCard({
  data,
  loading,
}: {
  data: PortfolioLookthrough | null;
  loading: boolean;
}) {
  const items: LookthroughItem[] = data?.topStockItems ?? [];
  const top = items[0];

  return (
    <div className="card">
      <div className="flex items-center justify-between mb-3">
        <h4 className="font-semibold text-slate-800 text-sm">主要公司覆盖</h4>
        <span className="text-[11px] text-slate-400">前十大重仓股</span>
      </div>
      {loading ? (
        <p className="text-[11px] text-slate-400 flex items-center gap-1.5"><Loader2 size={11} className="animate-spin" />穿透分析中...</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-slate-500">暂未取到底层持股数据。</p>
      ) : (
        <>
          <div className="grid grid-cols-[1.25rem_minmax(0,1fr)_4.5rem_3.25rem_2rem] items-center gap-x-2 text-[10px] font-medium text-slate-400 mb-1 px-0.5">
            <span className="text-right">#</span>
            <span>公司</span>
            <span>所属行业</span>
            <span className="text-right">折算权重</span>
            <span className="text-right">基金</span>
          </div>
          <div className="space-y-1.5 mb-3">
            {items.slice(0, 10).map((s, i) => (
              <div key={s.name} className="grid grid-cols-[1.25rem_minmax(0,1fr)_4.5rem_3.25rem_2rem] items-center gap-x-2">
                <span className="text-[10px] font-mono text-slate-400 text-right">{i + 1}</span>
                <span className="text-xs text-slate-800 font-medium truncate" title={s.sampleFunds.join("；")}>{s.name}</span>
                <span className={`text-[11px] truncate ${s.industryName ? "text-slate-600" : "text-slate-300"}`}>
                  {s.industryName ?? "—"}
                </span>
                <span className="text-[11px] text-slate-600 text-right font-semibold tabular-nums">{s.weight.toFixed(2)}%</span>
                <span className="text-[10px] text-slate-400 text-right">×{s.sourceCount}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            {top
              ? `单一公司最高折算权重：${top.name}（${top.weight.toFixed(2)}%）。`
              : ""}
            {data?.reportDates && data.reportDates.length > 0 && (
              <span className="text-[11px] text-slate-400">数据截止：{data.reportDates[0]}。</span>
            )}
          </p>
        </>
      )}
    </div>
  );
}

/** ===== 单基金卡片：粗体强调 + 右侧 sparkline ===== */
function FundCard({ p, onRemove }: { p: FundPosition; onRemove: (id: string) => void }) {
  const value = p.shares * p.currentNav;
  const ret = ((p.currentNav - p.costPrice) / p.costPrice) * 100;
  const dayChg = ((p.currentNav - p.previousNav) / p.previousNav) * 100;
  const profit = (p.currentNav - p.costPrice) * p.shares;

  const [history, setHistory] = useState<FundHistory | null>(null);
  const [range, setRange] = useState<"1m" | "1y">("1m");
  const [insight, setInsight] = useState<{ performance: string; sector_heat: string; advice: string; source: "llm" | "rule"; llm_provider?: string; llm_error?: string } | null>(null);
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

  useEffect(() => { loadHistory(); loadInsight(); }, [loadHistory, loadInsight]);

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
          <p className="text-base font-bold text-slate-900 tabular-nums">{p.shares.toFixed(2)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-400">当前净值</p>
          <p className="text-base font-bold text-slate-900 tabular-nums">{p.currentNav.toFixed(4)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-400">今日涨跌</p>
          <Pct v={dayChg} className="text-base tabular-nums" />
        </div>
        <div>
          <p className="text-[11px] text-slate-400">市值</p>
          <p className="text-base font-bold text-slate-900 tabular-nums">¥{value.toFixed(0)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-400">持仓收益</p>
          <p className={`text-base font-bold tabular-nums ${profit >= 0 ? "up" : "down"}`}>
            {profit >= 0 ? "+" : ""}¥{profit.toFixed(0)}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-slate-400">收益率</p>
          <Pct v={ret} className="text-base tabular-nums" />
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
        {/* 加宽：sparkline 占满整行 */}
        <div className="h-20 -mx-1">
          {history && history.points.length > 1 ? (
            <Sparkline data={history.points} height={80} highlightExtremes fill />
          ) : (
            <div className="h-full flex items-center justify-center text-[11px] text-slate-300">加载走势中...</div>
          )}
        </div>
        {/* AI 深度分析：表现 / 板块热度 / 投资建议 */}
        {insight ? (
          <div className="mt-3 space-y-1.5">
            <div className="flex items-start gap-2 text-[12px]">
              <span className="text-[10px] font-bold text-slate-500 bg-slate-100 rounded px-1.5 py-0.5 shrink-0 mt-0.5">表现</span>
              <span className="text-slate-700 leading-relaxed flex-1">{insight.performance}</span>
            </div>
            <div className="flex items-start gap-2 text-[12px]">
              <span className="text-[10px] font-bold text-amber-700 bg-amber-50 rounded px-1.5 py-0.5 shrink-0 mt-0.5">板块</span>
              <span className="text-slate-700 leading-relaxed flex-1">{insight.sector_heat}</span>
            </div>
            <div className="flex items-start gap-2 text-[12px]">
              <span className="text-[10px] font-bold text-white bg-blue-600 rounded px-1.5 py-0.5 shrink-0 mt-0.5">建议</span>
              <span className="text-slate-700 leading-relaxed flex-1">{insight.advice}</span>
            </div>
            {insight.source === "rule" && (
              <p className="text-[10px] text-amber-700 bg-amber-50 rounded px-1.5 py-1 leading-relaxed" title={insight.llm_error ?? ""}>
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
                  <p className="text-sm font-bold text-slate-800 tabular-nums">¥{totalMarketValue.toFixed(0)}</p>
                </div>
              </div>
              <div className="flex items-center gap-2 text-[11px] mb-3">
                <span className="text-slate-500">合计盈亏</span>
                <span className={`font-bold tabular-nums ${totalReturnAmount >= 0 ? "up" : "down"}`}>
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
                      <p className="font-semibold text-slate-700 tabular-nums">{c.current_nav.toFixed(4)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">成本价</p>
                      <p className="font-semibold text-slate-700 tabular-nums">{c.cost_price.toFixed(4)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">持有份额</p>
                      <p className="font-semibold text-slate-700 tabular-nums">{c.shares.toFixed(2)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">当前市值</p>
                      <p className="font-semibold text-slate-700 tabular-nums">¥{c.market_value.toFixed(0)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">持仓收益</p>
                      <p className={`font-semibold tabular-nums ${c.return_amount >= 0 ? "up" : "down"}`}>
                        {c.return_amount >= 0 ? "+" : ""}¥{c.return_amount.toFixed(0)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] text-slate-400">收益率</p>
                      <p className={`font-semibold tabular-nums ${c.return_pct >= 0 ? "up" : "down"}`}>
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

export default function Portfolio() {
  const [positions, setPositions] = useState<FundPosition[]>([]);
  const [diagnosis, setDiagnosis] = useState<PortfolioDiagnosis | null>(null);
  const [lookthrough, setLookthrough] = useState<PortfolioLookthrough | null>(null);
  const [lookthroughLoading, setLookthroughLoading] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const [pos, diag] = await Promise.all([
      fetch("/api/positions").then((r) => r.json()),
      fetch("/api/diagnosis").then((r) => r.json()),
    ]);
    setPositions(pos);
    setDiagnosis(diag);
  }, []);

  // 组合穿透单独异步（拉外网较慢），不阻塞主流程
  const loadLookthrough = useCallback(async () => {
    setLookthroughLoading(true);
    try {
      const r = await fetch("/api/lookthrough", { cache: "no-store" });
      const j = await r.json();
      setLookthrough(j);
    } catch { /* swallow */ }
    finally { setLookthroughLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (positions.length > 0) loadLookthrough();
    else setLookthrough(null);
  }, [positions.length, loadLookthrough]);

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

  return (
    <div className="flex min-h-screen">
      <SideNav />
      <main className="flex-1 pb-20 md:pb-0">
        <div className="p-4 md:p-6 max-w-3xl mx-auto space-y-4">
          <div className="flex items-center justify-between pt-2">
            <h1 className="text-xl font-bold text-slate-800">我的持仓</h1>
            <div className="flex gap-2">
              <button onClick={refreshNav} disabled={refreshing} className="btn-secondary flex items-center gap-1 text-sm disabled:opacity-60">
                <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
                刷新
              </button>
              <button onClick={() => setShowAdd(true)} className="btn-primary flex items-center gap-1 text-sm">
                <Plus size={14} /> 添加
              </button>
            </div>
          </div>

          {/* ===== 1. 持仓总览（最前）===== */}
          {positions.length > 0 && (
            <div className="rounded-2xl p-5 bg-gradient-to-br from-sky-50 via-white to-blue-50 border border-sky-100 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <p className="text-[11px] text-slate-400 mb-1">总市值</p>
                  <p className="text-3xl font-bold text-slate-900 tracking-tight tabular-nums">¥{totalValue.toFixed(0)}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] text-slate-400 mb-1">今日盈亏</p>
                  <p className={`text-2xl font-bold tabular-nums ${todayChange >= 0 ? "up" : "down"}`}>
                    {todayChange >= 0 ? "+" : ""}¥{todayChange.toFixed(0)}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-4 pt-3 border-t border-slate-100">
                <div>
                  <p className="text-[11px] text-slate-400">累计投入</p>
                  <p className="text-sm font-semibold text-slate-700 tabular-nums">¥{totalCost.toFixed(0)}</p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-400">累计盈亏</p>
                  <p className={`text-sm font-semibold tabular-nums ${totalValue - totalCost >= 0 ? "up" : "down"}`}>
                    {totalValue - totalCost >= 0 ? "+" : ""}¥{(totalValue - totalCost).toFixed(0)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-400">总收益率</p>
                  <p className={`text-sm font-semibold tabular-nums ${totalReturn >= 0 ? "up" : "down"}`}>
                    {totalReturn >= 0 ? "+" : ""}{totalReturn.toFixed(2)}%
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ===== 2. 组合体检 ===== */}
          {positions.length > 0 && diagnosis && (
            <>
              <div className="flex items-center gap-2 pt-2">
                <ShieldAlert size={16} className="text-sky-600" />
                <h2 className="font-semibold text-slate-700 text-sm">组合体检</h2>
              </div>
              <ConcentrationCard d={diagnosis.concentration} />
              <IndustryDistributionCard
                data={lookthrough}
                loading={lookthroughLoading && !lookthrough}
                etfOverlapNote={diagnosis.sectorCoverage.etfOverlapNote}
              />
              <TopCompaniesCard data={lookthrough} loading={lookthroughLoading && !lookthrough} />
            </>
          )}

          {/* ===== 3. 个基表现 ===== */}
          {positions.length > 0 && (
            <div className="flex items-center gap-2 pt-2">
              <TrendingUp size={16} className="text-sky-600" />
              <h2 className="font-semibold text-slate-700 text-sm">个基表现</h2>
            </div>
          )}
          {positions.length === 0 ? (
            <div className="card text-center py-12">
              <TrendingUp size={40} className="text-slate-200 mx-auto mb-3" />
              <p className="text-slate-400 mb-2">还没有持仓</p>
              <p className="text-sm text-slate-300 mb-4">添加你的基金持仓，开始智能分析</p>
              <button onClick={() => setShowAdd(true)} className="btn-primary">添加第一只基金</button>
            </div>
          ) : (
            <div className="space-y-3">
              {positions.map((p) => <FundCard key={p.id} p={p} onRemove={removePosition} />)}
            </div>
          )}

          {showAdd && <AddPositionModal onClose={() => setShowAdd(false)} onSaved={() => { setShowAdd(false); load(); }} />}
        </div>
        <Nav />
      </main>
    </div>
  );
}
