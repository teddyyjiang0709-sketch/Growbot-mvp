// Mock market data for demo. In production, replace with AKShare / Tushare API calls.

export interface MarketIndex {
  name: string;
  code: string;
  current: number;
  change: number;
  changePct: number;
}

export interface FundNav {
  code: string;
  name: string;
  nav: number;
  previousNav: number;
  changePct: number;
  date: string;
}

// Demo market indices
export async function getMarketIndices(): Promise<MarketIndex[]> {
  // In production: fetch from AKShare or similar
  const seed = Date.now();
  const rand = (base: number, range: number) =>
    +(base + (((seed % 100) / 100) * range - range / 2)).toFixed(2);

  return [
    { name: "上证指数", code: "000001", current: rand(3380, 40), change: rand(15, 30), changePct: rand(0.45, 1) },
    { name: "深证成指", code: "399001", current: rand(10520, 100), change: rand(45, 80), changePct: rand(0.42, 1) },
    { name: "创业板指", code: "399006", current: rand(2180, 50), change: rand(-10, 40), changePct: rand(0.1, 1.2) },
    { name: "沪深300", code: "000300", current: rand(3920, 50), change: rand(18, 30), changePct: rand(0.48, 0.8) },
    { name: "中证500", code: "000905", current: rand(5680, 80), change: rand(22, 50), changePct: rand(0.38, 1) },
  ];
}

// Demo fund NAV lookup
export async function getFundNav(code: string): Promise<FundNav | null> {
  // Realistic demo NAVs for common funds
  const fundMap: Record<string, { name: string; baseNav: number; category: string }> = {
    "000001": { name: "华夏成长混合", baseNav: 1.523, category: "混合型" },
    "110022": { name: "易方达消费行业股票", baseNav: 2.891, category: "股票型" },
    "161725": { name: "招商中证白酒指数A", baseNav: 1.654, category: "指数型" },
    "320007": { name: "诺安成长混合", baseNav: 1.234, category: "混合型" },
    "001938": { name: "中欧时代先锋股票A", baseNav: 3.211, category: "股票型" },
    "100032": { name: "富国天惠成长混合A", baseNav: 4.567, category: "混合型" },
    "270002": { name: "广发稳增债券A", baseNav: 1.089, category: "债券型" },
    "000961": { name: "天弘沪深300ETF联接A", baseNav: 1.423, category: "指数型" },
  };

  const info = fundMap[code];
  if (!info) {
    // Generic fallback for unknown codes
    return {
      code,
      name: `基金${code}`,
      nav: 1.0,
      previousNav: 1.0,
      changePct: 0,
      date: new Date().toISOString().split("T")[0],
    };
  }

  const changePct = (Math.random() * 4 - 2); // -2% to +2%
  const nav = +(info.baseNav * (1 + changePct / 100)).toFixed(4);
  const previousNav = info.baseNav;

  return {
    code,
    name: info.name,
    nav,
    previousNav,
    changePct: +changePct.toFixed(2),
    date: new Date().toISOString().split("T")[0],
  };
}

export interface SectorPerformance {
  name: string;
  changePct: number;
  trend: "up" | "down" | "flat";
}

export async function getSectorPerformance(): Promise<SectorPerformance[]> {
  const sectors = [
    { name: "人工智能", base: 2.1 },
    { name: "新能源", base: -0.8 },
    { name: "消费白马", base: 0.5 },
    { name: "医药生物", base: 1.2 },
    { name: "半导体", base: 1.8 },
    { name: "银行金融", base: 0.3 },
    { name: "房地产", base: -1.5 },
    { name: "军工", base: 0.9 },
  ];

  return sectors.map((s) => {
    const changePct = +(s.base + (Math.random() * 1 - 0.5)).toFixed(2);
    return {
      name: s.name,
      changePct,
      trend: changePct > 0.2 ? "up" : changePct < -0.2 ? "down" : "flat",
    };
  });
}
