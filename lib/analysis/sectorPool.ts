/**
 * 板块三层池子分类器（纯函数）
 *
 * 把 dashboard "板块分析" 用的输入数据（申万一级 + 东财概念 + 用户覆盖判定）
 * 揉成 4 个子集，给前端 4 个子 tab 直接用。
 *
 * 设计原则：
 *   1) 纯函数，不调网络、不读 store；前端可在 useMemo 里直接用
 *   2) 输入用 EnrichedSector（已含 zone/temperature/pePctile），不重新分类
 *   3) "已覆盖" 由调用方传入（前端用 findCoveringFunds，后端可以另写规则）
 *
 * 四个池子（与产品上 4 个子 tab 一一对应）：
 *   related   ：与你相关 —— 你已覆盖的板块（默认 tab，不让用户看到全市场榜单）
 *   warning   ：风险警惕 —— 已覆盖且过热/估值过高
 *   ambush    ：低估修复 —— 未覆盖且低估/冷
 *   themesHot ：全市场热门 —— 东财概念按日涨幅 Top N（不去重申万）
 */

import type { EnrichedSector } from "./sectorAdvice";

export interface SectorPool {
  related: EnrichedSector[];
  warning: EnrichedSector[];
  ambush: EnrichedSector[];
  themesHot: EnrichedSector[];
}

export interface ClassifyOptions {
  /** 已覆盖判定（同一个函数前后端共用 —— 见 dashboard/page.tsx::findCoveringFunds） */
  isCovered: (sectorName: string) => boolean;
  /** themesHot 取多少条，默认 12 */
  themesLimit?: number;
  /** changePct > 该阈值则进入 warning（默认 3，单位 %） */
  warningChangePct?: number;
  /** pePctile > 该阈值进入 warning（默认 0.85） */
  warningPePctile?: number;
  /** pePctile < 该阈值进入 ambush（默认 0.30） */
  ambushPePctile?: number;
}

/**
 * 给定 SW L1 31 个 + 东财概念 60 个，输出 4 组。
 *
 * `related` / `warning` / `ambush` 三组从 SW L1 31 个里筛（同一板块只可能属于其中一组，
 * 但实现上允许重复：一个板块可能同时是"与你相关"+"风险警惕"）。
 * `themesHot` 单独从东财概念里选。
 */
export function classifySectorPool(
  swL1: EnrichedSector[],
  concepts: EnrichedSector[],
  opts: ClassifyOptions,
): SectorPool {
  const themesLimit = opts.themesLimit ?? 12;
  const warningChangePct = opts.warningChangePct ?? 3;
  const warningPePctile = opts.warningPePctile ?? 0.85;
  const ambushPePctile = opts.ambushPePctile ?? 0.30;

  const related: EnrichedSector[] = [];
  const warning: EnrichedSector[] = [];
  const ambush: EnrichedSector[] = [];

  for (const s of swL1) {
    const covered = opts.isCovered(s.name);
    if (covered) {
      related.push(s);

      const tooHot =
        s.changePct > warningChangePct ||
        (s.pePctile !== undefined && s.pePctile > warningPePctile) ||
        s.zone === "B_普通过热" ||
        s.zone === "C_危险泡沫" ||
        s.temperature === "过热" ||
        s.temperature === "极热";
      if (tooHot) warning.push(s);
    } else {
      const undervalued =
        (s.pePctile !== undefined && s.pePctile < ambushPePctile) ||
        s.zone === "D_强者错杀" ||
        s.zone === "F_待催化" ||
        s.temperature === "冷";
      // 排除"E_价值陷阱"：便宜但产业趋势不佳，advice 明确不建议重仓
      const isTrap = s.zone === "E_价值陷阱";
      if (undervalued && !isTrap) ambush.push(s);
    }
  }

  // 排序
  // - related: 当日涨跌幅绝对值降序（对组合贡献大的优先看）
  related.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
  // - warning: pePctile 降序（最贵的先报警）；缺失分位的用 PE-TTM 降序
  warning.sort((a, b) => {
    const ap = a.pePctile ?? (a.peTtm ?? 0) / 1000;
    const bp = b.pePctile ?? (b.peTtm ?? 0) / 1000;
    return bp - ap;
  });
  // - ambush: pePctile 升序（最便宜的先埋伏）；缺失分位的按 PE-TTM 升序
  ambush.sort((a, b) => {
    const ap = a.pePctile ?? (a.peTtm ?? 999) / 1000;
    const bp = b.pePctile ?? (b.peTtm ?? 999) / 1000;
    return ap - bp;
  });

  // themesHot: 东财概念按当日涨跌幅降序，取前 N，过滤掉已经在 SW L1 名单里的（避免重复）
  const swNames = new Set(swL1.map((s) => s.name));
  const themesHot = concepts
    .filter((c) => !swNames.has(c.name) && c.changePct > 0)
    .sort((a, b) => b.changePct - a.changePct)
    .slice(0, themesLimit);

  return { related, warning, ambush, themesHot };
}
