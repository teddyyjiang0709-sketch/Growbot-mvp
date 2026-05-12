// 组合体检：3 张主卡 + 行动建议
// 借鉴 InvestAssist PortfolioDiagnosisService，并结合用户反馈做合并简化
import type { FundPosition } from "../store";

export type RiskLevel = "low" | "medium" | "high";
export type InfoType = "fact" | "inference" | "advice";

export interface TopHoldingItem {
  code: string;
  name: string;
  weight: number; // %
  sector: string;
}

export interface ConcentrationCard {
  level: RiskLevel;
  top1Pct: number;        // 第一大持仓占比
  top3Pct: number;        // 前三大合计占比
  top3: TopHoldingItem[]; // 前三大基金
  detail: string;
}

export interface SectorCoverageItem {
  name: string;
  weight: number; // %
}

export interface SectorCoverageCard {
  level: RiskLevel;
  items: SectorCoverageItem[]; // 排序后的板块覆盖
  etfOverlapNote?: string;     // ETF 重复暴露的额外提示
  detail: string;              // 一句话结论
}

export interface DrawdownCard {
  level: RiskLevel;
  lossWeightedPct: number;     // 亏损持仓加权拖累
  worstFundName?: string;      // 拖累最大的基金
  worstFundLoss?: number;
  detail: string;              // 通俗解释
}

export interface ActionItem {
  title: string;
  detail: string;
  hotSector?: string; // 热门板块名（如有）
}

export interface PortfolioDiagnosis {
  generatedAt: string;
  summary: {
    totalValue: number;
    totalCost: number;
    totalReturn: number;
    todayChange: number;
    todayChangePct: number;
    positionCount: number;
  };
  concentration: ConcentrationCard;
  sectorCoverage: SectorCoverageCard;
  drawdown: DrawdownCard;
  actions: ActionItem[];
}

export interface DiagnoseOptions {
  hotSectors?: { name: string; changePct: number; weekChangePct?: number }[];
}

function emptyCard<T extends { level: RiskLevel; detail: string }>(d: Omit<T, "level" | "detail">): T {
  return { level: "low", detail: "暂无持仓数据。", ...d } as T;
}

export function diagnosePortfolio(
  positions: FundPosition[],
  options: DiagnoseOptions = {}
): PortfolioDiagnosis {
  const generatedAt = new Date().toISOString();
  if (positions.length === 0) {
    return {
      generatedAt,
      summary: { totalValue: 0, totalCost: 0, totalReturn: 0, todayChange: 0, todayChangePct: 0, positionCount: 0 },
      concentration: emptyCard<ConcentrationCard>({ top1Pct: 0, top3Pct: 0, top3: [] }),
      sectorCoverage: emptyCard<SectorCoverageCard>({ items: [] }),
      drawdown: emptyCard<DrawdownCard>({ lossWeightedPct: 0 }),
      actions: [{ title: "建议", detail: "先在「持仓」页录入基金持仓，再来生成体检报告。" }],
    };
  }

  const totalCost = positions.reduce((s, p) => s + p.shares * p.costPrice, 0);
  const totalValue = positions.reduce((s, p) => s + p.shares * p.currentNav, 0);
  const totalReturn = totalCost > 0 ? ((totalValue - totalCost) / totalCost) * 100 : 0;
  const todayChange = positions.reduce((s, p) => s + p.shares * (p.currentNav - p.previousNav), 0);
  const prevValue = totalValue - todayChange;
  const todayChangePct = prevValue > 0 ? (todayChange / prevValue) * 100 : 0;

  const weighted = positions.map((p) => ({
    p,
    weight: ((p.shares * p.currentNav) / totalValue) * 100,
    ret: ((p.currentNav - p.costPrice) / p.costPrice) * 100,
  })).sort((a, b) => b.weight - a.weight);

  // ===== 卡片 1：持仓集中度（合并 第一大 + Top3）=====
  const top1 = weighted[0]?.weight ?? 0;
  const top3Sum = weighted.slice(0, 3).reduce((s, x) => s + x.weight, 0);
  const top3List: TopHoldingItem[] = weighted.slice(0, 3).map((x) => ({
    code: x.p.code, name: x.p.name, weight: +x.weight.toFixed(1), sector: x.p.sector,
  }));
  let cLevel: RiskLevel = "low";
  if (top1 >= 50 || top3Sum >= 80) cLevel = "high";
  else if (top1 >= 35 || top3Sum >= 65) cLevel = "medium";
  const concentration: ConcentrationCard = {
    level: cLevel,
    top1Pct: +top1.toFixed(1),
    top3Pct: +top3Sum.toFixed(1),
    top3: top3List,
    detail:
      positions.length === 1
        ? "仅 1 只持仓，集中度极高，建议至少分散到 3-5 只覆盖不同板块的基金。"
        : cLevel === "high"
        ? `前三大合计占 ${top3Sum.toFixed(1)}%，第一大 ${top3List[0].name} 占 ${top1.toFixed(1)}%，集中度过高。`
        : cLevel === "medium"
        ? `前三大合计 ${top3Sum.toFixed(1)}%，分散性中等，可继续观察。`
        : `前三大合计 ${top3Sum.toFixed(1)}%，分散度较好。`,
  };

  // ===== 卡片 2：板块覆盖（合并 sectorExposure + etfOverlap）=====
  const sectorMap: Record<string, number> = {};
  weighted.forEach((x) => {
    sectorMap[x.p.sector] = (sectorMap[x.p.sector] || 0) + x.weight;
  });
  const sectorItems = Object.entries(sectorMap)
    .map(([name, weight]) => ({ name, weight: +weight.toFixed(1) }))
    .sort((a, b) => b.weight - a.weight);
  const topSectorPct = sectorItems[0]?.weight ?? 0;
  let sLevel: RiskLevel = "low";
  if (topSectorPct >= 60) sLevel = "high";
  else if (topSectorPct >= 40) sLevel = "medium";

  // ETF 联接重复检测
  const idxFunds = positions.filter((p) => p.category === "指数型");
  const idxBySector: Record<string, FundPosition[]> = {};
  idxFunds.forEach((p) => { (idxBySector[p.sector] ||= []).push(p); });
  const overlap = Object.entries(idxBySector).filter(([, fs]) => fs.length >= 2);
  const etfOverlapNote =
    overlap.length === 0
      ? undefined
      : `检测到同板块多只指数基金可能跟踪同一指数：${overlap.map(([s, fs]) => `${s}（${fs.map((f) => f.name).join("、")}）`).join("；")}。可保留费率最低的一只。`;

  const sectorCoverage: SectorCoverageCard = {
    level: sLevel,
    items: sectorItems,
    etfOverlapNote,
    detail:
      sectorItems.length === 1
        ? `${sectorItems[0].name} 占 100%，板块单一，风格集中。`
        : sLevel === "high"
        ? `${sectorItems[0].name} 占 ${topSectorPct.toFixed(0)}%，单板块暴露过高。共覆盖 ${sectorItems.length} 个板块。`
        : sLevel === "medium"
        ? `主要暴露 ${sectorItems[0].name}（${topSectorPct.toFixed(0)}%），板块覆盖 ${sectorItems.length} 个，风格偏集中。`
        : `板块分布均衡，共覆盖 ${sectorItems.length} 个板块，最大单一占 ${topSectorPct.toFixed(0)}%。`,
  };

  // ===== 卡片 3：回撤风险（保留 + 易懂解释）=====
  const losers = weighted.filter((x) => x.ret < 0);
  const lossWeightedPct = losers.reduce((s, x) => s + (x.weight / 100) * Math.abs(x.ret), 0);
  let dLevel: RiskLevel = "low";
  if (lossWeightedPct > 8) dLevel = "high";
  else if (lossWeightedPct > 3) dLevel = "medium";
  const worst = losers.sort((a, b) => a.ret - b.ret)[0];

  let drawdownDetail: string;
  if (lossWeightedPct < 0.01) {
    drawdownDetail = "当前持仓全部浮盈，暂无回撤拖累。注意：这是「已实现+浮动」口径，不代表未来风险。";
  } else if (worst) {
    const explanation = `通俗解释：把所有亏损基金按持仓权重加权平均，组合每元市值被亏损拖累约 ${lossWeightedPct.toFixed(1)} 分。`;
    drawdownDetail =
      dLevel === "high"
        ? `亏损拖累 ${lossWeightedPct.toFixed(1)}%，最大拖累为 ${worst.p.name}（亏 ${worst.ret.toFixed(1)}%）。${explanation}`
        : dLevel === "medium"
        ? `亏损拖累 ${lossWeightedPct.toFixed(1)}%，主要来自 ${worst.p.name}（${worst.ret.toFixed(1)}%）。${explanation}`
        : `亏损拖累 ${lossWeightedPct.toFixed(1)}%，整体回撤可控。${explanation}`;
  } else {
    drawdownDetail = "无亏损持仓，暂无拖累。";
  }

  const drawdown: DrawdownCard = {
    level: dLevel,
    lossWeightedPct: +lossWeightedPct.toFixed(2),
    worstFundName: worst?.p.name,
    worstFundLoss: worst ? +worst.ret.toFixed(2) : undefined,
    detail: drawdownDetail,
  };

  // ===== 行动建议（结合热门板块）=====
  const actions: ActionItem[] = [];
  const hot = options.hotSectors ?? [];
  // 找出本组合「未持有 / 占比低」的热板块
  const heldSectorNames = new Set(sectorItems.map((x) => x.name));
  const recommendableHot = hot
    .filter((h) => !Array.from(heldSectorNames).some((s) => h.name.includes(s) || s.includes(h.name)))
    .slice(0, 3);

  if (cLevel === "high") {
    const hint = recommendableHot.length
      ? `可观察热门板块：${recommendableHot.map((h) => `${h.name}（今日 ${h.changePct >= 0 ? "+" : ""}${h.changePct}%）`).join("、")}，作为分散方向。`
      : "可考虑分散到当前未覆盖的板块。";
    actions.push({
      title: "降低集中度",
      detail: `第一大持仓 ${top3List[0].name} 占 ${top1.toFixed(1)}%，建议降至 30% 以内。${hint}`,
      hotSector: recommendableHot[0]?.name,
    });
  }

  if (sLevel === "high" || sLevel === "medium") {
    const hint = recommendableHot.length
      ? `参考最近一周表现，可关注 ${recommendableHot.slice(0, 2).map((h) => `${h.name}${h.weekChangePct !== undefined ? `（周 ${h.weekChangePct >= 0 ? "+" : ""}${h.weekChangePct}%）` : ""}`).join("、")}。`
      : "可加入低相关板块（如债券型 / 红利价值）做对冲。";
    actions.push({
      title: "扩大板块覆盖",
      detail: `当前 ${sectorItems[0].name} 占 ${topSectorPct.toFixed(0)}%。${hint}`,
      hotSector: recommendableHot[0]?.name,
    });
  }

  if (overlap.length > 0) {
    actions.push({
      title: "合并相似指数基金",
      detail: `${overlap[0][0]} 板块下有 ${overlap[0][1].length} 只指数基金可能跟踪同一指数，保留费率最低的一只即可。`,
    });
  }

  if (dLevel === "high" && worst) {
    actions.push({
      title: "重点检视亏损基金",
      detail: `${worst.p.name} 亏损 ${worst.ret.toFixed(1)}%，建议复核买入逻辑：是基金本身风格偏移、行业 beta 还是基金经理变更？`,
    });
  }

  if (actions.length === 0) {
    const hint = recommendableHot.length
      ? `若想做小幅再平衡，可关注 ${recommendableHot.slice(0, 2).map((h) => h.name).join("、")} 等热板块。`
      : "保持当前结构观察即可。";
    actions.push({ title: "保持当前结构", detail: `分散性、板块结构、回撤均正常。${hint}` });
  }

  return {
    generatedAt,
    summary: { totalValue, totalCost, totalReturn, todayChange, todayChangePct, positionCount: positions.length },
    concentration, sectorCoverage, drawdown, actions,
  };
}

export function diagnosisToBullets(d: PortfolioDiagnosis): string[] {
  return [
    `集中度：${d.concentration.detail}`,
    `板块覆盖：${d.sectorCoverage.detail}`,
    `回撤风险：${d.drawdown.detail}`,
  ];
}
