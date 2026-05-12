// 持仓 ↔ 高级行业的映射，用于热点资讯的板块高亮 + tooltip
//
// 思路：复用 holdingsProvider 已经做好的"前十大重仓股 + 归一化高级行业"，
// 把每只基金 reduce 成它覆盖到的若干个高级行业，UI 拿这个 map 做交集匹配。
import { getManyFundHoldings } from "@/lib/providers/holdingsProvider";
import type { FundPosition } from "@/lib/store";

export interface FundIndustryMap {
  fundCode: string;
  fundName: string;
  /** 该基金穿透到的高级行业（已去重） */
  industries: string[];
}

/** 用户持仓的"基金 → 高级行业列表"映射。失败 / 无穿透数据的基金会带空数组返回（前端可用做兜底）。 */
export async function buildFundIndustryMap(positions: FundPosition[]): Promise<FundIndustryMap[]> {
  if (positions.length === 0) return [];
  const holdingsMap = await getManyFundHoldings(positions.map((p) => p.code));
  return positions.map((p) => {
    const h = holdingsMap.get(p.code);
    const industries = new Set<string>();
    if (h) {
      for (const s of h.topStocks) {
        if (s.industryName) industries.add(s.industryName);
      }
    }
    return {
      fundCode: p.code,
      fundName: p.name,
      industries: Array.from(industries),
    };
  });
}

/** 给定一个板块名，找出用户持仓中所有覆盖该板块的基金 */
export function findFundsForSector(map: FundIndustryMap[], sector: string): Array<{ fundCode: string; fundName: string }> {
  return map
    .filter((m) => m.industries.includes(sector))
    .map((m) => ({ fundCode: m.fundCode, fundName: m.fundName }));
}
