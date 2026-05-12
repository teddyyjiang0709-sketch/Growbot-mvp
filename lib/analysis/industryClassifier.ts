// 行业冷热温度 + 警惕区/埋伏区 6 类标签的纯规则引擎
// 输入是估值分位（0..1），可选基本面/资金面，输出温度+三分类标签
// 与 Excel "家猫养鸡场-估值视角" 中的判定保持一致

export type Temperature = "极热" | "过热" | "温" | "中性" | "凉" | "极冷";
export type ZoneTag =
  | "A_强者突破"
  | "B_普通过热"
  | "C_危险泡沫"
  | "D_强者错杀"
  | "E_价值陷阱"
  | "F_待催化"
  | "中性";

export interface IndustrySignal {
  industryCode: string;
  industryName: string;
  pePctile?: number;            // 0..1
  pbPctile?: number;
  divYieldPctile?: number;
  // 选填，若数据可得，分类会更准
  ret1m?: number;               // %
  ret3m?: number;
  crowding?: number;            // 成交额占比 - 市值占比，>0.05 视为拥挤
  roeYoY?: number;              // ROE 同比变化（%）
  npYoY?: number;               // 净利润同比 %
}

export interface ClassifiedIndustry extends IndustrySignal {
  temperature: Temperature;
  zone: ZoneTag;
  reason: string;
}

/** 估值温度（与 Excel 同口径） */
export function temperatureOfPePctile(p?: number): Temperature {
  if (p === undefined) return "中性";
  if (p >= 0.95) return "极热";
  if (p >= 0.80) return "过热";
  if (p >= 0.60) return "温";
  if (p >= 0.40) return "中性";
  if (p >= 0.20) return "凉";
  return "极冷";
}

/**
 * 6 类区域判定（顺序很重要：危险 > 强者突破 > 普通过热；强者错杀 > 价值陷阱 > 待催化）
 *
 * - C 危险泡沫: PE分位>90% AND PB分位>80% AND 股息分位<30% AND (拥挤度>0.05 或 数据缺失)
 * - A 强者突破: PE分位>80% AND ROE趋势向上 AND 净利润正增长
 * - B 普通过热: PE分位>90% 但不属于 C/A
 * - D 强者错杀: PE分位<30% AND PB分位>40% AND ROE趋势向上（业绩在改善但估值未跟上）
 * - E 价值陷阱: PE分位<30% AND PB分位<30% AND 净利润同比<0
 * - F 待催化:   PE分位<30% AND ROE/利润相对平稳
 */
export function classifyIndustry(s: IndustrySignal): ClassifiedIndustry {
  const pe = s.pePctile;
  const pb = s.pbPctile;
  const dv = s.divYieldPctile;
  const roeUp = (s.roeYoY ?? 0) > 0;
  const npPos = (s.npYoY ?? NaN);
  const npGood = Number.isFinite(npPos) ? npPos > 10 : false;
  const npBad = Number.isFinite(npPos) ? npPos < 0 : false;
  const crowdedOrUnknown = (s.crowding ?? 0) > 0.05 || s.crowding === undefined;

  let zone: ZoneTag = "中性";
  let reason = "";

  if (pe !== undefined && pb !== undefined && dv !== undefined &&
      pe > 0.90 && pb > 0.80 && dv < 0.30 && crowdedOrUnknown) {
    zone = "C_危险泡沫";
    reason = "PE/PB 双高分位 + 股息率分位低（无安全垫）";
  } else if (pe !== undefined && pe > 0.80 && roeUp && npGood) {
    zone = "A_强者突破";
    reason = "估值偏高但业绩向上+净利润正增长，可减仓不必清仓";
  } else if (pe !== undefined && pe > 0.90) {
    zone = "B_普通过热";
    reason = "PE 分位极高但缺乏明显业绩支撑";
  } else if (pe !== undefined && pb !== undefined && pe < 0.30 && pb > 0.40 && roeUp) {
    zone = "D_强者错杀";
    reason = "估值低位但业绩在改善（PB 比 PE 体现得更早）";
  } else if (pe !== undefined && pb !== undefined && pe < 0.30 && pb < 0.30 && npBad) {
    zone = "E_价值陷阱";
    reason = "便宜但业绩持续衰退，谨慎埋伏";
  } else if (pe !== undefined && pe < 0.30) {
    zone = "F_待催化";
    reason = "估值低位但缺乏明显改善信号，等待催化";
  } else {
    zone = "中性";
    reason = "估值中性区";
  }

  return {
    ...s,
    temperature: temperatureOfPePctile(pe),
    zone,
    reason,
  };
}

export function classifyMany(rows: IndustrySignal[]): ClassifiedIndustry[] {
  return rows.map(classifyIndustry);
}

/** 把一组分类结果汇总成"市场温度图"统计 */
export function summarizeMarketHeat(rows: ClassifiedIndustry[]): {
  total: number;
  byTemperature: Record<Temperature, number>;
  byZone: Record<ZoneTag, number>;
} {
  const byTemperature: Record<Temperature, number> = {
    "极热": 0, "过热": 0, "温": 0, "中性": 0, "凉": 0, "极冷": 0,
  };
  const byZone: Record<ZoneTag, number> = {
    "A_强者突破": 0, "B_普通过热": 0, "C_危险泡沫": 0,
    "D_强者错杀": 0, "E_价值陷阱": 0, "F_待催化": 0, "中性": 0,
  };
  for (const r of rows) {
    byTemperature[r.temperature] += 1;
    byZone[r.zone] += 1;
  }
  return { total: rows.length, byTemperature, byZone };
}
