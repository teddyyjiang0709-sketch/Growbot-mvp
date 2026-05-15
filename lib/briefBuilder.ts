/**
 * 简报构建器（可被 /api/brief 单用户路径 + /api/cron/refresh 全用户 cron 共用）
 *
 * 职责：给定 uid + 共享的市场/板块快照，跑完整 pipeline：
 *   持仓 → 诊断 → 调 LLM → 构造 brief 对象。
 *
 * 不直接写 store；调用方自己决定怎么写（cron 走 store.addBriefForUid，
 * 用户路径走 store.addDailyBrief）。
 */
import type { ExtendedMarketIndex } from "@/lib/providers/marketProvider";
import type { TushareSWL1Snapshot } from "@/lib/scrapers/tushare";
import { generateDailyBrief } from "@/lib/claude";
import { diagnosePortfolio } from "@/lib/agent/diagnosis";
import { store, type DailyBrief, type StoreData } from "@/lib/store";
import { lastCompletedTradingDay, previousTradingDay, todayShanghai } from "@/lib/tradingCalendar";

export interface SharedMarketData {
  indices: ExtendedMarketIndex[];
  /** Tushare 申万一级快照；若 cron 触发但 Tushare 还没填满，会回落到东财细板块 */
  swL1: TushareSWL1Snapshot[];
  /** 东财细板块兜底用 */
  emSectors: Array<{ name: string; changePct: number; peTtm?: number }>;
  /** 数据源标签（"eastmoney" / "mock" / "tushare"） */
  marketSource: string;
}

export interface BuildBriefResult {
  brief: DailyBrief;
  /** 命中已存简报（跳过 LLM 重生），caller 可据此决定是否还要写库 */
  reusedExisting: boolean;
}

/**
 * 给定 uid 构造简报。
 *
 * @param uid 用户 id
 * @param shared 共享市场数据（cron 一次取，所有用户复用）
 * @param opts.force 是否强制重新生成（即使已有当日简报）
 */
export async function buildBriefForUid(
  uid: string,
  shared: SharedMarketData,
  opts: { force?: boolean } = {},
): Promise<BuildBriefResult | null> {
  const data: StoreData = await store.readByUid(uid);
  const profile = data.userProfile;
  if (!profile) return null; // 未完成 onboarding，跳过

  const positions = data.positions;

  // ===== 时点划分 =====
  // sectorAsOf = T (今日收盘)：来自 Tushare sw_daily 最新 trade_date
  // portfolioAsOf = 持仓里各基金真实净值日（navDate）的最大值。
  //   不再用 previousTradingDay(sectorAsOf) 猜——那是"基金净值恒滞后板块一天"的错误假设：
  //     · 境内基金当晚 ~20-23 点就披露当日净值，并不滞后
  //     · QDII 基金可能滞后 1-2 个交易日
  //   navDate 缺失（老持仓还没回刷）时才回落到旧启发式。
  const sectorAsOf = shared.swL1[0]?.asOf ?? lastCompletedTradingDay();
  const navDates = positions.map((p) => p.navDate).filter((d): d is string => !!d);
  const portfolioAsOf = navDates.length > 0
    ? navDates.slice().sort().slice(-1)[0]
    : previousTradingDay(sectorAsOf);

  // 已有最新 brief 就跳过（除非 force）。
  // 命中条件：板块口径一致 **且** 持仓数据没有比上次更新——
  //   否则 QDII 补完净值 / 隔日净值披露后，简报会一直卡在旧的 portfolioAsOf。
  const latest = data.dailyBriefs[data.dailyBriefs.length - 1];
  const latestPortfolioAsOf = latest?.sections?.portfolio?.asOf ?? "";
  if (!opts.force && latest?.dataAsOf === sectorAsOf && latestPortfolioAsOf >= portfolioAsOf) {
    return { brief: latest, reusedExisting: true };
  }

  const kolOpinions = data.kolOpinions;
  const diagnosis = diagnosePortfolio(positions);
  console.log(`[briefBuilder] uid=${uid.slice(0,8)} positions=${positions.length} todayChangePct=${diagnosis.summary.todayChangePct.toFixed(4)}% totalValue=${diagnosis.summary.totalValue.toFixed(0)} sectorAsOf=${sectorAsOf} portfolioAsOf=${portfolioAsOf}`);

  // 给 LLM 喂 SW 一级时把估值分位/资金流/周月动量/zone 标签全带上——
  // 否则 prompt 里能写的只有"涨多少"，无法做估值×资金×动量三合一的分析。
  const sectorsForBrief = shared.swL1.length > 0
    ? shared.swL1.map((s) => {
        // briefBuilder.loadSWL1ForBrief() 已把 EnrichedSector 转回 TushareSWL1Snapshot 形状，
        // pePctile/netInflow5d/zone 等字段透传过来时可能挂在 snapshot 上，也可能没有，所以宽松取
        const snap = s as TushareSWL1Snapshot & { netInflow5d?: number; zone?: string; temperature?: string };
        return {
          name: s.industryName,
          changePct: s.changePct,
          weekChangePct: s.weekChangePct,
          monthChangePct: s.monthChangePct,
          peTtm: s.peTtm,
          pePctile: s.pePctile,
          netInflow5d: snap.netInflow5d,
          zone: snap.zone,
          temperature: snap.temperature,
        };
      })
    : shared.emSectors;

  const sections = await generateDailyBrief({
    profile,
    positions,
    marketIndices: shared.indices,
    marketAsOf: todayShanghai(),
    sectors: sectorsForBrief,
    kolOpinions,
    diagnosis,
    sectorsAsOf: sectorAsOf,
    portfolioAsOf,
  });

  // 给每段标上对应的 asOf，UI 用作"📅 数据截止 X 收盘"灰色小字注释
  if (sections.sector) sections.sector.asOf = sectorAsOf;
  if (sections.portfolio) sections.portfolio.asOf = portfolioAsOf;
  if (sections.sectorWeekly) sections.sectorWeekly.asOf = sectorAsOf;
  if (sections.sectorMonthly) sections.sectorMonthly.asOf = sectorAsOf;

  const brief: DailyBrief = {
    date: todayShanghai(),
    dataAsOf: sectorAsOf, // 全局口径仍记板块那条（更新最新者）
    sections,
    kolOpinions: kolOpinions.slice(0, 5),
    generatedAt: new Date().toISOString(),
    dataSource: { market: shared.marketSource },
  };

  return { brief, reusedExisting: false };
}
