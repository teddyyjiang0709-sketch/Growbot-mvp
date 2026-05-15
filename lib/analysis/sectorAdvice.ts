// 板块层"投资决策建议"规则引擎
// 输入：东财板块的【最新表现 + 估值绝对值 + 模糊匹配到的申万行业分位】
// 输出：温度 + 6 类区域标签 + 一句话建议
//
// 设计哲学：
//   - 有真实历史分位时（来自 legulegu 申万）→ 走 industryClassifier.ts 的 6 类规则
//   - 没分位时 → 用"PE-TTM 绝对值 + 涨跌幅"做粗略温度判定 + 通用建议
// 模糊匹配：东财细板块名 → 申万一级行业（关键词字典，简单可控）

import type { ExtendedSector } from "@/lib/providers/marketProvider";
import type { ClassifiedIndustry, Temperature, ZoneTag } from "./industryClassifier";
import { classifyIndustry } from "./industryClassifier";
import type { TushareSWL1Snapshot } from "@/lib/scrapers/tushare";

// 东财细板块 → 申万一级行业 的关键词映射（不求全，命中即可 enrich）
const SECTOR_TO_SW: Array<{ kw: string[]; swName: string }> = [
  { kw: ["半导体", "芯片", "集成电路", "光刻", "封测", "存储"], swName: "电子" },
  { kw: ["AI", "人工智能", "机器人", "云计算", "服务器", "GPU", "算力"], swName: "计算机" },
  { kw: ["软件", "信创", "信息安全", "工业互联"], swName: "计算机" },
  { kw: ["通信", "5G", "通信设备", "光通信", "通信线缆"], swName: "通信" },
  { kw: ["传媒", "影视", "游戏", "广告", "出版"], swName: "传媒" },
  { kw: ["新能源", "光伏", "锂电", "电池", "风电", "储能", "充电桩", "电力设备"], swName: "电力设备" },
  { kw: ["白酒", "食品", "饮料", "调味品", "啤酒", "乳品"], swName: "食品饮料" },
  { kw: ["家电", "家用电器", "白电", "黑电"], swName: "家用电器" },
  { kw: ["纺织", "服装", "服饰"], swName: "纺织服饰" },
  { kw: ["美容", "化妆品", "护理"], swName: "美容护理" },
  { kw: ["医药", "生物", "医疗", "中药", "化学制药", "CXO", "创新药"], swName: "医药生物" },
  { kw: ["银行"], swName: "银行" },
  { kw: ["证券", "券商", "保险", "信托", "金融控股"], swName: "非银金融" },
  { kw: ["地产", "房产", "房地产"], swName: "房地产" },
  { kw: ["建筑", "工程"], swName: "建筑装饰" },
  { kw: ["建材", "水泥", "玻璃"], swName: "建筑材料" },
  { kw: ["钢铁"], swName: "钢铁" },
  { kw: ["有色", "黄金", "白银", "铜", "铝", "锂矿", "稀土"], swName: "有色金属" },
  { kw: ["煤炭", "焦炭"], swName: "煤炭" },
  { kw: ["石油", "天然气", "油气", "油服"], swName: "石油石化" },
  { kw: ["化工", "化纤", "塑料", "橡胶", "农药", "染料"], swName: "基础化工" },
  { kw: ["汽车", "整车", "汽车零部件", "新能源车", "商用车"], swName: "汽车" },
  { kw: ["机械", "工程机械", "机床", "工业母机", "通用设备"], swName: "机械设备" },
  { kw: ["军工", "国防", "航天", "航空", "兵器", "船舶"], swName: "国防军工" },
  { kw: ["农林", "牧渔", "种业", "饲料", "畜牧", "养殖"], swName: "农林牧渔" },
  { kw: ["公用事业", "电力", "燃气", "水务"], swName: "公用事业" },
  { kw: ["环保", "节能"], swName: "环保" },
  { kw: ["铁路", "公路", "物流", "航运", "港口", "机场", "航空运输"], swName: "交通运输" },
  { kw: ["商贸", "零售", "百货", "免税", "电商"], swName: "商贸零售" },
  { kw: ["旅游", "酒店", "餐饮", "教育", "人力资源"], swName: "社会服务" },
];

export function matchSWIndustry(sectorName: string): string | undefined {
  for (const entry of SECTOR_TO_SW) {
    if (entry.kw.some((k) => sectorName.includes(k))) return entry.swName;
  }
  return undefined;
}

export interface EnrichedSector extends ExtendedSector {
  /** 匹配到的申万一级行业名 */
  swIndustry?: string;
  /** PE 历史分位，0..1，未匹配为 undefined */
  pePctile?: number;
  pbPctile?: number;
  divYieldPctile?: number;
  /** 6 类区域标签 */
  zone: ZoneTag;
  /** 温度 */
  temperature: Temperature;
  /** 一句话决策建议 */
  advice: string;
  /** 建议的来源："分位规则" 表示有真实历史分位 / "估值规则" 表示只用了 PE-TTM 绝对值近似 */
  adviceSource: "分位规则" | "估值规则";
}

/** 把东财板块和申万行业分类合并 enrich */
export function enrichSectors(
  sectors: ExtendedSector[],
  industries: ClassifiedIndustry[],
): EnrichedSector[] {
  const swMap = new Map<string, ClassifiedIndustry>();
  for (const i of industries) swMap.set(i.industryName, i);

  return sectors.map((s) => {
    const swName = matchSWIndustry(s.name);
    const ind = swName ? swMap.get(swName) : undefined;

    /**
     * PE / PB 兜底借用规则（多源策略）：
     *   1. 东财概念板块 f9 (PE) 通常有值 → 优先用 s.peTtm
     *   2. 东财概念板块 f23 (PB) 常常为 0 → 借匹配到的申万一级 PB (ind.pbAbs)
     *   3. 都没有 → undefined（UI 显示 "—"）
     * 这样保证 UI 不再大面积空白，同时保留"东财细板块自己的 PE" 而不是把申万 PE 强塞进来
     * （申万 PE 是同一一级行业下所有公司均值，跟概念细板块的 PE 可能差很多）。
     */
    const effectivePeTtm = s.peTtm ?? ind?.peTtmAbs;
    const effectivePb = (s.pb !== undefined && s.pb > 0) ? s.pb : ind?.pbAbs;

    if (ind && ind.pePctile !== undefined) {
      // 有真实分位 → 直接用 industryClassifier 的 6 类规则
      const advice = adviceFromZone(ind.zone, s, ind);
      return {
        ...s,
        peTtm: effectivePeTtm,
        pb: effectivePb,
        swIndustry: swName,
        pePctile: ind.pePctile,
        pbPctile: ind.pbPctile,
        divYieldPctile: ind.divYieldPctile,
        zone: ind.zone,
        temperature: ind.temperature,
        advice,
        adviceSource: "分位规则" as const,
      };
    }

    // 无分位：用绝对 PE-TTM + 涨跌幅做粗略判断
    const { zone, temperature, advice } = ruleByAbsPE({ ...s, peTtm: effectivePeTtm });
    return {
      ...s,
      peTtm: effectivePeTtm,
      pb: effectivePb,
      swIndustry: swName,
      pePctile: undefined,
      pbPctile: undefined,
      zone,
      temperature,
      advice,
      adviceSource: "估值规则" as const,
    };
  });
}

/**
 * 方案 B 顶层：把 Tushare 申万一级快照直接构造成 EnrichedSector[]。
 * 不走"东财细板块→申万借用"的弯路 —— 31 个申万一级行业全部字段同源同口径。
 *
 * 与 enrichSectors 的区别：
 *   - 输入：TushareSWL1Snapshot[]（已含 PE/PB/分位/涨跌/trend）
 *   - 直接用申万自己的分位走 6 类区域分类，不需要 swMap 匹配
 *   - swIndustry = name（自己就是申万一级，无需借用）
 */
/**
 * 把"东财细板块名 → 5日主力净流入"原始 map（约 300 条），按 `matchSWIndustry` 关键词
 * 聚合到 SW 一级 → 净流入额。
 *
 * 为什么不直接用 enrichSectors 输出聚合：那只覆盖 top 60 个细板块，导致 31 个申万一级
 * 里只有 ~7 个能聚合到资金流；用原始 300 条聚合后 SW31 覆盖率可达 25+/31。
 */
export function aggregateFlowToSW(rawFlowMap: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [emName, v] of Object.entries(rawFlowMap)) {
    if (!Number.isFinite(v)) continue;
    const sw = matchSWIndustry(emName);
    if (!sw) continue;
    out[sw] = (out[sw] ?? 0) + v;
  }
  return out;
}

export function buildSWL1EnrichedSectors(
  snapshots: TushareSWL1Snapshot[],
  /** SW 一级名 → 5日主力净流入额（元）。可选；缺省时 SW31 卡片 "近5日资金" 列显示 "—"。 */
  swFlowMap?: Record<string, number>,
): EnrichedSector[] {
  return snapshots.map((snap) => {
    const ind: ClassifiedIndustry = classifyIndustry({
      industryCode: snap.industryCode,
      industryName: snap.industryName,
      pePctile: snap.pePctile,
      pbPctile: snap.pbPctile,
    });
    // 合成 ExtendedSector shape 喂给 adviceFromZone（它读 changePct/weekChangePct/netInflow5d）
    const extSector: ExtendedSector = {
      name: snap.industryName,
      code: snap.industryCode,
      changePct: snap.changePct,
      weekChangePct: snap.weekChangePct,
      monthChangePct: snap.monthChangePct,
      peTtm: snap.peTtm,
      pb: snap.pb,
      trend: snap.trend,
      trendKind: snap.changePct > 0.2 ? "up" : snap.changePct < -0.2 ? "down" : "flat",
      netInflow5d: swFlowMap?.[snap.industryName],
    };
    return {
      ...extSector,
      swIndustry: snap.industryName,
      pePctile: snap.pePctile,
      pbPctile: snap.pbPctile,
      divYieldPctile: undefined,
      zone: ind.zone,
      temperature: ind.temperature,
      advice: adviceFromZone(ind.zone, extSector, ind),
      adviceSource: "分位规则" as const,
    };
  });
}

/** 依据 6 类区域 + 当日涨跌生成具体建议 */
function adviceFromZone(zone: ZoneTag, s: ExtendedSector, ind: ClassifiedIndustry): string {
  const peP = ind.pePctile !== undefined ? `${(ind.pePctile * 100).toFixed(0)}%` : "—";
  const today = s.changePct;

  switch (zone) {
    case "C_危险泡沫":
      return `🔴 PE 分位 ${peP}+股息率分位极低，无安全垫。${today < -1 ? "今日已开始调整，建议清仓兑现。" : "建议优先减仓，避免高位接盘。"}`;
    case "B_普通过热":
      return `🟠 PE 分位 ${peP}，缺乏明显业绩支撑。建议大幅减仓，等待估值回归。`;
    case "A_强者突破":
      return `🟡 估值偏贵但业绩仍在向上（强者突破）。可减仓 15-25% 兑现，保留底仓。`;
    case "D_强者错杀":
      return buildAmbushAdvice(s, peP, "强者错杀");
    case "F_待催化":
      return buildAmbushAdvice(s, peP, "待催化");
    case "E_价值陷阱":
      return `⚠️ 便宜但产业趋势不佳（价值陷阱）。即使股息率高，不建议长期重仓。`;
    default:
      return `估值中性区，按既有节奏持有。今日 ${today >= 0 ? "+" : ""}${today.toFixed(2)}%。`;
  }
}

/**
 * "建议补充覆盖"场景的多信号建议构造。
 * 综合：估值（PE 分位低）+ 资金面（近 5 日主力净流入>0）+ 趋势（周/月由跌转涨）。
 * 满足越多条件，措辞越积极；只有 1 条命中时保持谨慎。
 */
function buildAmbushAdvice(s: ExtendedSector, peP: string, kind: "强者错杀" | "待催化"): string {
  const week = s.weekChangePct ?? 0;
  const month = s.monthChangePct ?? 0;
  const today = s.changePct;
  const inflowYi = s.netInflow5d !== undefined ? s.netInflow5d / 1e8 : undefined;

  const signals: string[] = [];
  // 估值
  signals.push(`PE 分位 ${peP}（低估）`);
  // 资金面
  if (inflowYi !== undefined && inflowYi > 5) signals.push(`近 5 日主力净流入 +${inflowYi.toFixed(1)}亿（资金流入）`);
  else if (inflowYi !== undefined && inflowYi < -5) signals.push(`近 5 日主力净流出 ${inflowYi.toFixed(1)}亿（资金谨慎）`);
  // 趋势
  if (today > 1 && week > 0) signals.push(`周内累计 +${week.toFixed(1)}%（上行启动）`);
  else if (month < -3 && week > 0) signals.push(`月内回调 ${month.toFixed(1)}%、周内已反弹（拐点信号）`);

  const head = kind === "强者错杀" ? "🟢 业绩在改善的低估板块" : "🔵 低位待催化板块";
  // 多信号一致才给出积极建议
  const positiveCount = signals.filter((x, i) => i === 0 || x.includes("流入") || x.includes("上行") || x.includes("反弹")).length;
  if (positiveCount >= 2) {
    return `${head}：${signals.join("；")}。可分批建仓、单次不超总市值 5%。`;
  }
  // 仅估值低、资金/趋势未配合：观望
  return `${head}：${signals.join("；")}。建议先观察资金 / 周线拐点确认，再决定是否补仓。`;
}

/** 无历史分位时的兜底规则：用 PE-TTM 绝对值 + 涨跌幅 */
function ruleByAbsPE(s: ExtendedSector): { zone: ZoneTag; temperature: Temperature; advice: string } {
  const pe = s.peTtm;
  const today = s.changePct;
  const month = s.monthChangePct ?? 0;

  if (pe === undefined || pe <= 0) {
    return {
      zone: "中性",
      temperature: "中性",
      advice: `估值数据缺失。今日 ${today >= 0 ? "+" : ""}${today.toFixed(2)}%。`,
    };
  }

  if (pe > 100) {
    return {
      zone: "C_危险泡沫",
      temperature: "极热",
      advice: `🔴 PE-TTM ${pe.toFixed(0)}× 极贵${month > 10 ? "且月内涨幅已 +" + month.toFixed(0) + "%" : ""}。建议大幅减仓。`,
    };
  }
  if (pe > 50) {
    return {
      zone: "B_普通过热",
      temperature: "过热",
      advice: `🟠 PE-TTM ${pe.toFixed(0)}× 偏贵。${today < -1 ? "今日已开始回调，注意风格切换。" : "可考虑分批减仓。"}`,
    };
  }
  if (pe > 25) {
    return {
      zone: "中性",
      temperature: "中性",
      advice: `🟡 PE-TTM ${pe.toFixed(0)}× 中性偏暖。维持持仓，关注业绩兑现。`,
    };
  }
  if (pe > 12) {
    return {
      zone: "中性",
      temperature: "中性",
      advice: `🟢 PE-TTM ${pe.toFixed(0)}× 估值合理。${today > 1 ? "今日反弹，可少量加仓。" : "适合长期持有。"}`,
    };
  }
  return {
    zone: "F_待催化",
    temperature: "冷",
    advice: `🔵 PE-TTM ${pe.toFixed(1)}× 低位。${today > 1.5 ? "今日已启动，关注持续性。" : "可分批埋伏。"}`,
  };
}
