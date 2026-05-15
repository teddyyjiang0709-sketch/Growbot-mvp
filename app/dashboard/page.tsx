"use client";
import { useEffect, useMemo, useState, useCallback } from "react";
import { RefreshCw, Sparkles, Activity, Loader2 } from "lucide-react";
import type { UserProfile, FundPosition, DailyBrief, BriefBullet, BriefSection } from "@/lib/store";
import type { ExtendedMarketIndex } from "@/lib/providers/marketProvider";
import type { Temperature } from "@/lib/analysis/industryClassifier";
import type { EnrichedSector } from "@/lib/analysis/sectorAdvice";
import type { PortfolioDiagnosis } from "@/lib/agent/diagnosis";
import type { PortfolioLookthrough, LookthroughItem } from "@/lib/agent/lookthrough";
import { classifySectorPool } from "@/lib/analysis/sectorPool";
import Sparkline from "@/components/Sparkline";
import { inferDirection } from "@/lib/textColor";
import { readCache, writeCache } from "@/lib/clientCache";

/** 每日不同的祝福语：按"年-月-日"取模选词，保证同一天稳定，跨天自动变化 */
const DAILY_BLESSINGS = [
  "希望今天又是好心情的一天 ☀️",
  "愿你的组合稳稳向上 📈",
  "新的交易日，祝你心明眼亮 ✨",
  "投资是一场修行，今天也加油 💪",
  "落子从容，方能不被风浪带走 🌊",
  "保持耐心，时间会奖励长期主义者 ⏳",
  "市场一时喧嚣，价值终会闪光 💎",
  "今日记得喝水，少看盘多生活 🍵",
  "稳住，我们能赢 🚀",
  "愿你的回撤都很短，盈利都很长 🌱",
] as const;
function dailyBlessing(d = new Date()): string {
  const key = d.getFullYear() * 372 + (d.getMonth() + 1) * 31 + d.getDate();
  return DAILY_BLESSINGS[key % DAILY_BLESSINGS.length];
}

/**
 * 计算最近一个 A 股交易日（仅按周末规则，无法识别春节/国庆等长假）。
 * 规则：
 *   - 周六/周日 → 回退到周五
 *   - 周一-周五，且当前时间在 15:00 前 → 回退到前一交易日（昨日还没收盘）
 *   - 周一-周五，且当前时间在 15:00 后 → 当日（已收盘）
 * 返回如 "5月13日"。
 */
/** 把 YYYY-MM-DD 格式化为 "X月X日" */
function formatAsOf(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  return `${parseInt(m[2], 10)}月${parseInt(m[3], 10)}日`;
}

function lastTradingDayLabel(now = new Date()): string {
  const d = new Date(now);
  const hour = d.getHours();
  // 工作日盘前/盘中（< 15:00）→ 先回退 1 天再判断周末
  if (hour < 15) d.setDate(d.getDate() - 1);
  // 周末回退到周五
  while (d.getDay() === 0 || d.getDay() === 6) {
    d.setDate(d.getDate() - 1);
  }
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 涨红跌绿，自动加粗 */
function Pct({ v, className = "", showSign = true }: { v: number; className?: string; showSign?: boolean }) {
  const cls = v > 0 ? "up" : v < 0 ? "down" : "flat";
  return <span className={`${cls} ${className}`}>{showSign && v > 0 ? "+" : ""}{v.toFixed(2)}%</span>;
}

/** 数字 token 是否看上去像"指数点位"（4 位以上整数，可带 .xx；排除 2000-2099 年份） */
function looksLikeIndexValue(s: string): boolean {
  if (!/^\d{4,}(\.\d+)?$/.test(s)) return false;
  const n = parseInt(s, 10);
  if (n >= 2000 && n <= 2099 && !s.includes(".")) return false;
  return true;
}

// 上色规则统一放在 lib/textColor.ts，dashboard 与 portfolio 复用
// （目标/调仓/仓位/区间 等中立语境识别都在那里）

/**
 * 文本里识别若干 token 并高亮（统一规则，市场 / 持仓 / 板块 三个 tab 一致）：
 *   - 带 +/- 的涨跌幅 / 金额：直接按符号上色（涨红跌绿）
 *   - **无符号** 百分比 / 金额：先看前缀（下跌/跌幅/上涨 等中文词）决定方向
 *   - 指数点位（4 位+整数）：纯加粗，无色
 *   - **xxx**：浅蓝胶囊框（LLM 应只用于基金 / 板块名）
 */
function HighlightText({ text, noColor = false }: { text: string; noColor?: boolean }) {
  const parts: Array<{ s: string; isUp?: boolean; isDown?: boolean; chip?: boolean; bold?: boolean }> = [];
  const regex = /([+\-]?\d+(?:\.\d+)?%|\¥[+\-]?\d+(?:\.\d+)?|\*\*[^*]+\*\*|\d{4,}(?:\.\d+)?(?![-/年月]))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) parts.push({ s: text.slice(last, m.index) });
    const tok = m[0];
    // 取 token 前 14 字作为上下文（覆盖"您的月目标年化"、"您的可承受最大回撤"等长前缀）
    const before = text.slice(Math.max(0, m.index - 14), m.index);
    if (tok.startsWith("**")) {
      const inner = tok.slice(2, -2);
      // 如果 LLM 把数字 / 百分比 / 金额包裹在 ** ** 里，仍然按 涨红跌绿 上色，不渲染成蓝胶囊
      if (/^[+\-]?\d+(?:\.\d+)?%$/.test(inner)) {
        const dir = inferDirection(before, parseFloat(inner), inner);
        parts.push({ s: inner, ...dir, bold: true });
      } else if (/^\¥[+\-]?\d+(?:\.\d+)?$/.test(inner)) {
        const dir = inferDirection(before, parseFloat(inner.replace("¥", "")));
        parts.push({ s: inner, ...dir, bold: true });
      } else if (/^\d{4,}(?:\.\d+)?$/.test(inner)) {
        parts.push({ s: inner, bold: true });
      } else {
        parts.push({ s: inner, chip: true });
      }
    } else if (tok.endsWith("%")) {
      const dir = inferDirection(before, parseFloat(tok), tok);
      parts.push({ s: tok, ...dir, bold: true });
    } else if (tok.includes("¥")) {
      const dir = inferDirection(before, parseFloat(tok.replace("¥", "")), tok);
      parts.push({ s: tok, ...dir, bold: true });
    } else if (looksLikeIndexValue(tok)) {
      parts.push({ s: tok, bold: true });
    } else {
      parts.push({ s: tok });
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push({ s: text.slice(last) });
  return (
    <>
      {parts.map((p, i) => {
        if (p.isUp) return <span key={i} className={noColor ? "font-bold" : "up font-bold"}>{p.s}</span>;
        if (p.isDown) return <span key={i} className={noColor ? "font-bold" : "down font-bold"}>{p.s}</span>;
        if (p.chip) return (
          <span
            key={i}
            className="inline-block px-1.5 py-0.5 mx-0.5 rounded bg-sky-50 text-sky-700 font-semibold text-[0.92em] border border-sky-100"
          >{p.s}</span>
        );
        if (p.bold) return <span key={i} className={noColor ? "font-semibold" : "font-semibold text-slate-800"}>{p.s}</span>;
        return <span key={i}>{p.s}</span>;
      })}
    </>
  );
}

/** 自动识别 bullet 文本里的"小标题前缀"：开头是"短句:"或"短句："就把前面那段渲染成蓝色加粗小标题 */
function BulletWithLabel({ text }: { text: string }) {
  const m = text.match(/^([^：:]{2,8})[：:](.*)$/);
  if (m && m[2].trim().length > 0) {
    return (
      <>
        <span className="text-sky-700 font-bold mr-1">{m[1]}：</span>
        <HighlightText text={m[2].trim()} />
      </>
    );
  }
  return <HighlightText text={text} />;
}

/** 一段内容：emoji + 蓝色主题色加粗结论标题，下面是灰色分析段落（带小标题前缀的 bullet） */
/**
 * 简报段落渲染（market / sector / portfolio 共用）。
 * 右上角 badge：rightLabel 优先；否则用 sec.asOf 渲染日期 badge；hideAsOf=true 则一律不显示。
 */
export function HeadlineBlock({
  emoji,
  sec,
  rightLabel,
  hideAsOf,
}: {
  emoji: string;
  sec: BriefSection;
  rightLabel?: React.ReactNode;
  hideAsOf?: boolean;
}) {
  const right = rightLabel ?? (!hideAsOf && sec.asOf ? (
    <span className="text-[10.5px] text-slate-400 font-mono whitespace-nowrap" title={`该段数据截止 ${sec.asOf} 收盘`}>
      📅 {sec.asOf} 收盘
    </span>
  ) : null);
  return (
    <div className="space-y-2 mb-4 last:mb-0">
      {(sec.summary || right) && (
        <div className="flex items-start gap-2">
          {sec.summary && (
            <p className="text-[15px] font-bold text-sky-700 leading-relaxed flex gap-2 flex-1 min-w-0">
              <span className="text-base shrink-0 pt-0.5">{emoji}</span>
              <span className="flex-1"><HighlightText text={sec.summary} noColor /></span>
            </p>
          )}
          {right && <div className="shrink-0 pt-1">{right}</div>}
        </div>
      )}
      <ul className="pl-7 space-y-1.5">
        {sec.bullets.map((b: BriefBullet, i: number) => (
          <li key={i} className="text-[13px] text-slate-700 leading-relaxed flex gap-2">
            <span className="text-slate-400 shrink-0 pt-px">·</span>
            <span className="flex-1"><BulletWithLabel text={b.text} /></span>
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
    <div className="space-y-3">
      {order.filter((r) => regions[r]?.length).map((region) => (
        <div key={region}>
          <p className="text-[11px] text-slate-400 mb-2 font-medium">{region}</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {regions[region].map((idx) => (
              <div key={idx.code} className="bg-white rounded-xl border border-slate-100 p-2.5 flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 mb-0.5">
                    <span className="text-base shrink-0">{idx.flag}</span>
                    <span className="text-xs text-slate-700 font-medium truncate">{idx.name}</span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-sm font-bold text-slate-800 font-mono">{idx.current.toFixed(2)}</span>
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

/* ==== 板块主题：圆形 logo 配色 + 关键词 ==== */
const SECTOR_THEMES: Array<{ kw: string[]; emoji: string; color: string }> = [
  { kw: ["航天", "航空", "军工", "导弹", "兵器", "国防"], emoji: "✈️", color: "from-blue-500 to-indigo-600" },
  { kw: ["半导体", "芯片", "集成电路", "光学", "光刻", "封测", "存储"], emoji: "💎", color: "from-violet-500 to-purple-600" },
  { kw: ["AI", "人工智能", "机器人", "云计算", "通信", "5G", "光通信", "GPU", "算力", "数据中心"], emoji: "🤖", color: "from-cyan-500 to-blue-600" },
  { kw: ["新能源", "光伏", "电池", "锂电", "风电", "储能", "充电桩", "电力设备"], emoji: "⚡", color: "from-emerald-500 to-teal-600" },
  { kw: ["白酒", "食品", "饮料", "家电", "家居", "调味品", "啤酒", "乳品", "免税"], emoji: "🍷", color: "from-rose-500 to-pink-600" },
  { kw: ["医药", "生物", "医疗", "医疗器械", "诊断", "中药", "CXO", "创新药", "化学制药"], emoji: "💊", color: "from-fuchsia-500 to-rose-500" },
  { kw: ["银行", "保险", "证券", "金融", "券商", "信托"], emoji: "🏦", color: "from-amber-500 to-orange-600" },
  { kw: ["地产", "房产", "建筑", "建材", "水泥", "钢铁", "玻璃"], emoji: "🏗️", color: "from-stone-500 to-zinc-600" },
  { kw: ["汽车", "整车", "汽车零部件", "新能源车", "商用车"], emoji: "🚗", color: "from-red-500 to-orange-600" },
  { kw: ["煤炭", "石油", "天然气", "化工", "化纤", "塑料", "油气", "焦炭"], emoji: "🛢️", color: "from-yellow-600 to-amber-700" },
  { kw: ["农林", "牧渔", "种业", "畜牧", "养殖", "饲料"], emoji: "🌾", color: "from-lime-500 to-green-600" },
  { kw: ["旅游", "餐饮", "酒店", "传媒", "影视", "游戏", "广告", "出版"], emoji: "🎮", color: "from-pink-500 to-rose-600" },
  { kw: ["铁路", "公路", "物流", "航运", "港口", "机场"], emoji: "🚂", color: "from-sky-500 to-blue-600" },
  { kw: ["电力", "公用事业", "环保", "燃气", "水务"], emoji: "💡", color: "from-yellow-400 to-amber-500" },
  { kw: ["有色", "黄金", "白银", "铜", "铝", "锂矿", "稀土"], emoji: "🪙", color: "from-yellow-500 to-yellow-700" },
  { kw: ["纺织", "服装", "服饰", "美容", "化妆品"], emoji: "👗", color: "from-pink-400 to-fuchsia-500" },
  { kw: ["机械", "工程机械", "机床", "工业母机", "通用设备"], emoji: "⚙️", color: "from-slate-500 to-slate-700" },
  { kw: ["港股", "中概", "互联网", "电商", "QDII", "海外"], emoji: "🌏", color: "from-indigo-500 to-violet-600" },
];

function pickTheme(sectorName: string): { emoji: string; color: string; kw: string[] } {
  for (const t of SECTOR_THEMES) {
    if (t.kw.some((k) => sectorName.includes(k))) return t;
  }
  return { emoji: "📊", color: "from-slate-400 to-slate-500", kw: [] };
}

/**
 * 申万一级行业 → 基金名关键词。
 * 用于方案 B 顶层卡片"已覆盖"标记 —— 因为 SECTOR_THEMES 是按"东财概念板块"主题分的，
 * 申万一级名（如"电子"、"食品饮料"）在 SECTOR_THEMES 里命中不到，需要单独建表。
 */
const SW_L1_FUND_KEYWORDS: Record<string, string[]> = {
  "电子": ["半导体", "芯片", "集成电路", "光学", "光电", "电子", "存储", "封测", "光刻", "光通信"],
  "计算机": ["AI", "人工智能", "云计算", "软件", "信息技术", "信创", "数字经济", "GPU", "算力", "数据中心"],
  "通信": ["通信", "5G", "通信设备", "光通信"],
  "传媒": ["传媒", "游戏", "影视", "广告", "出版", "短视频"],
  "食品饮料": ["白酒", "食品", "饮料", "调味", "啤酒", "乳品", "饮品"],
  "家用电器": ["家电", "家居", "白电", "黑电"],
  "医药生物": ["医药", "医疗", "生物", "中药", "创新药", "CXO", "化学制药", "医疗器械", "生命科学"],
  "电力设备": ["新能源", "光伏", "锂电", "电池", "风电", "储能", "电力设备", "充电桩", "碳中和"],
  "国防军工": ["军工", "国防", "航天", "航空", "兵器", "船舶"],
  "银行": ["银行"],
  "非银金融": ["证券", "券商", "保险", "金融"],
  "有色金属": ["有色", "黄金", "白银", "铜", "铝", "锂矿", "稀土", "金属"],
  "煤炭": ["煤炭", "焦炭"],
  "石油石化": ["石油", "天然气", "油气", "炼化"],
  "基础化工": ["化工", "化纤", "塑料", "橡胶", "化学"],
  "钢铁": ["钢铁"],
  "建筑材料": ["建材", "水泥", "玻璃"],
  "建筑装饰": ["建筑", "工程", "装饰"],
  "汽车": ["汽车", "新能源车", "整车", "汽车零部件", "智能驾驶"],
  "机械设备": ["机械", "工程机械", "工业母机", "机床", "智能制造", "高端装备"],
  "农林牧渔": ["农林", "牧渔", "种业", "畜牧", "养殖", "饲料", "农业"],
  "公用事业": ["公用事业", "电力", "燃气", "水务"],
  "环保": ["环保", "节能"],
  "交通运输": ["铁路", "公路", "物流", "航运", "港口", "机场"],
  "房地产": ["地产", "房产", "房地产"],
  "商贸零售": ["商贸", "零售", "百货", "免税", "电商"],
  "社会服务": ["旅游", "酒店", "餐饮", "教育"],
  "纺织服饰": ["纺织", "服装", "服饰"],
  "美容护理": ["美容", "化妆品", "护理"],
  "轻工制造": ["轻工", "造纸", "家具"],
  "综合": ["综合", "均衡"],
};

/** 智能匹配：板块名 ↔ 持仓基金（综合 sector 字段 + 基金名称 + 主题关键词 + 申万一级关键词） */
function findCoveringFunds(sectorName: string, positions: FundPosition[]): FundPosition[] {
  if (!positions.length) return [];
  const theme = pickTheme(sectorName);
  // 申万一级关键词（如果当前板块是申万一级名）
  const swKw = SW_L1_FUND_KEYWORDS[sectorName] ?? [];
  return positions.filter((p) => {
    const nm = p.name ?? "";
    if (p.sector && p.sector !== "综合" && p.sector !== "暂无" &&
        (p.sector === sectorName || sectorName.includes(p.sector) || p.sector.includes(sectorName))) {
      return true;
    }
    if (nm.includes(sectorName)) return true;
    if (theme.kw.some((kw) => nm.includes(kw))) return true;
    if (swKw.some((kw) => nm.includes(kw))) return true;
    return false;
  });
}

/**
 * 基金名 / 类别 → 高级行业（兜底分类）。
 * 用于像「恒生科技」「海外互联网 ETF」「QDII 中概互联」这类 lookthrough 拉不到底层股
 * 的情况，根据基金名称里的关键词做大致 mapping。
 */
const FUND_NAME_TO_INDUSTRY: Array<{ kw: string[]; industry: string }> = [
  { kw: ["恒生科技", "中概", "互联网", "海外科技", "纳指", "纳斯达克", "标普", "中证海外科技"], industry: "TMT" },
  { kw: ["人工智能", "AI", "算力", "云计算", "数字经济", "智能", "通信", "5G"], industry: "TMT" },
  { kw: ["半导体", "芯片", "集成电路", "电子", "光学", "光电"], industry: "TMT" },
  { kw: ["传媒", "游戏", "影视"], industry: "TMT" },
  { kw: ["消费", "白酒", "食品", "饮料", "家电", "家居", "免税", "零售"], industry: "消费" },
  { kw: ["医药", "医疗", "生物", "创新药", "CXO", "中药"], industry: "医药" },
  { kw: ["新能源", "光伏", "锂电", "电池", "风电", "储能", "电力设备", "碳中和"], industry: "新能源设备" },
  { kw: ["军工", "国防", "航天", "航空", "兵器"], industry: "高端制造" },
  { kw: ["机械", "工程机械", "工业母机", "高端装备", "智能制造"], industry: "高端制造" },
  { kw: ["汽车", "新能源车", "智能驾驶"], industry: "汽车产业链" },
  { kw: ["银行"], industry: "银行" },
  { kw: ["证券", "券商", "保险", "金融"], industry: "非银金融" },
  { kw: ["有色", "黄金", "金属", "稀土", "锂矿"], industry: "周期资源" },
  { kw: ["煤炭", "石油", "化工", "油气"], industry: "周期资源" },
  { kw: ["地产", "房地产", "建材", "钢铁", "水泥"], industry: "地产链" },
  { kw: ["公用事业", "电力", "环保"], industry: "公用事业" },
  { kw: ["农业", "农林", "牧渔", "种业"], industry: "农林牧渔" },
  { kw: ["旅游", "酒店", "餐饮", "教育"], industry: "社会服务" },
  { kw: ["红利", "价值", "蓝筹", "300", "沪深300", "上证50"], industry: "宽基/红利" },
  { kw: ["创业板", "科创", "500", "1000", "2000"], industry: "宽基/中小盘" },
];

function inferIndustryFromName(name: string): string | null {
  if (!name) return null;
  for (const m of FUND_NAME_TO_INDUSTRY) {
    if (m.kw.some((k) => name.includes(k))) return m.industry;
  }
  return null;
}

/** L2 / 高级行业 → 主题（emoji + 颜色 + 展示名）。L2 颗粒度更接近用户认知。 */
const INDUSTRY_TO_THEME: Record<string, { emoji: string; color: string; label: string }> = {
  // L2 颗粒度（来自 lookthrough.perFundFine）
  "半导体":           { emoji: "💎", color: "from-violet-500 to-purple-600", label: "半导体" },
  "通信":             { emoji: "📡", color: "from-cyan-500 to-blue-600",     label: "通信" },
  "人工智能/软件":     { emoji: "🤖", color: "from-cyan-500 to-blue-600",     label: "人工智能" },
  "传媒":             { emoji: "🎬", color: "from-pink-500 to-rose-600",     label: "传媒" },
  "白酒/食品饮料":     { emoji: "🍷", color: "from-rose-500 to-pink-600",     label: "白酒食品" },
  "家电家居":         { emoji: "🛋️", color: "from-rose-400 to-pink-500",     label: "家电家居" },
  "纺织美容":         { emoji: "👗", color: "from-pink-400 to-fuchsia-500",  label: "纺织美容" },
  "商贸零售":         { emoji: "🛍️", color: "from-orange-400 to-rose-500",   label: "商贸零售" },
  "锂电池":           { emoji: "🔋", color: "from-emerald-500 to-teal-600",  label: "锂电池" },
  "光伏":             { emoji: "☀️", color: "from-amber-400 to-orange-500",  label: "光伏" },
  "风电":             { emoji: "🌬️", color: "from-sky-400 to-cyan-500",      label: "风电" },
  "电力设备":         { emoji: "⚡", color: "from-emerald-500 to-teal-600",  label: "电力设备" },
  "军工":             { emoji: "✈️", color: "from-blue-500 to-indigo-600",   label: "军工" },
  "机械设备":         { emoji: "⚙️", color: "from-slate-500 to-slate-700",   label: "机械设备" },
  "创新药":           { emoji: "💊", color: "from-fuchsia-500 to-rose-500",  label: "创新药" },
  "医疗器械":         { emoji: "🩺", color: "from-fuchsia-400 to-rose-400",  label: "医疗器械" },
  "中药":             { emoji: "🌿", color: "from-emerald-400 to-green-600", label: "中药" },
  "生物医药":         { emoji: "🧬", color: "from-fuchsia-500 to-rose-500",  label: "生物医药" },
  "医药":             { emoji: "💊", color: "from-fuchsia-500 to-rose-500",  label: "医药" },
  "银行":             { emoji: "🏦", color: "from-amber-500 to-orange-600", label: "银行" },
  "证券":             { emoji: "📊", color: "from-amber-500 to-orange-600", label: "证券" },
  "保险":             { emoji: "🛡️", color: "from-amber-500 to-orange-600", label: "保险" },
  "煤炭":             { emoji: "⛏️", color: "from-yellow-700 to-amber-800", label: "煤炭" },
  "石油石化":         { emoji: "🛢️", color: "from-yellow-600 to-amber-700", label: "石油石化" },
  "有色金属":         { emoji: "🪙", color: "from-yellow-500 to-yellow-700", label: "有色金属" },
  "钢铁":             { emoji: "🏗️", color: "from-stone-500 to-zinc-600",   label: "钢铁" },
  "基础化工":         { emoji: "🧪", color: "from-yellow-600 to-amber-600", label: "基础化工" },
  "房地产":           { emoji: "🏘️", color: "from-stone-500 to-zinc-600",   label: "房地产" },
  "建材":             { emoji: "🧱", color: "from-stone-500 to-zinc-600",   label: "建材" },
  "建筑":             { emoji: "🏗️", color: "from-stone-500 to-zinc-600",   label: "建筑" },
  "新能源车":         { emoji: "🚗", color: "from-red-500 to-orange-600",   label: "新能源车" },
  "汽车":             { emoji: "🚗", color: "from-red-500 to-orange-600",   label: "汽车" },
  "农林牧渔":         { emoji: "🌾", color: "from-lime-500 to-green-600",   label: "农林牧渔" },
  "电力":             { emoji: "💡", color: "from-yellow-400 to-amber-500", label: "电力" },
  "公用事业":         { emoji: "🚰", color: "from-sky-400 to-blue-500",     label: "公用事业" },
  "环保":             { emoji: "🌱", color: "from-lime-500 to-green-600",   label: "环保" },
  "交通运输":         { emoji: "🚂", color: "from-sky-500 to-blue-600",     label: "交通运输" },
  "社会服务":         { emoji: "🎮", color: "from-pink-500 to-rose-600",    label: "社会服务" },
  // 高级行业兜底（万一只有 perFund 数据）
  "TMT":             { emoji: "💎", color: "from-violet-500 to-purple-600", label: "科技 TMT" },
  "消费":             { emoji: "🍷", color: "from-rose-500 to-pink-600",     label: "消费" },
  "新能源设备":       { emoji: "⚡", color: "from-emerald-500 to-teal-600",  label: "新能源" },
  "高端制造":         { emoji: "✈️", color: "from-blue-500 to-indigo-600",   label: "高端制造" },
  "汽车产业链":       { emoji: "🚗", color: "from-red-500 to-orange-600",   label: "汽车" },
  "非银金融":         { emoji: "🏦", color: "from-amber-500 to-orange-600", label: "非银金融" },
  "周期资源":         { emoji: "🛢️", color: "from-yellow-600 to-amber-700", label: "周期资源" },
  "地产链":           { emoji: "🏗️", color: "from-stone-500 to-zinc-600",   label: "地产链" },
  // 兜底（基金名推断分类）
  "宽基/红利":         { emoji: "🏛️", color: "from-slate-500 to-slate-700",  label: "宽基红利" },
  "宽基/中小盘":       { emoji: "📊", color: "from-slate-400 to-slate-600",  label: "中小盘" },
  // 穿透失败兜底（无底层股，整只基金权重计入板块）
  "科创板":           { emoji: "🚀", color: "from-orange-500 to-red-600",   label: "科创板" },
  "北交所":           { emoji: "🏔️", color: "from-amber-500 to-orange-600", label: "北交所" },
  "港股科技":         { emoji: "🌐", color: "from-indigo-500 to-violet-600", label: "港股科技" },
  "海外互联网":       { emoji: "🌏", color: "from-indigo-500 to-violet-600", label: "海外互联网" },
  "美股科技":         { emoji: "🇺🇸", color: "from-blue-500 to-indigo-600",  label: "美股科技" },
  "港股宽基":         { emoji: "🇭🇰", color: "from-rose-500 to-pink-600",    label: "港股宽基" },
  "宽基/大盘":         { emoji: "🏛️", color: "from-slate-500 to-slate-700", label: "大盘宽基" },
  "红利/价值":         { emoji: "💰", color: "from-amber-500 to-yellow-600", label: "红利价值" },
};

interface ChipItem { key: string; label: string; emoji: string; color: string; weight?: number }

/**
 * 给一只基金推断它覆盖的板块（chips）。
 * 优先级：
 *   1) lookthrough.perFundFine（L2 颗粒度，如 半导体 / 通信 / 人工智能 / 创新药）—— 最贴近用户认知
 *   2) lookthrough.perFund（高级行业，TMT / 消费）—— 数据不全时兜底
 *   3) 基金名关键词推断（恒生科技 → 人工智能/软件 + 半导体）
 *   4) p.sector 字段（最次）
 * 同一主题只保留一个 chip；按权重降序。
 */
function deriveCoveredSectorsForFund(
  p: FundPosition,
  enriched: EnrichedSector[],
  perFundIndustries?: Array<{ industry: string; weight: number }>,
  perFundFineIndustries?: Array<{ industry: string; weight: number }>,
): ChipItem[] {
  void enriched;
  const seen = new Set<string>();
  const out: ChipItem[] = [];

  const pushChip = (industry: string, weight?: number) => {
    const theme = INDUSTRY_TO_THEME[industry];
    const key = theme ? theme.label : industry;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      key,
      label: theme?.label ?? industry,
      emoji: theme?.emoji ?? "📊",
      color: theme?.color ?? "from-slate-400 to-slate-500",
      weight,
    });
  };

  // 1) L2 细分行业（最优）
  if (perFundFineIndustries && perFundFineIndustries.length > 0) {
    for (const it of perFundFineIndustries) {
      pushChip(it.industry, it.weight);
      if (out.length >= 4) return out;
    }
  }

  // 2) 高级行业兜底（穿透不到 L2 时）
  if (out.length === 0 && perFundIndustries && perFundIndustries.length > 0) {
    for (const it of perFundIndustries) {
      pushChip(it.industry, it.weight);
      if (out.length >= 4) return out;
    }
  }

  // 3) 兜底：按基金名关键词
  if (out.length === 0) {
    const inferred = inferIndustryFromName(p.name);
    if (inferred) pushChip(inferred);
  }

  // 4) 兜底：用户填的 sector 字段（如果不是"综合"）
  if (out.length === 0 && p.sector && p.sector !== "综合" && p.sector !== "暂无") {
    pushChip(p.sector);
  }

  return out;
}

/* ==== 4 级温度 ==== */
const TEMP_BADGE: Record<Temperature, { bg: string; text: string; label: string }> = {
  "极热": { bg: "bg-red-100",     text: "text-red-700",     label: "🔴 极热" },
  "过热": { bg: "bg-orange-100",  text: "text-orange-700",  label: "🟠 过热" },
  "中性": { bg: "bg-emerald-100", text: "text-emerald-700", label: "🟢 中性" },
  "冷":   { bg: "bg-sky-100",     text: "text-sky-700",     label: "🔵 冷" },
};

function pctileLabel(pePctile?: number, peTtm?: number): { text: string; color: string } {
  if (pePctile !== undefined) {
    if (pePctile >= 0.7) return { text: "历史高位", color: "text-red-600" };
    if (pePctile >= 0.3) return { text: "历史中位", color: "text-slate-700" };
    return { text: "历史低位", color: "text-emerald-600" };
  }
  if (peTtm !== undefined && peTtm > 0) {
    if (peTtm > 50) return { text: "历史高位", color: "text-red-600" };
    if (peTtm > 18) return { text: "历史中位", color: "text-slate-700" };
    return { text: "历史低位", color: "text-emerald-600" };
  }
  return { text: "—", color: "text-slate-300" };
}

function inflowLabel(n?: number): { text: string; color: string } {
  if (n === undefined || !Number.isFinite(n)) return { text: "—", color: "text-slate-300" };
  const yi = n / 1e8;
  const sign = yi > 0 ? "+" : "";
  return { text: `${sign}${yi.toFixed(1)}亿`, color: yi > 0 ? "text-red-600" : yi < 0 ? "text-emerald-600" : "text-slate-600" };
}

function extractActionable(advice: string): string | null {
  if (!advice) return null;
  // 减仓 / 兑现 类
  if (/清仓|大幅减仓|减仓|赎回|兑现|卖出/.test(advice)) return advice.replace(/^[🔴🟠🟡🟢🔵🟦⚠️]\s*/, "");
  // 加仓 / 建仓 类
  if (/加仓|买入|可关注追入|分批建仓|分批埋伏|追入时机|建仓|补仓/.test(advice)) return advice.replace(/^[🔴🟠🟡🟢🔵🟦⚠️]\s*/, "");
  // 观望（但有方向）
  if (/观察资金|周线拐点|拐点确认/.test(advice)) return advice.replace(/^[🔴🟠🟡🟢🔵🟦⚠️]\s*/, "");
  return null;
}

function SectorRow({
  s,
  positions,
  selected,
  onToggle,
}: {
  s: EnrichedSector;
  positions: FundPosition[];
  selected: boolean;
  onToggle: () => void;
}) {
  const theme = pickTheme(s.name);
  const tBadge = TEMP_BADGE[s.temperature];
  const peP = pctileLabel(s.pePctile, s.peTtm);
  const inflow = inflowLabel(s.netInflow5d);
  const actionable = extractActionable(s.advice);

  // 总是先匹配一遍持仓，用于"已覆盖" highlight
  const coveringFunds = findCoveringFunds(s.name, positions);
  const covered = coveringFunds.length > 0;
  // 只有中性/冷温度才显示"未覆盖"chip（埋伏机会场景）
  const showUncoveredChip = !covered && (s.temperature === "中性" || s.temperature === "冷");

  // 未覆盖但属于"冷 + 低估"的板块 → 浅绿色底色（埋伏机会）
  const isUndervaluedOpportunity = !covered && s.temperature === "冷";

  // 不同状态的背景：选中态 > 已覆盖 > 低估机会 > 默认
  let bgCls = "bg-white border-slate-100 hover:shadow-sm hover:border-slate-200";
  if (selected) bgCls = "bg-sky-100 border-sky-400 shadow-sm";
  else if (covered) bgCls = "bg-sky-50/70 border-sky-200 hover:shadow-sm";
  else if (isUndervaluedOpportunity) bgCls = "bg-emerald-50/60 border-emerald-200 hover:shadow-sm";

  return (
    <div
      onClick={onToggle}
      className={`rounded-2xl border px-3.5 py-3 cursor-pointer transition-all ${bgCls}`}
    >
      <div className="flex items-center gap-3">
        <div className={`w-9 h-9 rounded-xl bg-gradient-to-br ${theme.color} flex items-center justify-center text-base shrink-0 shadow-sm`}>
          <span>{theme.emoji}</span>
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5 flex-wrap">
            <h4 className="text-[15px] font-bold text-slate-800 truncate">{s.name}</h4>
            <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${tBadge.bg} ${tBadge.text} shrink-0`}>
              {tBadge.label}
            </span>
            {covered && (
              <span
                className="text-[10px] font-medium px-1.5 py-0.5 rounded-full shrink-0 cursor-help bg-indigo-100 text-indigo-700 border border-indigo-200"
                title={`已覆盖 ${coveringFunds.length} 只基金：\n${coveringFunds.map((f) => `· ${f.name}（${f.code}）`).join("\n")}`}
              >
                ✓ 已覆盖 {coveringFunds.length}
              </span>
            )}
            {showUncoveredChip && (
              <span
                className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full shrink-0 cursor-help ${
                  isUndervaluedOpportunity
                    ? "bg-emerald-100 text-emerald-700 border border-emerald-200"
                    : "bg-slate-50 text-slate-400 border border-slate-200"
                }`}
                title={isUndervaluedOpportunity
                  ? "估值偏低 + 您未覆盖：可作为埋伏方向"
                  : "您的持仓中暂无该板块基金"}
              >
                {isUndervaluedOpportunity ? "💡 未覆盖" : "未覆盖"}
              </span>
            )}
          </div>
          <div className="flex gap-3 items-center text-[11px] text-slate-400">
            <span>日 <Pct v={s.changePct} className="text-[11px]" /></span>
            {s.weekChangePct !== undefined && <span>周 <Pct v={s.weekChangePct} className="text-[11px]" /></span>}
          </div>
        </div>
        <div className="w-28 h-10 shrink-0">
          {s.trend && s.trend.length > 1
            ? <Sparkline data={s.trend} height={40} />
            : <div className="text-[10px] text-slate-300 text-right pt-3">月线缺失</div>}
        </div>
      </div>

      <div className="mt-2.5 grid grid-cols-4 gap-1.5 text-[11px]">
        <div className="bg-slate-50 rounded-lg px-2 py-1.5">
          <div className="text-slate-400 text-[10px]">PE-TTM</div>
          <div className="font-semibold text-slate-700 font-mono">{s.peTtm !== undefined ? s.peTtm.toFixed(1) : "—"}</div>
        </div>
        <div className="bg-slate-50 rounded-lg px-2 py-1.5">
          <div className="text-slate-400 text-[10px]">PB</div>
          <div className="font-semibold text-slate-700 font-mono">{s.pb !== undefined ? s.pb.toFixed(2) : "—"}</div>
        </div>
        <div className="bg-slate-50 rounded-lg px-2 py-1.5">
          <div className="text-slate-400 text-[10px]">历史分位</div>
          <div className={`font-semibold ${peP.color}`}>{peP.text}</div>
        </div>
        <div className="bg-slate-50 rounded-lg px-2 py-1.5">
          <div className="text-slate-400 text-[10px]">近5日资金</div>
          <div className={`font-semibold ${inflow.color} font-mono`}>{inflow.text}</div>
        </div>
      </div>

      {/* 一句话建议只展示给两类板块：
            ① covered = 用户已覆盖（给减仓/维持建议）
            ② isUndervaluedOpportunity = 未覆盖 + 冷 + 低估（给"建议补充覆盖"建议）
          其他板块（中性 + 未覆盖 / 过热 + 未覆盖）不展示，避免噪声。 */}
      {actionable && (covered || isUndervaluedOpportunity) && (
        <p className="mt-2 text-[12px] text-slate-600 leading-relaxed pl-0.5">
          <span className="text-slate-400 mr-1">
            {covered ? "建议（已覆盖）：" : "建议（可补充）："}
          </span>
          {actionable}
        </p>
      )}
    </div>
  );
}

/* ==== 持仓诊断三张体检卡（从 portfolio 页迁过来）==== */
const RISK_DOT: Record<string, string> = { low: "bg-sky-500", medium: "bg-amber-500", high: "bg-red-500" };
const RISK_LABEL: Record<string, string> = { low: "低风险", medium: "中风险", high: "高风险" };

/** 资产组合：用持仓清单替换原"持仓集中度"的柱状图，覆盖板块以 chip 形式展示 */
export function AssetCompositionCard({
  diagnosis,
  positions,
  enriched,
  perFund,
  perFundFine,
}: {
  diagnosis: PortfolioDiagnosis;
  positions: FundPosition[];
  enriched: EnrichedSector[];
  perFund: Record<string, Array<{ industry: string; weight: number }>>;
  perFundFine: Record<string, Array<{ industry: string; weight: number }>>;
}) {
  const totalValue = diagnosis.summary.totalValue || 1;
  const sorted = [...positions].sort((a, b) => b.shares * b.currentNav - a.shares * a.currentNav);
  const d = diagnosis.concentration;

  return (
    <div className="card">
      <div className="flex items-start justify-between mb-1 gap-3">
        <div className="min-w-0 flex-1">
          <h4 className="font-semibold text-slate-800 text-sm">资产组合</h4>
          <p className="text-[11px] text-slate-400 mt-0.5">结合基金公开资料和 AI 进行大致分类</p>
        </div>
        {/* 同一行：左 低风险（risk dot + label），右 Top1 / Top3 上下堆叠 */}
        <div className="flex items-center gap-3 shrink-0">
          <span className="flex items-center gap-1.5 text-[11px]">
            <span className={`w-1.5 h-1.5 rounded-full ${RISK_DOT[d.level]}`} />
            <span className="text-slate-600 font-medium">{RISK_LABEL[d.level]}</span>
          </span>
          <div className="flex flex-col gap-0.5 items-end">
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-50 text-slate-600">
              Top1 <span className="font-semibold font-mono text-slate-800">{d.top1Pct}%</span>
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-50 text-slate-600">
              Top3 <span className="font-semibold font-mono text-slate-800">{d.top3Pct}%</span>
            </span>
          </div>
        </div>
      </div>
      <div className="mb-2" />

      {sorted.length === 0 ? (
        <p className="text-xs text-slate-400 text-center py-6">暂无持仓</p>
      ) : (
        <div className="-mx-1">
          <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1.6fr)_minmax(0,0.7fr)_minmax(0,0.9fr)] items-center gap-x-3 text-[10px] font-medium text-slate-400 px-1 pb-1.5 border-b border-slate-100">
            <span>名称</span>
            <span>覆盖板块</span>
            <span className="text-right">资产份额</span>
            <span className="text-right">收益金额 / 收益率</span>
          </div>
          <div className="divide-y divide-slate-50">
            {sorted.map((p) => {
              const value = p.shares * p.currentNav;
              const share = (value / totalValue) * 100;
              const profit = (p.currentNav - p.costPrice) * p.shares;
              const ret = ((p.currentNav - p.costPrice) / p.costPrice) * 100;
              const chips = deriveCoveredSectorsForFund(p, enriched, perFund[p.code], perFundFine[p.code]);
              return (
                <div key={p.id} className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1.6fr)_minmax(0,0.7fr)_minmax(0,0.9fr)] items-center gap-x-3 px-1 py-2">
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-slate-800 truncate" title={p.name}>{p.name}</p>
                    <p className="text-[10px] text-slate-400 font-mono">{p.code}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {chips.length > 0 ? chips.map((c) => (
                      <span
                        key={c.key}
                        className={`text-[10px] px-1.5 py-0.5 rounded bg-gradient-to-br ${c.color} text-white font-medium`}
                        title={c.weight !== undefined ? `${c.label}（占基金净值 ${c.weight.toFixed(1)}%）` : c.label}
                      >
                        {c.emoji} {c.label}
                      </span>
                    )) : (
                      <span className="text-[10px] text-slate-400">综合 / 未穿透</span>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="text-[13px] font-semibold text-slate-700 font-mono">{share.toFixed(1)}%</p>
                    <p className="text-[10px] text-slate-400 font-mono">¥{value.toFixed(0)}</p>
                  </div>
                  <div className="text-right">
                    <p className={`text-[13px] font-semibold font-mono ${profit >= 0 ? "up" : "down"}`}>
                      {profit >= 0 ? "+" : ""}¥{profit.toFixed(0)}
                    </p>
                    <p className={`text-[10px] font-mono ${ret >= 0 ? "up" : "down"}`}>
                      {ret >= 0 ? "+" : ""}{ret.toFixed(2)}%
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function IndustryDistributionCard({
  data,
  loading,
  etfOverlapNote,
}: {
  data: PortfolioLookthrough | null;
  loading: boolean;
  etfOverlapNote?: string;
}) {
  // 优先用 L2 细分；缺失时降级到高级行业
  const items = data?.fineIndustryItems?.length ? data.fineIndustryItems : data?.industryItems ?? [];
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
        <p className="text-[11px] text-slate-400 flex items-center gap-1.5"><Loader2 size={11} className="animate-spin" />穿透分析中...</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-slate-500">未能穿透到底层持仓（可能是货币/债券/新基金，或接口暂时不可用）。</p>
      ) : (
        <>
          <p className="text-[11px] text-slate-500 mb-2.5">
            穿透覆盖 <span className="font-semibold text-slate-700 font-mono">{coverage.toFixed(1)}%</span>，按"基金权重 × 个股权重"折算汇总。
          </p>
          <div className="space-y-2">
            {items.slice(0, 8).map((s, i) => (
              <div key={s.name} className="flex items-center gap-2.5">
                <span className="w-4 text-[10px] font-mono text-slate-400 shrink-0 text-right">{i + 1}</span>
                <span className="text-[13px] text-slate-700 w-24 truncate shrink-0" title={s.sampleFunds.join("；")}>{s.name}</span>
                <div className="flex-1 h-2.5 bg-slate-100 rounded-full overflow-hidden">
                  {/*
                    柱状图按"权重 / 1.5 倍最大权重"映射，最大那根也只占容器 ~67% 宽度，
                    视觉上避免最大那根铺满整行的拥挤感。
                  */}
                  <div className="h-full bg-sky-500 rounded-full" style={{ width: `${Math.min((s.weight / Math.max(maxWeight * 1.5, 0.01)) * 100, 100)}%` }} />
                </div>
                <span className="text-[12px] text-slate-700 w-14 text-right shrink-0 font-semibold font-mono">{s.weight.toFixed(2)}%</span>
                <span className="text-[10px] text-slate-400 w-8 text-right shrink-0">×{s.sourceCount}</span>
              </div>
            ))}
          </div>
          {etfOverlapNote && (
            <p className="text-[11px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1.5 mt-2">⚠ {etfOverlapNote}</p>
          )}
        </>
      )}
    </div>
  );
}

export function TopCompaniesCard({
  data,
  loading,
}: {
  data: PortfolioLookthrough | null;
  loading: boolean;
}) {
  const items: LookthroughItem[] = data?.topStockItems ?? [];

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
          <div className="grid grid-cols-[1.25rem_minmax(0,1fr)_4.5rem_3.5rem_2rem] items-center gap-x-2 text-[10px] font-medium text-slate-400 mb-1.5 px-0.5">
            <span className="text-right">#</span>
            <span>公司</span>
            <span>所属行业</span>
            <span className="text-right">折算权重</span>
            <span className="text-right">基金</span>
          </div>
          <div className="space-y-1.5">
            {items.slice(0, 10).map((s, i) => (
              <div key={s.name} className="grid grid-cols-[1.25rem_minmax(0,1fr)_4.5rem_3.5rem_2rem] items-center gap-x-2">
                <span className="text-[10px] font-mono text-slate-400 text-right">{i + 1}</span>
                <span className="text-[13px] text-slate-800 font-medium truncate" title={s.sampleFunds.join("；")}>{s.name}</span>
                <span className={`text-[12px] truncate ${s.industryName ? "text-slate-600" : "text-slate-300"}`}>
                  {s.industryName ?? "—"}
                </span>
                <span className="text-[12px] text-slate-700 text-right font-semibold font-mono">{s.weight.toFixed(2)}%</span>
                <span className="text-[10px] text-slate-400 text-right">×{s.sourceCount}</span>
              </div>
            ))}
          </div>
          {data?.reportDates && data.reportDates.length > 0 && (
            <p className="text-[10px] text-slate-400 mt-2">数据截止：{data.reportDates[0]}</p>
          )}
        </>
      )}
    </div>
  );
}

interface MarketSnapshot {
  indices: ExtendedMarketIndex[];
  source: "eastmoney" | "mock";
  fetchedAt: string;
  regions?: string[];
}

interface EnrichedResp {
  fetchedAt: string;
  sectors: EnrichedSector[];           // 东财细板块（用于"用户已覆盖细板块"小段）
  swL1Sectors?: EnrichedSector[];      // 申万一级 31 个标准行业（顶层主展示）
  swL1AsOf?: string;
  warnings?: string[];
}

type BriefTab = "market" | "sector";

export default function Dashboard() {
  // useState 用 lazy initializer 同步从 localStorage 读历史数据 —— 路由切回 dashboard 时
  // 第一次渲染就有内容，不再出现空白闪烁。fetch 回来后静默替换。
  const [profile, setProfile] = useState<UserProfile | null>(() => readCache<UserProfile>("profile"));
  const [positions, setPositions] = useState<FundPosition[]>(() => readCache<FundPosition[]>("positions") ?? []);
  const [market, setMarket] = useState<MarketSnapshot | null>(() => readCache<MarketSnapshot>("market"));
  const [enriched, setEnriched] = useState<EnrichedResp | null>(() => readCache<EnrichedResp>("enriched"));
  const [enrichedLoading, setEnrichedLoading] = useState(false);
  const [diagnosis, setDiagnosis] = useState<PortfolioDiagnosis | null>(() => readCache<PortfolioDiagnosis>("diagnosis"));
  const [lookthrough, setLookthrough] = useState<PortfolioLookthrough | null>(() => readCache<PortfolioLookthrough>("lookthrough"));
  const [lookthroughLoading, setLookthroughLoading] = useState(false);
  const [brief, setBrief] = useState<DailyBrief | null>(() => readCache<DailyBrief>("brief"));
  const [generatingBrief, setGeneratingBrief] = useState(false);
  const [activeTab, setActiveTab] = useState<BriefTab>("market");
  const [selectedSectorCode, setSelectedSectorCode] = useState<string | null>(null);
  const [sectorSubTab, setSectorSubTab] = useState<"related" | "warning" | "ambush" | "themesHot">("related");

  // 各 fetch 独立触发并独立 setState —— 慢的 API（market/brief）不会拖累快的（profile/positions）。
  // 每次成功后写回 localStorage，下次进页面 lazy init 就能秒开。
  const load = useCallback(() => {
    const opts: RequestInit = { cache: "no-store" };

    fetch("/api/profile", opts).then((r) => r.json()).then((j: UserProfile) => {
      setProfile(j);
      writeCache("profile", j);
    }).catch(() => undefined);

    fetch("/api/positions", opts).then((r) => r.json()).then((j) => {
      const arr: FundPosition[] = Array.isArray(j) ? j : [];
      setPositions(arr);
      writeCache("positions", arr);
    }).catch(() => undefined);

    fetch("/api/market", opts).then((r) => r.json()).then((j: MarketSnapshot) => {
      setMarket(j);
      writeCache("market", j);
    }).catch(() => undefined);

    // 简报：GET 读 KV 缓存（毫秒级）；首次用户无简报时兜底 POST 现场生成。
    // 顶部"刷新"按钮走 generateBrief() 强制 POST 重生成。
    fetch("/api/brief").then((r) => r.json()).then(async (b: DailyBrief | null) => {
      if (b?.sections) {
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

    fetch("/api/diagnosis", opts).then((r) => r.json()).then((j: PortfolioDiagnosis | null) => {
      if (j) {
        setDiagnosis(j);
        writeCache("diagnosis", j);
      }
    }).catch(() => undefined);
  }, []);

  const loadEnriched = useCallback(async () => {
    // 有缓存时不显示 loading，避免覆盖已展示的旧数据
    if (!readCache<EnrichedResp>("enriched")) setEnrichedLoading(true);
    try {
      const r = await fetch("/api/sectors/enriched", { cache: "no-store" });
      const j: EnrichedResp = await r.json();
      setEnriched(j);
      writeCache("enriched", j);
    } finally {
      setEnrichedLoading(false);
    }
  }, []);

  const loadLookthrough = useCallback(async () => {
    if (!readCache<PortfolioLookthrough>("lookthrough")) setLookthroughLoading(true);
    try {
      const r = await fetch("/api/lookthrough", { cache: "no-store" });
      const j: PortfolioLookthrough = await r.json();
      setLookthrough(j);
      writeCache("lookthrough", j);
    } catch { /* swallow */ }
    finally { setLookthroughLoading(false); }
  }, []);

  useEffect(() => {
    load();
    loadEnriched();
    fetch("/api/kol/fetch?source=all", { cache: "no-store" }).catch(() => undefined);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 「持仓诊断」已迁移到「持仓」页，dashboard 不再需要拉穿透数据

  async function generateBrief() {
    setGeneratingBrief(true);
    try {
      const r = await fetch("/api/brief", { method: "POST" });
      const b: DailyBrief | null = await r.json();
      if (b?.sections) {
        setBrief(b);
        writeCache("brief", b);
      }
    } finally {
      setGeneratingBrief(false);
    }
  }

  // 板块分析：申万一级 31 个，按涨跌幅降序展示
  // 已覆盖/未覆盖颜色标注由 SectorRow 内部根据 findCoveringFunds 自动处理
  const swL1Sorted = (enriched?.swL1Sectors ?? []).slice().sort((a, b) => b.changePct - a.changePct);

  /** 三层行业池：与你相关 / 风险警惕 / 低估修复 / 全市场热门 */
  const sectorPool = useMemo(() => {
    const swL1 = enriched?.swL1Sectors ?? [];
    const concepts = enriched?.sectors ?? [];
    return classifySectorPool(swL1, concepts, {
      isCovered: (name) => findCoveringFunds(name, positions).length > 0,
    });
  }, [enriched, positions]);

  const sectorSubTabs = useMemo(() => [
    { key: "related" as const, label: "与你相关", count: sectorPool.related.length, emoji: "🎯",
      empty: positions.length === 0 ? "暂无持仓，先去录入基金" : "您持仓覆盖的板块暂未识别（试试更新基金 sector 字段）" },
    { key: "warning" as const, label: "风险警惕", count: sectorPool.warning.length, emoji: "⚠️",
      empty: "您当前覆盖的板块未出现明显过热信号" },
    { key: "ambush" as const, label: "低估修复", count: sectorPool.ambush.length, emoji: "💡",
      empty: "暂无明显低估的未覆盖板块" },
    { key: "themesHot" as const, label: "全市场热门", count: sectorPool.themesHot.length, emoji: "🔥",
      empty: "暂无显著主题板块" },
  ], [sectorPool, positions.length]);

  const currentSectorList: EnrichedSector[] = sectorPool[sectorSubTab] ?? [];

  const sections = brief?.sections;

  // 简报 tabs：市场简评（今日盘中）+ 板块分析（T 收盘）
  // 「持仓诊断」已移至「持仓」页面作为"资产组合" tab
  const tabs: Array<{ key: BriefTab; label: string; emoji: string }> = [
    { key: "market", label: "市场简评", emoji: "🌐" },
    { key: "sector", label: "板块分析", emoji: "📊" },
  ];

  return (
    <div className="p-4 md:p-6 max-w-4xl mx-auto space-y-4">
      <div className="flex items-center justify-between pt-2">
        <div>
          <h1 className="text-xl font-bold text-slate-800">hi，{profile?.name || "朋友"} 🌱</h1>
          <p className="text-sm text-slate-400">
            {new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" })} · {dailyBlessing()}
          </p>
        </div>
        <button onClick={load} className="p-2 rounded-xl hover:bg-slate-100 transition-colors" title="刷新">
          <RefreshCw size={18} className="text-slate-400" />
        </button>
      </div>

      <div className="card border-sky-100">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center">
              <Sparkles size={16} className="text-white" />
            </div>
            <div>
              <h3 className="font-semibold text-slate-800">AI 每日简报</h3>
              {brief?.generatedAt && (
                <p className="text-[11px] text-slate-400 flex items-center gap-1.5 flex-wrap">
                  <span className="text-slate-400">生成于 {new Date(brief.generatedAt).toLocaleString("zh-CN", { hour12: false })}</span>
                  {brief.dataSource?.market && (
                    <span className={`source-badge ${brief.dataSource.market === "eastmoney" ? "source-real" : "source-mock"}`}>
                      {brief.dataSource.market === "eastmoney" ? "实盘" : "模拟"}
                    </span>
                  )}
                </p>
              )}
            </div>
          </div>
          <button onClick={generateBrief} disabled={generatingBrief} className="flex items-center gap-1.5 text-xs btn-primary disabled:opacity-60">
            <RefreshCw size={12} className={generatingBrief ? "animate-spin" : ""} />
            {generatingBrief ? "生成中..." : sections ? "刷新" : "生成简报"}
          </button>
        </div>

        {/* 顶部和 tab 之间留一行半呼吸，但不让 tabs 远离头部 */}
        <div className="h-6" aria-hidden />

        {/* Tab strip：选中态浅蓝底胶囊；下方一条浅主题色分隔线作为视觉区分。
             右侧灰色小字注明数据口径——三个 tab 的结论摘要都基于 T-1 收盘数据 */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 -mx-0.5 overflow-x-auto">
            {tabs.map((t) => (
              <button
                key={t.key}
                onClick={() => setActiveTab(t.key)}
                className={`flex items-center gap-1 px-3 py-1.5 text-sm font-medium rounded-full transition-colors whitespace-nowrap ${
                  activeTab === t.key
                    ? "bg-sky-100 text-sky-700"
                    : "text-slate-500 hover:text-slate-700 hover:bg-slate-50"
                }`}
              >
                <span className="text-base">{t.emoji}</span>
                <span>{t.label}</span>
              </button>
            ))}
          </div>
          {activeTab === "market" ? (
            market ? (
              <span className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
                <span className="text-[11px] font-medium text-slate-500">大盘指数</span>
                <span className={`source-badge ${market.source === "eastmoney" ? "source-real" : "source-mock"}`}>
                  {market.source === "eastmoney" ? "东财实时" : "模拟数据"}
                </span>
              </span>
            ) : null
          ) : (
            <span className="text-[10.5px] text-slate-400 font-mono shrink-0 whitespace-nowrap">
              📅 {enriched?.swL1AsOf ? formatAsOf(enriched.swL1AsOf) : lastTradingDayLabel()} 收盘
            </span>
          )}
        </div>
        <div className="h-px bg-sky-100 mt-2 mb-4" aria-hidden />

        {sections ? (
          <div className="space-y-4">
            {activeTab === "market" && (
              <>
                <HeadlineBlock emoji="🤔" sec={sections.market} hideAsOf />
                {market && (
                  <div className="pt-3 border-t border-dashed border-slate-200">
                    <GroupedIndices indices={market.indices} />
                  </div>
                )}
              </>
            )}

            {activeTab === "sector" && (
              <>
                <HeadlineBlock emoji="📈" sec={sections.sector} hideAsOf />
                {sections.sectorWeekly && <HeadlineBlock emoji="📅" sec={sections.sectorWeekly} hideAsOf />}
                {sections.sectorMonthly && <HeadlineBlock emoji="🗓️" sec={sections.sectorMonthly} hideAsOf />}

                {/* ===== 板块分析：三层行业池子 tab =====
                     与你相关 / 风险警惕 / 低估修复 / 全市场热门
                     默认显示"与你相关"，避免把全市场榜单铺在用户面前 */}
                <div className="pt-3 border-t border-dashed border-slate-200">
                  <div className="flex items-center gap-1.5 mb-2.5 overflow-x-auto -mx-0.5">
                    {sectorSubTabs.map((t) => (
                      <button
                        key={t.key}
                        onClick={() => { setSectorSubTab(t.key); setSelectedSectorCode(null); }}
                        className={`flex items-center gap-1 px-2.5 py-1 text-[12px] rounded-full transition-colors whitespace-nowrap ${
                          sectorSubTab === t.key
                            ? "bg-sky-100 text-sky-700 font-medium"
                            : "text-slate-500 hover:text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <span>{t.emoji}</span>
                        <span>{t.label}</span>
                        <span className={`text-[10px] ${sectorSubTab === t.key ? "text-sky-500" : "text-slate-400"}`}>
                          {t.count}
                        </span>
                      </button>
                    ))}
                  </div>

                  {enrichedLoading && !enriched && (
                    <p className="text-sm text-slate-400 text-center py-6">加载板块数据中…</p>
                  )}

                  {enriched && swL1Sorted.length === 0 && (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800">
                      <p className="font-semibold mb-1">⚠ 板块数据暂不可用</p>
                      {(enriched.warnings ?? []).slice(0, 3).map((w, i) => <p key={i}>• {w}</p>)}
                    </div>
                  )}

                  {enriched && currentSectorList.length === 0 && swL1Sorted.length > 0 && (
                    <p className="text-[12px] text-slate-400 text-center py-6">
                      {sectorSubTabs.find((t) => t.key === sectorSubTab)?.empty ?? "暂无内容"}
                    </p>
                  )}

                  {currentSectorList.length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {currentSectorList.map((s) => (
                        <SectorRow
                          key={`${sectorSubTab}-${s.code}`}
                          s={s}
                          positions={positions}
                          selected={selectedSectorCode === s.code}
                          onToggle={() => setSelectedSectorCode((cur) => (cur === s.code ? null : s.code))}
                        />
                      ))}
                    </div>
                  )}

                  {currentSectorList.length > 0 && (
                    <p className="text-[10px] text-slate-400 mt-2 text-center">
                      {sectorSubTab === "themesHot"
                        ? "来源：东财概念板块"
                        : "来源：申万一级 · 9 年真实分位"}
                    </p>
                  )}
                </div>
              </>
            )}

            <div className="flex items-center justify-center gap-1 pt-1">
              <Activity size={11} className="text-slate-300" />
              <p className="text-xs text-slate-300">部分内容由 AI 生成，仅供参考，不构成投资建议</p>
            </div>
          </div>
        ) : (
          <div className="text-center py-10">
            <Sparkles size={32} className="text-slate-200 mx-auto mb-3" />
            <p className="text-sm text-slate-500 mb-2">点击「生成简报」获取今日 AI 投顾分析</p>
            <p className="text-xs text-slate-400">将综合你的持仓、大盘行情、板块轮动和大V观点</p>
          </div>
        )}
      </div>
    </div>
  );
}
