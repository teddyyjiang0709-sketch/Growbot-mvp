// 行业冷热全图 Provider
// 主源：legulegu (申万一级 + 历史分位)
// 备源：复用 marketProvider 已有的 East Money sectors（仅 PE/PB，无历史分位）
// 输出：分类后的行业列表 + 市场温度统计

import { fetchSWIndustryOverview, type SWIndustryRow } from "@/lib/scrapers/legulegu";
import { fetchTushareSWIndustryOverview, isTushareEnabled } from "@/lib/scrapers/tushare";
import { fetchEastmoneySectors } from "./marketProvider";
import { classifyMany, summarizeMarketHeat, type ClassifiedIndustry, type IndustrySignal } from "@/lib/analysis/industryClassifier";

export interface IndustryHeatMap {
  fetchedAt: string;
  source: "tushare" | "legulegu" | "eastmoney" | "mixed" | "mock";
  asOf?: string;
  industries: ClassifiedIndustry[];
  summary: ReturnType<typeof summarizeMarketHeat>;
  /** 三类警惕区清单 */
  alerts: { A: ClassifiedIndustry[]; B: ClassifiedIndustry[]; C: ClassifiedIndustry[] };
  /** 三类埋伏区清单 */
  ambush: { D: ClassifiedIndustry[]; E: ClassifiedIndustry[]; F: ClassifiedIndustry[] };
  warnings?: string[];
}

function fromLegulegu(rows: SWIndustryRow[]): IndustrySignal[] {
  return rows.map((r) => ({
    industryCode: r.industryCode,
    industryName: r.industryName,
    pePctile: r.pePctile,
    pbPctile: r.pbPctile,
    divYieldPctile: r.divYieldPctile,
    // 透传绝对值：当东财概念板块 f9/f23 缺失时，下游可借用申万一级 PE/PB
    peTtmAbs: Number.isFinite(r.peTtm) && r.peTtm > 0 ? r.peTtm : undefined,
    pbAbs: Number.isFinite(r.pb) && r.pb > 0 ? r.pb : undefined,
  }));
}

/** 从 East Money sectors fallback：没有历史分位，只能用 PE 的相对 ranking 近似 */
async function fromEastmoneyFallback(): Promise<{ rows: IndustrySignal[]; warnings: string[] }> {
  let sectors: Awaited<ReturnType<typeof fetchEastmoneySectors>> = [];
  try {
    sectors = await fetchEastmoneySectors(120, false);
  } catch (e) {
    return { rows: [], warnings: [`东财兜底接口异常：${(e as Error).message}`] };
  }
  if (sectors.length === 0) return { rows: [], warnings: ["东财板块兜底返回为空"] };
  // 用 PE-TTM 的市场内 ranking 近似分位（注意：这只是同日截面，不是历史 9 年）
  const valid = sectors.filter((s) => s.peTtm !== undefined && s.peTtm > 0 && s.peTtm < 500);
  const sortedByPe = [...valid].sort((a, b) => (a.peTtm ?? 0) - (b.peTtm ?? 0));
  const sortedByPb = [...valid].sort((a, b) => (a.pb ?? 0) - (b.pb ?? 0));
  const peRank: Record<string, number> = {};
  const pbRank: Record<string, number> = {};
  sortedByPe.forEach((s, i) => { peRank[s.code] = (i + 1) / sortedByPe.length; });
  sortedByPb.forEach((s, i) => { pbRank[s.code] = (i + 1) / sortedByPb.length; });
  const rows: IndustrySignal[] = valid.map((s) => ({
    industryCode: s.code,
    industryName: s.name,
    pePctile: peRank[s.code],
    pbPctile: pbRank[s.code],
    divYieldPctile: undefined,
  }));
  return {
    rows,
    warnings: ["⚠️ 当前用 East Money 同日截面 ranking 近似历史分位；真实 9 年分位需接入 Tushare/AKShare/legulegu"],
  };
}

export async function getIndustryHeatMap(): Promise<IndustryHeatMap> {
  const fetchedAt = new Date().toISOString();
  const warnings: string[] = [];

  /**
   * 三级源策略（按可信度由高到低）：
   *   1. Tushare sw_daily（主源）：31 个申万一级行业，9 年日线自算分位，最权威
   *   2. legulegu 申万一级（备源 1）：HTML/JSON 抓取，9 年分位但易 504
   *   3. East Money 同日截面 ranking（备源 2）：仅作 ranking 近似，不是真实历史分位
   */
  let rows: IndustrySignal[] = [];
  let source: IndustryHeatMap["source"] = "mock";
  let asOf: string | undefined;

  // 1. 主源：Tushare（已配 TUSHARE_TOKEN 时启用）
  if (isTushareEnabled()) {
    try {
      const ts = await fetchTushareSWIndustryOverview();
      if (ts.length > 0) {
        rows = fromLegulegu(ts); // SWIndustryRow 格式相同，复用 mapping 函数
        source = "tushare";
        asOf = ts[0]?.asOf;
      } else {
        warnings.push("tushare 主源返回空（可能限流或全部失败）");
      }
    } catch (e) {
      warnings.push(`tushare 主源失败：${(e as Error).message}`);
    }
  }

  // 2. 备源 1：legulegu
  if (rows.length === 0) {
    try {
      const lg = await fetchSWIndustryOverview();
      if (lg.length > 0) {
        rows = fromLegulegu(lg);
        source = "legulegu";
        asOf = lg[0]?.asOf;
      }
    } catch (e) {
      warnings.push(`legulegu 备源失败：${(e as Error).message}`);
    }
  }

  // 3. 备源 2：East Money（无真实历史分位，仅 ranking 近似）
  if (rows.length === 0) {
    const fb = await fromEastmoneyFallback();
    rows = fb.rows;
    if (rows.length > 0) source = "eastmoney";
    warnings.push(...fb.warnings);
  }

  if (rows.length === 0) {
    warnings.push("行业数据完全获取失败");
  }

  const classified = classifyMany(rows);
  const summary = summarizeMarketHeat(classified);

  const alerts = {
    A: classified.filter((c) => c.zone === "A_强者突破"),
    B: classified.filter((c) => c.zone === "B_普通过热"),
    C: classified.filter((c) => c.zone === "C_危险泡沫"),
  };
  const ambush = {
    D: classified.filter((c) => c.zone === "D_强者错杀"),
    E: classified.filter((c) => c.zone === "E_价值陷阱"),
    F: classified.filter((c) => c.zone === "F_待催化"),
  };

  return {
    fetchedAt, source, asOf,
    industries: classified.sort((a, b) => (b.pePctile ?? 0) - (a.pePctile ?? 0)),
    summary, alerts, ambush,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
