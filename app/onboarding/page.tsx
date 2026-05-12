"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, ChevronLeft, Check } from "lucide-react";

const STEPS = ["基本信息", "风险评测", "投资目标", "关注偏好"];

const SECTORS = ["人工智能", "新能源", "消费白马", "医药生物", "半导体", "银行金融", "军工", "房地产", "科技成长", "红利价值"];

const KOLS = [
  { name: "但斌", platform: "微博", style: "长期价值" },
  { name: "张坤", platform: "基金经理", style: "消费成长" },
  { name: "林园", platform: "微博", style: "集中持股" },
  { name: "朱少醒", platform: "基金经理", style: "长期成长" },
  { name: "洪灏", platform: "雪球", style: "宏观策略" },
];

const REGIONS = [
  { v: "A股",  flag: "🇨🇳", desc: "上证 / 深证 / 创业板 / 沪深300" },
  { v: "港股", flag: "🇭🇰", desc: "恒生 / 恒生科技" },
  { v: "美股", flag: "🇺🇸", desc: "纳指 / 标普 / 道指" },
  { v: "亚太", flag: "🇯🇵", desc: "日经 / 韩综" },
  { v: "欧洲", flag: "🇩🇪", desc: "德 DAX 等" },
] as const;

interface Form {
  name: string;
  riskLevel: string;
  investmentGoal: string;
  investmentHorizon: string;
  maxDrawdown: number;
  targetReturn: number;
  tradingFrequency: string;
  preferredSectors: string[];
  followedKols: typeof KOLS;
  investedRegions: string[];
}

export default function Onboarding() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<Form>({
    name: "",
    riskLevel: "",
    investmentGoal: "",
    investmentHorizon: "",
    maxDrawdown: 20,
    targetReturn: 15,
    tradingFrequency: "monthly",
    preferredSectors: [],
    followedKols: [],
    investedRegions: ["A股"],
  });

  function toggleRegion(r: string) {
    setForm((f) => ({
      ...f,
      investedRegions: f.investedRegions.includes(r)
        ? f.investedRegions.filter((x) => x !== r)
        : [...f.investedRegions, r],
    }));
  }

  function update(field: keyof Form, value: unknown) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  function toggleSector(s: string) {
    setForm((f) => ({
      ...f,
      preferredSectors: f.preferredSectors.includes(s)
        ? f.preferredSectors.filter((x) => x !== s)
        : [...f.preferredSectors, s],
    }));
  }

  function toggleKol(kol: (typeof KOLS)[0]) {
    setForm((f) => {
      const has = f.followedKols.find((k) => k.name === kol.name);
      return {
        ...f,
        followedKols: has ? f.followedKols.filter((k) => k.name !== kol.name) : [...f.followedKols, kol],
      };
    });
  }

  async function submit() {
    setSaving(true);
    await fetch("/api/profile", { method: "POST", body: JSON.stringify(form), headers: { "Content-Type": "application/json" } });
    router.push("/dashboard");
  }

  const canNext = [
    form.name.length > 0 && form.investedRegions.length > 0,
    form.riskLevel !== "",
    form.investmentGoal !== "" && form.investmentHorizon !== "",
    true,
  ][step];

  return (
    <div className="min-h-screen bg-gradient-to-br from-sky-50 to-indigo-100 flex items-center justify-center p-4">
      <div className="w-full max-w-lg">
        {/* Header */}
        <div className="text-center mb-8">
          <div className="w-14 h-14 bg-gradient-to-br from-sky-500 to-blue-600 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg">
            <span className="text-white text-2xl">🌱</span>
          </div>
          <h1 className="text-2xl font-bold text-slate-800">GrowBot · 养基场</h1>
          <p className="text-slate-500 mt-1">智能基金投顾助手 · 让基金养得更稳</p>
        </div>

        {/* Step indicator */}
        <div className="flex items-center justify-center mb-8 gap-2">
          {STEPS.map((s, i) => (
            <div key={s} className="flex items-center gap-2">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium transition-colors ${i < step ? "bg-sky-600 text-white" : i === step ? "bg-sky-600 text-white ring-4 ring-sky-200" : "bg-white text-slate-400 border border-slate-200"}`}>
                {i < step ? <Check size={14} /> : i + 1}
              </div>
              {i < STEPS.length - 1 && <div className={`w-8 h-0.5 ${i < step ? "bg-sky-600" : "bg-slate-200"}`} />}
            </div>
          ))}
        </div>

        <div className="card">
          <h2 className="text-lg font-semibold text-slate-800 mb-6">{STEPS[step]}</h2>

          {/* Step 0: 基本信息 */}
          {step === 0 && (
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-1">你的称呼</label>
                <input className="w-full border border-slate-200 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sky-500" placeholder="请输入昵称" value={form.name} onChange={(e) => update("name", e.target.value)} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-2">投资的市场（多选）</label>
                <p className="text-xs text-slate-400 mb-2">首页大盘指数将只展示你关注的市场</p>
                <div className="grid grid-cols-1 gap-1.5">
                  {REGIONS.map((r) => {
                    const active = form.investedRegions.includes(r.v);
                    return (
                      <button key={r.v} onClick={() => toggleRegion(r.v)} className={`p-2.5 rounded-xl border text-sm text-left transition-colors flex items-center gap-2.5 ${active ? "border-sky-500 bg-sky-50" : "border-slate-200 hover:border-slate-300"}`}>
                        <span className="text-lg">{r.flag}</span>
                        <span className={`font-medium ${active ? "text-sky-700" : "text-slate-700"}`}>{r.v}</span>
                        <span className="text-xs text-slate-400 ml-auto">{r.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-2">交易频率</label>
                <div className="grid grid-cols-2 gap-2">
                  {[["daily", "每天调仓"], ["weekly", "每周调仓"], ["monthly", "每月调仓"], ["rarely", "长期持有"]].map(([v, l]) => (
                    <button key={v} onClick={() => update("tradingFrequency", v)} className={`p-3 rounded-xl border text-sm text-left transition-colors ${form.tradingFrequency === v ? "border-sky-500 bg-sky-50 text-sky-700" : "border-slate-200 hover:border-slate-300"}`}>{l}</button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Step 1: 风险评测 */}
          {step === 1 && (
            <div className="space-y-4">
              <p className="text-sm text-slate-500">市场大跌20%时，你会怎么做？</p>
              <div className="space-y-2">
                {[
                  ["conservative", "立即赎回，保住本金", "最大回撤 ≤10%"],
                  ["moderate", "持有观望，分批补仓", "最大回撤 ≤25%"],
                  ["aggressive", "大幅加仓，越跌越买", "最大回撤 ≤40%"],
                ].map(([v, l, sub]) => (
                  <button key={v} onClick={() => update("riskLevel", v)} className={`w-full p-4 rounded-xl border text-left transition-colors ${form.riskLevel === v ? "border-sky-500 bg-sky-50" : "border-slate-200 hover:border-slate-300"}`}>
                    <div className={`font-medium ${form.riskLevel === v ? "text-sky-700" : "text-slate-700"}`}>{l}</div>
                    <div className="text-xs text-slate-400 mt-0.5">{sub}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Step 2: 投资目标 */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-2">投资目标</label>
                <div className="grid grid-cols-1 gap-2">
                  {["资产保值（跑赢通胀即可）", "稳定增值（年化8-15%）", "积极增值（追求高收益）", "养老规划（长期复利）"].map((g) => (
                    <button key={g} onClick={() => update("investmentGoal", g)} className={`p-3 rounded-xl border text-sm text-left transition-colors ${form.investmentGoal === g ? "border-sky-500 bg-sky-50 text-sky-700" : "border-slate-200 hover:border-slate-300 text-slate-600"}`}>{g}</button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-2">投资周期</label>
                <div className="grid grid-cols-3 gap-2">
                  {["1年以内", "1-3年", "3年以上"].map((h) => (
                    <button key={h} onClick={() => update("investmentHorizon", h)} className={`p-3 rounded-xl border text-sm text-center transition-colors ${form.investmentHorizon === h ? "border-sky-500 bg-sky-50 text-sky-700" : "border-slate-200 hover:border-slate-300 text-slate-600"}`}>{h}</button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-1">目标年化收益率: <span className="text-sky-600 font-semibold">{form.targetReturn}%</span></label>
                <input type="range" min={5} max={50} value={form.targetReturn} onChange={(e) => update("targetReturn", Number(e.target.value))} className="w-full accent-sky-600" />
                <div className="flex justify-between text-xs text-slate-400 mt-1"><span>5%</span><span>50%</span></div>
              </div>
            </div>
          )}

          {/* Step 3: 关注偏好 */}
          {step === 3 && (
            <div className="space-y-5">
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-2">感兴趣的板块（可多选）</label>
                <div className="flex flex-wrap gap-2">
                  {SECTORS.map((s) => (
                    <button key={s} onClick={() => toggleSector(s)} className={`px-3 py-1.5 rounded-full text-sm border transition-colors ${form.preferredSectors.includes(s) ? "border-sky-500 bg-sky-50 text-sky-700" : "border-slate-200 text-slate-600 hover:border-slate-300"}`}>{s}</button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-2">关注的大V（可多选）</label>
                <div className="space-y-2">
                  {KOLS.map((kol) => {
                    const selected = !!form.followedKols.find((k) => k.name === kol.name);
                    return (
                      <button key={kol.name} onClick={() => toggleKol(kol)} className={`w-full p-3 rounded-xl border text-left flex items-center justify-between transition-colors ${selected ? "border-sky-500 bg-sky-50" : "border-slate-200 hover:border-slate-300"}`}>
                        <div>
                          <span className={`font-medium text-sm ${selected ? "text-sky-700" : "text-slate-700"}`}>{kol.name}</span>
                          <span className="text-xs text-slate-400 ml-2">{kol.platform} · {kol.style}</span>
                        </div>
                        {selected && <Check size={16} className="text-sky-600" />}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-slate-400 mt-2">也可以在大V观点页面自定义添加</p>
              </div>
            </div>
          )}

          {/* Navigation */}
          <div className="flex justify-between mt-8">
            <button onClick={() => setStep((s) => s - 1)} disabled={step === 0} className="flex items-center gap-1 btn-secondary disabled:opacity-40">
              <ChevronLeft size={16} /> 上一步
            </button>
            {step < STEPS.length - 1 ? (
              <button onClick={() => setStep((s) => s + 1)} disabled={!canNext} className="flex items-center gap-1 btn-primary disabled:opacity-40">
                下一步 <ChevronRight size={16} />
              </button>
            ) : (
              <button onClick={submit} disabled={saving} className="btn-primary disabled:opacity-60">
                {saving ? "保存中..." : "开始使用"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
