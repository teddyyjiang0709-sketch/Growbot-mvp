// 组合穿透：把多只基金的底层重仓股按"基金权重 × 个股权重"折算成组合级行业 / 个股暴露
// 完全对齐 investassist3 PortfolioLookthroughService 的聚合公式
import type { FundPosition } from "../store";
import { getManyFundHoldings, type FundHoldings } from "../providers/holdingsProvider";

export interface LookthroughItem {
  name: string;
  weight: number;        // 组合折算权重（%）
  sourceCount: number;   // 涉及基金数
  sampleFunds: string[]; // 样本基金（最多 3 只）
  industryName?: string; // 仅 topStockItems 用：该公司所属行业（已归一化）
}

export interface PortfolioLookthrough {
  coverage: number;             // 穿透覆盖率（%）：sum(基金权重 × 该基金前十大占净值比)
  industryItems: LookthroughItem[];
  topStockItems: LookthroughItem[];
  reportDates: string[];        // 涉及的报告期（去重）
  notes: string[];              // 数据说明
  sources: ("ttfund" | "eastmoney")[]; // 实际命中的数据源
}

export const EMPTY_LOOKTHROUGH: PortfolioLookthrough = {
  coverage: 0,
  industryItems: [],
  topStockItems: [],
  reportDates: [],
  notes: [],
  sources: [],
};

interface Bucket {
  exposure: number;
  sampleFunds: string[];
  industryName?: string; // 用于股票桶：保留首次出现时的行业归属
}

function addToBucket(
  map: Map<string, Bucket>,
  key: string,
  exposure: number,
  fundName: string,
  industryName?: string,
) {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = { exposure: 0, sampleFunds: [], industryName };
    map.set(key, bucket);
  }
  bucket.exposure += exposure;
  if (industryName && !bucket.industryName) bucket.industryName = industryName;
  if (!bucket.sampleFunds.includes(fundName)) bucket.sampleFunds.push(fundName);
}

function bucketToItems(map: Map<string, Bucket>, limit: number, withIndustry = false): LookthroughItem[] {
  return Array.from(map.entries())
    .map(([name, b]) => ({
      name,
      weight: +b.exposure.toFixed(2),
      sourceCount: b.sampleFunds.length,
      sampleFunds: b.sampleFunds.slice(0, 3),
      ...(withIndustry ? { industryName: b.industryName } : {}),
    }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limit);
}

export async function lookthroughPortfolio(positions: FundPosition[]): Promise<PortfolioLookthrough> {
  if (positions.length === 0) return EMPTY_LOOKTHROUGH;

  const totalMv = positions.reduce((s, p) => s + p.shares * p.currentNav, 0);
  if (totalMv <= 0) return EMPTY_LOOKTHROUGH;

  // 拉所有基金前十大重仓股（含行业），失败的不影响其它
  const holdingsMap = await getManyFundHoldings(positions.map((p) => p.code));

  const industryMap = new Map<string, Bucket>();
  const stockMap = new Map<string, Bucket>();
  const reportDateSet = new Set<string>();
  const sourceSet = new Set<"ttfund" | "eastmoney">();
  const notes: string[] = [];
  let coverage = 0;

  for (const p of positions) {
    const fundWeight = (p.shares * p.currentNav) / totalMv; // 0~1
    const holdings: FundHoldings | null = holdingsMap.get(p.code) ?? null;
    if (!holdings || holdings.topStocks.length === 0) continue;

    if (holdings.reportDate) reportDateSet.add(holdings.reportDate);
    sourceSet.add(holdings.source);

    // 该基金"前十大占净值比例之和"作为穿透覆盖率系数（与 investassist3 一致，clamp 到 100%）
    const top10Ratio = Math.min(100, holdings.top10Ratio) / 100;
    coverage += fundWeight * top10Ratio * 100;

    for (const stock of holdings.topStocks) {
      const exposure = fundWeight * stock.weight; // 已经是 %（fundWeight ∈ [0,1]，stock.weight ∈ [0,100]）
      addToBucket(stockMap, stock.name, exposure, p.name, stock.industryName);
      if (stock.industryName) {
        addToBucket(industryMap, stock.industryName, exposure, p.name);
      }
    }
  }

  const uncoveredFunds = positions.filter((p) => !holdingsMap.get(p.code) || holdingsMap.get(p.code)!.topStocks.length === 0);
  if (uncoveredFunds.length > 0) {
    notes.push(`${uncoveredFunds.length} 只基金未取到底层持仓（如货币 / 债券 / 新基金），暂未纳入穿透。`);
  }

  return {
    coverage: +coverage.toFixed(2),
    industryItems: bucketToItems(industryMap, 10),
    topStockItems: bucketToItems(stockMap, 10, true),
    reportDates: Array.from(reportDateSet).sort().reverse(),
    notes,
    sources: Array.from(sourceSet),
  };
}
