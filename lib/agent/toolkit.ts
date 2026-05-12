// Agent 能力分层（借鉴 InvestAssist AGENT_CAPABILITIES.md）
// 1) 数据工具层：统一从 provider 取数 + 标记 source
// 2) 计算分析层：纯函数，输入持仓 → 输出指标
// 3) 诊断层：基于规则的结构化判断
// 4) 输出层：组装 Markdown / Bullet
import type { FundPosition } from "../store";
import type { MarketIndex, SectorPerformance } from "../marketData";
import { getMarketSnapshot } from "../providers/marketProvider";
import { getFundQuote } from "../providers/fundProvider";
import { diagnosePortfolio, diagnosisToBullets, type PortfolioDiagnosis } from "./diagnosis";

// ===== 数据工具层 =====
export const dataTools = {
  async getMarket() { return getMarketSnapshot(); },
  async getFundQuote(code: string) { return getFundQuote(code); },
};

// ===== 计算分析层 =====
export const calcTools = {
  portfolioSummary(positions: FundPosition[]) {
    if (positions.length === 0) return { totalValue: 0, totalCost: 0, totalReturn: 0, todayChange: 0, todayChangePct: 0 };
    const totalCost = positions.reduce((s, p) => s + p.shares * p.costPrice, 0);
    const totalValue = positions.reduce((s, p) => s + p.shares * p.currentNav, 0);
    const totalReturn = ((totalValue - totalCost) / totalCost) * 100;
    const todayChange = positions.reduce((s, p) => s + p.shares * (p.currentNav - p.previousNav), 0);
    const todayChangePct = totalValue > 0 ? (todayChange / (totalValue - todayChange)) * 100 : 0;
    return { totalValue, totalCost, totalReturn, todayChange, todayChangePct };
  },
  contributionRank(positions: FundPosition[]) {
    return positions.map((p) => {
      const profit = (p.currentNav - p.costPrice) * p.shares;
      return { code: p.code, name: p.name, profit, ret: ((p.currentNav - p.costPrice) / p.costPrice) * 100 };
    }).sort((a, b) => b.profit - a.profit);
  },
};

// ===== 诊断层 =====
export const diagnoseTools = {
  portfolio(positions: FundPosition[]): PortfolioDiagnosis { return diagnosePortfolio(positions); },
};

// ===== 输出层 =====
export const outputTools = {
  diagnosisBullets(d: PortfolioDiagnosis): string[] { return diagnosisToBullets(d); },
};

export interface BriefContext {
  positions: FundPosition[];
  market: { indices: MarketIndex[]; sectors: SectorPerformance[]; source: string };
  diagnosis: PortfolioDiagnosis;
  kolOpinions: Array<{ kol: string; sentiment: string; content: string; topics: string[] }>;
}
