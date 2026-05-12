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
import { classifyIndustry, temperatureOfPePctile } from "./industryClassifier";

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

    if (ind && ind.pePctile !== undefined) {
      // 有真实分位 → 直接用 industryClassifier 的 6 类规则
      const advice = adviceFromZone(ind.zone, s, ind);
      return {
        ...s,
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
    const { zone, temperature, advice } = ruleByAbsPE(s);
    return {
      ...s,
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
      return `🟢 PE 分位 ${peP} 但业绩在改善（强者错杀）。${today > 1 ? "今日已启动反弹，可关注追入时机。" : "适合分批埋伏，等待估值修复。"}`;
    case "F_待催化":
      return `🔵 估值低位（PE 分位 ${peP}）但缺催化剂。可少量底仓持有，等待政策/事件触发。`;
    case "E_价值陷阱":
      return `⚠️ 便宜但产业趋势不佳（价值陷阱）。即使股息率高，不建议长期重仓。`;
    default:
      return `估值中性区，按既有节奏持有。今日 ${today >= 0 ? "+" : ""}${today.toFixed(2)}%。`;
  }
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
      temperature: temperatureOfPePctile(0.55),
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
    temperature: "凉",
    advice: `🔵 PE-TTM ${pe.toFixed(1)}× 低位。${today > 1.5 ? "今日已启动，关注持续性。" : "可分批埋伏。"}`,
  };
}
