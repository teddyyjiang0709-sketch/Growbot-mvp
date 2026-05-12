"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { User, Shield, Target, Repeat, Globe2 } from "lucide-react";
import type { UserProfile } from "@/lib/store";
import Nav, { SideNav } from "@/components/Nav";

const RISK_MAP = { conservative: "保守型", moderate: "稳健型", aggressive: "进取型" } as const;

const REGION_OPTIONS = [
  { v: "A股",  flag: "🇨🇳" },
  { v: "港股", flag: "🇭🇰" },
  { v: "美股", flag: "🇺🇸" },
  { v: "亚太", flag: "🇯🇵" },
  { v: "欧洲", flag: "🇩🇪" },
] as const;

const FREQ_OPTIONS = [
  { v: "daily",   label: "每天调仓",   desc: "高频交易，关注短线机会与盘中波动" },
  { v: "weekly",  label: "每周调仓",   desc: "周度复盘，结合行情节奏小幅调整" },
  { v: "monthly", label: "每月调仓",   desc: "月度再平衡，按月报与策略评估" },
  { v: "rarely",  label: "长期持有",   desc: "买入后长期持有，避免频繁操作" },
] as const;

export default function Settings() {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/profile").then((r) => r.json()).then(setProfile);
  }, []);

  async function save(opts?: { goHome?: boolean }) {
    if (!profile) return;
    setSaving(true);
    await fetch("/api/profile", {
      method: "POST",
      body: JSON.stringify(profile),
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
    });
    setSaving(false);
    setSavedAt(new Date().toLocaleTimeString("zh-CN"));
    // 广播事件，首页监听后会重拉数据
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("growbot:profile-updated"));
    }
    if (opts?.goHome) {
      setTimeout(() => router.push("/dashboard"), 300);
    } else {
      setTimeout(() => setSavedAt(null), 2400);
    }
  }

  function reset() {
    if (confirm("确认重置？这将清除所有设置并重新开始问卷")) {
      fetch("/api/profile", { method: "POST", body: JSON.stringify({ completedOnboarding: false }), headers: { "Content-Type": "application/json" } }).then(() => router.push("/onboarding"));
    }
  }

  if (!profile) return (
    <div className="flex min-h-screen">
      <SideNav />
      <main className="flex-1 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-sky-600 border-t-transparent rounded-full animate-spin" />
      </main>
    </div>
  );

  return (
    <div className="flex min-h-screen">
      <SideNav />
      <main className="flex-1 pb-20 md:pb-0">
        <div className="p-4 md:p-6 max-w-2xl mx-auto space-y-4">
          <div className="pt-2">
            <h1 className="text-xl font-bold text-slate-800">个人投资风格</h1>
            <p className="text-sm text-slate-400 mt-0.5">这些偏好决定 GrowBot 给你的建议节奏与口径</p>
          </div>

          {/* Basic info */}
          <div className="card space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <User size={16} className="text-sky-600" />
              <h3 className="font-semibold text-slate-700">基本信息</h3>
            </div>
            <div>
              <label className="text-xs text-slate-500 mb-1 block">称呼</label>
              <input className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500" value={profile.name || ""} onChange={(e) => setProfile((p) => p ? { ...p, name: e.target.value } : p)} />
            </div>
            <div>
              <label className="text-xs text-slate-500 mb-1 block">投资目标</label>
              <input className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500" value={profile.investmentGoal || ""} onChange={(e) => setProfile((p) => p ? { ...p, investmentGoal: e.target.value } : p)} />
            </div>
          </div>

          {/* 投资的市场 */}
          <div className="card space-y-3">
            <div className="flex items-center gap-2 mb-1">
              <Globe2 size={16} className="text-sky-600" />
              <h3 className="font-semibold text-slate-700">投资的市场</h3>
            </div>
            <p className="text-xs text-slate-400">首页大盘指数将只展示你勾选的市场</p>
            <div className="flex flex-wrap gap-2">
              {REGION_OPTIONS.map((r) => {
                const arr = profile.investedRegions ?? ["A股"];
                const active = arr.includes(r.v);
                return (
                  <button
                    key={r.v}
                    onClick={() => setProfile((p) => {
                      if (!p) return p;
                      const cur = p.investedRegions ?? ["A股"];
                      const next = cur.includes(r.v) ? cur.filter((x) => x !== r.v) : [...cur, r.v];
                      return { ...p, investedRegions: next.length > 0 ? next : ["A股"] };
                    })}
                    className={`px-3 py-1.5 rounded-xl border text-sm flex items-center gap-1.5 transition-colors ${active ? "border-sky-500 bg-sky-50 text-sky-700" : "border-slate-200 text-slate-600"}`}
                  >
                    <span>{r.flag}</span>{r.v}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 交易频率 */}
          <div className="card space-y-3">
            <div className="flex items-center gap-2 mb-1">
              <Repeat size={16} className="text-sky-600" />
              <h3 className="font-semibold text-slate-700">交易频率</h3>
            </div>
            <p className="text-xs text-slate-400">AI 简报会按你选择的节奏给出操作建议，频率越低越鼓励持有</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {FREQ_OPTIONS.map((opt) => {
                const active = profile.tradingFrequency === opt.v;
                return (
                  <button
                    key={opt.v}
                    onClick={() => setProfile((p) => p ? { ...p, tradingFrequency: opt.v } : p)}
                    className={`p-3 rounded-xl border text-left transition-colors ${active ? "border-sky-500 bg-sky-50" : "border-slate-200 hover:border-slate-300"}`}
                  >
                    <div className={`text-sm font-medium ${active ? "text-sky-700" : "text-slate-700"}`}>{opt.label}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Risk settings */}
          <div className="card space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <Shield size={16} className="text-sky-600" />
              <h3 className="font-semibold text-slate-700">风险偏好</h3>
            </div>
            <div>
              <label className="text-xs text-slate-500 mb-1 block">风险等级：<span className="text-sky-700 font-semibold">{RISK_MAP[profile.riskLevel]}</span></label>
              <div className="flex gap-2">
                {(["conservative", "moderate", "aggressive"] as const).map((r) => (
                  <button key={r} onClick={() => setProfile((p) => p ? { ...p, riskLevel: r } : p)} className={`flex-1 py-2 rounded-xl text-xs font-medium border transition-colors ${profile.riskLevel === r ? "border-sky-500 bg-sky-50 text-sky-700" : "border-slate-200 text-slate-500"}`}>
                    {RISK_MAP[r]}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="text-xs text-slate-500 mb-1 block">最大可接受回撤：<span className="text-sky-700 font-semibold">{profile.maxDrawdown}%</span></label>
              <input type="range" min={5} max={50} value={profile.maxDrawdown} onChange={(e) => setProfile((p) => p ? { ...p, maxDrawdown: Number(e.target.value) } : p)} className="w-full accent-sky-600" />
            </div>
          </div>

          {/* Target settings */}
          <div className="card space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <Target size={16} className="text-sky-600" />
              <h3 className="font-semibold text-slate-700">收益目标</h3>
            </div>
            <div>
              <label className="text-xs text-slate-500 mb-1 block">目标年化收益率：<span className="text-sky-700 font-semibold">{profile.targetReturn}%</span></label>
              <input type="range" min={5} max={50} value={profile.targetReturn} onChange={(e) => setProfile((p) => p ? { ...p, targetReturn: Number(e.target.value) } : p)} className="w-full accent-sky-600" />
            </div>
            <div>
              <label className="text-xs text-slate-500 mb-1 block">投资周期</label>
              <div className="flex gap-2">
                {["1年以内", "1-3年", "3年以上"].map((h) => (
                  <button key={h} onClick={() => setProfile((p) => p ? { ...p, investmentHorizon: h } : p)} className={`flex-1 py-2 rounded-xl text-xs font-medium border transition-colors ${profile.investmentHorizon === h ? "border-sky-500 bg-sky-50 text-sky-700" : "border-slate-200 text-slate-500"}`}>
                    {h}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex gap-3 items-center">
            <button onClick={() => save()} disabled={saving} className="flex-1 btn-secondary disabled:opacity-60">
              {saving ? "保存中..." : "仅保存"}
            </button>
            <button onClick={() => save({ goHome: true })} disabled={saving} className="flex-1 btn-primary disabled:opacity-60">
              保存并查看首页
            </button>
          </div>
          <button onClick={reset} className="w-full text-xs text-red-400 hover:text-red-500 py-1">
            重做问卷
          </button>
          {savedAt && <p className="text-xs text-sky-600 text-center">已保存 · {savedAt}</p>}
          <p className="text-xs text-slate-300 text-center pb-4">以上内容仅供参考，不构成投资建议</p>
        </div>
        <Nav />
      </main>
    </div>
  );
}
