// 组合穿透：把多只基金的底层重仓股按"基金权重 × 个股权重"折算成组合级行业 / 个股暴露
// 完全对齐 investassist3 PortfolioLookthroughService 的聚合公式
import type { FundPosition } from "../store";
import { getManyFundHoldings, type FundHoldings } from "../providers/holdingsProvider";

/**
 * 细分行业 → L2 板块映射。
 * 用来把 holdingsProvider 已经归到「TMT」「消费」等高级行业的二级类目重新拆开，
 * 让前端的"资产组合"chips 能展示「人工智能」「半导体」「通信」这种更接近用户认知的颗粒度。
 * 关键词匹配：raw industry name 包含 kw → 归到 l2。
 */
const RAW_TO_L2: Array<{ kw: string[]; l2: string }> = [
  // TMT 拆分
  { kw: ["半导体", "集成电路", "光学光电子", "电子化学品", "元件", "其他电子", "消费电子"], l2: "半导体" },
  { kw: ["通信设备", "通信服务", "通信"], l2: "通信" },
  { kw: ["软件", "IT服务", "计算机", "互联网", "云计算", "信息技术"], l2: "人工智能/软件" },
  { kw: ["传媒", "数字媒体", "游戏", "影视", "广告", "出版"], l2: "传媒" },
  // 消费 拆分
  { kw: ["白酒", "饮料", "啤酒", "乳品", "调味", "软饮料", "食品饮料", "食品加工", "休闲食品"], l2: "白酒/食品饮料" },
  { kw: ["家电", "家居", "家用电器", "厨卫"], l2: "家电家居" },
  { kw: ["纺织", "服装", "饰品", "化妆品", "个护"], l2: "纺织美容" },
  { kw: ["商业百货", "商贸零售", "零售", "免税"], l2: "商贸零售" },
  // 新能源 拆分
  { kw: ["电池", "锂电"], l2: "锂电池" },
  { kw: ["光伏"], l2: "光伏" },
  { kw: ["风电"], l2: "风电" },
  { kw: ["电网", "电力设备"], l2: "电力设备" },
  // 高端制造 拆分
  { kw: ["军工", "航天", "航空", "兵器", "船舶", "国防"], l2: "军工" },
  { kw: ["机械", "工程机械", "机床", "工业母机", "通用设备", "专用设备", "自动化"], l2: "机械设备" },
  // 医药 拆分
  { kw: ["创新药", "化学制药"], l2: "创新药" },
  { kw: ["医疗器械", "医疗服务", "诊断"], l2: "医疗器械" },
  { kw: ["中药"], l2: "中药" },
  { kw: ["生物制品"], l2: "生物医药" },
  { kw: ["医药商业"], l2: "医药商业" },
  { kw: ["医药"], l2: "医药" },
  // 金融
  { kw: ["银行"], l2: "银行" },
  { kw: ["证券", "券商"], l2: "证券" },
  { kw: ["保险"], l2: "保险" },
  // 周期资源
  { kw: ["煤炭", "焦炭"], l2: "煤炭" },
  { kw: ["石油", "油气", "炼化"], l2: "石油石化" },
  { kw: ["有色", "贵金属", "黄金", "工业金属"], l2: "有色金属" },
  { kw: ["钢铁"], l2: "钢铁" },
  { kw: ["化工", "化学", "化纤", "塑料", "橡胶"], l2: "基础化工" },
  // 地产
  { kw: ["房地产", "房产"], l2: "房地产" },
  { kw: ["水泥", "玻璃", "建材"], l2: "建材" },
  { kw: ["建筑", "工程"], l2: "建筑" },
  // 汽车
  { kw: ["新能源车"], l2: "新能源车" },
  { kw: ["汽车"], l2: "汽车" },
  // 农林牧渔
  { kw: ["种植", "畜禽", "饲料", "水产", "林业"], l2: "农林牧渔" },
  // 公用 / 交运 / 社服
  { kw: ["电力"], l2: "电力" },
  { kw: ["燃气", "水务"], l2: "公用事业" },
  { kw: ["环保"], l2: "环保" },
  { kw: ["航运", "港口", "铁路", "公路", "物流", "机场", "航空"], l2: "交通运输" },
  { kw: ["酒店", "餐饮", "旅游", "教育", "体育"], l2: "社会服务" },
];

/** 把 holdingsProvider 给的"细分行业名" → L2 颗粒度。命中不到则返回原名。 */
function rawIndustryToL2(raw?: string): string | undefined {
  if (!raw) return undefined;
  for (const m of RAW_TO_L2) {
    if (m.kw.some((k) => raw.includes(k))) return m.l2;
  }
  return raw;
}

/**
 * 穿透失败时的兜底：根据基金名称推断其覆盖的"板块/宽基"，整只基金权重一次性贡献给该板块。
 * 适用于：
 *   - 科创板 / 北交所 这种无法穿透到底层股的指数基金
 *   - 恒生科技 / 中概互联 / 海外科技 这种 QDII（即便能拿到 ETF 联接，也常常是港股、A 股池抓不到行业）
 *   - 沪深300 / 中证500 / 红利 等宽基（穿透意义不大）
 * 顺序敏感：长关键词在前。
 */
const FUND_NAME_TO_BOARD: Array<{ kw: string[]; board: string }> = [
  { kw: ["科创板", "科创50", "科创100", "上证科创"], board: "科创板" },
  { kw: ["北交所", "北证50", "北证"], board: "北交所" },
  { kw: ["恒生科技", "港股科技", "港股互联网"], board: "港股科技" },
  { kw: ["中概互联", "海外互联网", "中证海外互联", "纳斯达克中国"], board: "海外互联网" },
  { kw: ["纳指", "纳斯达克", "标普500", "道琼斯"], board: "美股科技" },
  { kw: ["恒生指数", "恒生中国", "恒生国企", "港股通"], board: "港股宽基" },
  { kw: ["沪深300", "上证50", "上证180", "MSCI", "中证A50", "中证A500"], board: "宽基/大盘" },
  { kw: ["中证500", "中证800", "中证1000", "中证2000", "创业板50", "创业板指", "国证2000"], board: "宽基/中小盘" },
  { kw: ["红利", "价值", "央企", "国企", "蓝筹"], board: "红利/价值" },
];

function inferBoardFromFundName(name?: string): string | undefined {
  if (!name) return undefined;
  for (const m of FUND_NAME_TO_BOARD) {
    if (m.kw.some((k) => name.includes(k))) return m.board;
  }
  return undefined;
}

export interface LookthroughItem {
  name: string;
  weight: number;        // 组合折算权重（%）
  sourceCount: number;   // 涉及基金数
  sampleFunds: string[]; // 样本基金（最多 3 只）
  industryName?: string; // 仅 topStockItems 用：该公司所属行业（已归一化）
}

export interface FundIndustryShare {
  /** 高级行业名（如 TMT、消费、新能源设备） */
  industry: string;
  /** 该行业在该基金底层中占净值的百分比（0-100） */
  weight: number;
}

export interface PortfolioLookthrough {
  coverage: number;             // 穿透覆盖率（%）：sum(基金权重 × 该基金前十大占净值比)
  industryItems: LookthroughItem[];   // 高级行业（TMT / 消费 / 新能源设备 等）—— 用于"行业分布"卡片
  fineIndustryItems: LookthroughItem[]; // L2 颗粒度（半导体 / 通信 / 人工智能 / 创新药 等）—— 用于资产组合 chips
  topStockItems: LookthroughItem[];
  reportDates: string[];
  notes: string[];
  sources: ("ttfund" | "eastmoney")[];
  /** 每只基金穿透出的【高级】行业（TMT / 消费） */
  perFund: Record<string, FundIndustryShare[]>;
  /** 每只基金穿透出的【L2 细分】行业（半导体 / 通信 / 人工智能 / 创新药） */
  perFundFine: Record<string, FundIndustryShare[]>;
}

export const EMPTY_LOOKTHROUGH: PortfolioLookthrough = {
  coverage: 0,
  industryItems: [],
  fineIndustryItems: [],
  topStockItems: [],
  reportDates: [],
  notes: [],
  sources: [],
  perFund: {},
  perFundFine: {},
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

  const industryMap = new Map<string, Bucket>();      // 高级行业（TMT...）
  const fineIndustryMap = new Map<string, Bucket>();  // L2（半导体 / 通信 / 人工智能...）
  const stockMap = new Map<string, Bucket>();
  const reportDateSet = new Set<string>();
  const sourceSet = new Set<"ttfund" | "eastmoney">();
  const notes: string[] = [];
  const perFund: Record<string, FundIndustryShare[]> = {};
  const perFundFine: Record<string, FundIndustryShare[]> = {};
  let coverage = 0;

  for (const p of positions) {
    const fundWeight = (p.shares * p.currentNav) / totalMv; // 0~1
    const holdings: FundHoldings | null = holdingsMap.get(p.code) ?? null;

    // 穿透失败 → 用基金名识别"科创板/北交所/港股科技/宽基"等板块兜底
    if (!holdings || holdings.topStocks.length === 0) {
      const board = inferBoardFromFundName(p.name);
      if (board) {
        const exposurePct = fundWeight * 100; // 整只基金权重直接计入该板块
        addToBucket(industryMap, board, exposurePct, p.name);
        addToBucket(fineIndustryMap, board, exposurePct, p.name);
        perFund[p.code] = [{ industry: board, weight: 100 }];
        perFundFine[p.code] = [{ industry: board, weight: 100 }];
        // 兜底也算入穿透覆盖率（覆盖了多少组合权重就是多少）
        coverage += fundWeight * 100;
      }
      continue;
    }

    if (holdings.reportDate) reportDateSet.add(holdings.reportDate);
    sourceSet.add(holdings.source);

    const top10Ratio = Math.min(100, holdings.top10Ratio) / 100;
    coverage += fundWeight * top10Ratio * 100;

    const fundIndAgg = new Map<string, number>();      // 该基金高级行业占净值比
    const fundFineAgg = new Map<string, number>();     // 该基金 L2 行业占净值比

    for (const stock of holdings.topStocks) {
      const exposure = fundWeight * stock.weight;
      addToBucket(stockMap, stock.name, exposure, p.name, stock.industryName);

      if (stock.industryName) {
        addToBucket(industryMap, stock.industryName, exposure, p.name);
        fundIndAgg.set(stock.industryName, (fundIndAgg.get(stock.industryName) ?? 0) + stock.weight);
      }

      // L2：优先用 rawIndustry，缺失则把 industryName 也喂进 rawIndustryToL2（也能命中）
      const l2 = rawIndustryToL2(stock.rawIndustry || stock.industryName);
      if (l2) {
        addToBucket(fineIndustryMap, l2, exposure, p.name);
        fundFineAgg.set(l2, (fundFineAgg.get(l2) ?? 0) + stock.weight);
      }
    }

    if (fundIndAgg.size > 0) {
      perFund[p.code] = Array.from(fundIndAgg.entries())
        .map(([industry, weight]) => ({ industry, weight: +weight.toFixed(2) }))
        .sort((a, b) => b.weight - a.weight);
    }
    if (fundFineAgg.size > 0) {
      perFundFine[p.code] = Array.from(fundFineAgg.entries())
        .map(([industry, weight]) => ({ industry, weight: +weight.toFixed(2) }))
        .sort((a, b) => b.weight - a.weight);
    }
  }

  const uncoveredFunds = positions.filter((p) => !holdingsMap.get(p.code) || holdingsMap.get(p.code)!.topStocks.length === 0);
  if (uncoveredFunds.length > 0) {
    notes.push(`${uncoveredFunds.length} 只基金未取到底层持仓（如货币 / 债券 / 新基金），暂未纳入穿透。`);
  }

  return {
    coverage: +coverage.toFixed(2),
    industryItems: bucketToItems(industryMap, 10),
    fineIndustryItems: bucketToItems(fineIndustryMap, 15),
    topStockItems: bucketToItems(stockMap, 10, true),
    reportDates: Array.from(reportDateSet).sort().reverse(),
    notes,
    sources: Array.from(sourceSet),
    perFund,
    perFundFine,
  };
}
