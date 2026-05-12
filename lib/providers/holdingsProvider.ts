// 基金持仓穿透：双源工作流
//   1. 主：天天基金 AI Smart Skill (TTFUND_APIKEY) —— 与 investassist3 同口径，直接返回行业 + ETF 联接信息
//   2. 备：东财公开 jjcc HTML 抓 + push2 单股行业接口，覆盖未配置 key 的开发环境
// 联接基金（QDII / ETF 联接）会按 investassist3 的做法递归穿透到底层 ETF。
import { getFundNameByCode } from "./fundProvider";
import { getTTFundHoldings, isTTFundEnabled } from "./ttfundProvider";

export interface FundTopStock {
  code: string;        // 股票代码（不含市场前缀）
  secid: string;       // 1.600519 / 0.000333（市场.代码）；ttfund 来源时可能为空
  name: string;
  weight: number;      // 占净值比例（%）
  industryName?: string; // 归一化后的高级行业（如 TMT、消费、新能源设备）
  rawIndustry?: string;  // 原始细分行业（白酒Ⅱ / 食品饮料 …）
}

export interface FundHoldings {
  fundCode: string;       // 实际取数据的基金代码（如发生 ETF 穿透，可能与请求 code 不同）
  fundName?: string;
  reportDate?: string;
  topStocks: FundTopStock[];
  top10Ratio: number;  // 前十大合计占净值的百分比
  etfCode?: string;    // QDII / 联接基金穿透到的标的 ETF
  etfName?: string;
  source: "ttfund" | "eastmoney";
}

const EM_HEADERS = { Referer: "https://fundf10.eastmoney.com/", "User-Agent": "Mozilla/5.0" };
const STOCK_HEADERS = { Referer: "https://quote.eastmoney.com/", "User-Agent": "Mozilla/5.0" };

// 东财细分行业 → investassist3 同款高级行业聚类
const INDUSTRY_ALIAS_MAP: Record<string, string> = {
  // 消费
  "白酒Ⅱ": "消费", "食品加工": "消费", "调味发酵品": "消费", "乳品": "消费",
  "饮料乳品": "消费", "啤酒": "消费", "软饮料": "消费", "食品饮料": "消费",
  "休闲食品": "消费", "家用轻工": "消费", "家居用品": "消费",
  "白色家电": "消费", "家电零部件": "消费", "家电": "消费", "家用电器": "消费",
  "厨卫电器": "消费", "小家电": "消费", "黑色家电": "消费",
  "服装家纺": "消费", "纺织服饰": "消费", "纺织制造": "消费", "饰品": "消费",
  "商业百货": "消费", "商贸零售": "消费", "一般零售": "消费", "专业连锁": "消费",
  "化妆品": "消费", "个护用品": "消费",
  // TMT
  "半导体": "TMT", "集成电路": "TMT", "半导体设备": "TMT", "光学光电子": "TMT",
  "消费电子": "TMT", "电子化学品Ⅱ": "TMT", "元件": "TMT", "其他电子Ⅱ": "TMT",
  "通信设备": "TMT", "通信服务": "TMT", "通信": "TMT",
  "软件开发": "TMT", "IT服务": "TMT", "计算机设备": "TMT", "计算机": "TMT",
  "互联网服务": "TMT", "传媒": "TMT", "数字媒体": "TMT", "游戏": "TMT",
  "影视院线": "TMT", "广告营销": "TMT", "出版": "TMT",
  // 新能源 / 高端制造
  "电池": "新能源设备", "光伏设备": "新能源设备", "风电设备": "新能源设备",
  "电网设备": "新能源设备", "电力设备": "新能源设备", "新能源": "新能源设备",
  "电机Ⅱ": "新能源设备", "其他电源设备Ⅱ": "新能源设备",
  "航空装备Ⅱ": "高端制造", "航海装备Ⅱ": "高端制造", "航天装备Ⅱ": "高端制造",
  "兵器兵装Ⅱ": "高端制造", "军工电子Ⅱ": "高端制造", "国防军工": "高端制造",
  "通用设备": "高端制造", "专用设备": "高端制造", "自动化设备": "高端制造",
  "机械设备": "高端制造", "工程机械": "高端制造", "轨交设备Ⅱ": "高端制造",
  // 汽车
  "汽车整车": "汽车产业链", "汽车零部件": "汽车产业链", "汽车服务": "汽车产业链",
  "摩托车及其他": "汽车产业链", "汽车": "汽车产业链", "商用车": "汽车产业链",
  "乘用车": "汽车产业链",
  // 医药
  "化学制药": "医药", "中药Ⅱ": "医药", "生物制品": "医药", "医药商业": "医药",
  "医疗器械": "医药", "医疗服务": "医药", "医药生物": "医药",
  // 金融
  "国有大型银行Ⅱ": "银行", "股份制银行Ⅱ": "银行", "城商行Ⅱ": "银行",
  "农商行Ⅱ": "银行", "其他银行Ⅱ": "银行", "银行": "银行",
  "证券Ⅱ": "非银金融", "保险Ⅱ": "非银金融", "多元金融": "非银金融",
  "非银金融": "非银金融", "金融服务": "非银金融",
  // 周期资源
  "煤炭开采": "周期资源", "焦炭Ⅱ": "周期资源", "煤炭": "周期资源",
  "油气开采": "周期资源", "油服工程": "周期资源", "炼化及贸易": "周期资源",
  "石油石化": "周期资源", "贵金属": "周期资源", "工业金属": "周期资源",
  "小金属": "周期资源", "金属新材料": "周期资源", "有色金属": "周期资源",
  "钢铁": "周期资源", "普钢": "周期资源", "特钢Ⅱ": "周期资源",
  "化学原料": "周期资源", "化学制品": "周期资源", "化学纤维": "周期资源",
  "塑料": "周期资源", "橡胶": "周期资源", "基础化工": "周期资源", "化工": "周期资源",
  // 地产链
  "房地产开发": "地产链", "房地产服务": "地产链", "房地产": "地产链",
  "水泥": "地产链", "玻璃玻纤": "地产链", "装修建材": "地产链", "建筑材料": "地产链",
  "房屋建设Ⅱ": "地产链", "基础建设": "地产链", "专业工程": "地产链",
  "工程咨询服务Ⅱ": "地产链", "装修装饰Ⅱ": "地产链", "建筑装饰": "地产链",
  // 公用事业
  "电力": "公用事业", "燃气Ⅱ": "公用事业", "水务Ⅱ": "公用事业",
  "环保": "公用事业", "公用事业": "公用事业",
  // 交运 / 农牧
  "物流": "交通运输", "航运港口": "交通运输", "铁路公路": "交通运输",
  "航空机场": "交通运输", "公交Ⅱ": "交通运输", "交通运输": "交通运输",
  "种植业": "农林牧渔", "畜禽养殖": "农林牧渔", "动物保健Ⅱ": "农林牧渔",
  "饲料": "农林牧渔", "水产养殖": "农林牧渔", "林业Ⅱ": "农林牧渔", "农林牧渔": "农林牧渔",
  // 社服
  "酒店餐饮": "社会服务", "旅游零售Ⅱ": "社会服务", "旅游及景区": "社会服务",
  "教育": "社会服务", "体育Ⅱ": "社会服务", "专业服务": "社会服务",
  "社会服务": "社会服务",
};

function normalizeIndustry(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (INDUSTRY_ALIAS_MAP[trimmed]) return INDUSTRY_ALIAS_MAP[trimmed];
  // 模糊匹配：把后缀 Ⅱ / Ⅰ / II 等去掉再查
  const stripped = trimmed.replace(/[ⅠⅡⅢⅣⅤⅥIIIIIIIVVVI]+$/u, "").trim();
  if (stripped && INDUSTRY_ALIAS_MAP[stripped]) return INDUSTRY_ALIAS_MAP[stripped];
  return trimmed;
}

// 解析单只基金的前十大重仓股 HTML
function parseTopHoldingsHtml(html: string): { stocks: Omit<FundTopStock, "industryName" | "rawIndustry">[]; reportDate?: string } {
  const stocks: Omit<FundTopStock, "industryName" | "rawIndustry">[] = [];
  const dateMatch = html.match(/截止至：<font[^>]*>([\d-]+)<\/font>/);
  const reportDate = dateMatch ? dateMatch[1] : undefined;

  // 每只股票一行 <tr>...</tr>，先抓代码 + 名称（同 secid），再抓占净值比例
  // 用 secid 抓更稳：<a href='//quote.eastmoney.com/unify/r/1.600519'>600519</a>...<a ...>贵州茅台</a>
  const rowRe = /<a href='\/\/quote\.eastmoney\.com\/unify\/r\/(\d\.\d{6})'>(\d{6})<\/a><\/td><td class='tol'><a href='\/\/quote\.eastmoney\.com\/unify\/r\/\1'>([^<]+)<\/a>[\s\S]*?<td class='tor'>([\d.]+)%<\/td>/g;
  let m;
  while ((m = rowRe.exec(html)) !== null) {
    const secid = m[1];
    const code = m[2];
    const name = m[3].trim();
    const weight = parseFloat(m[4]);
    if (Number.isFinite(weight) && weight > 0) {
      stocks.push({ secid, code, name, weight });
    }
    if (stocks.length >= 10) break;
  }
  return { stocks, reportDate };
}

async function fetchTopHoldingsHtml(fundCode: string): Promise<{ html: string } | null> {
  try {
    // topline=10 取前十大；year/month 留空取最近一期
    const url = `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code=${fundCode}&topline=10&year=&month=`;
    const res = await fetch(url, { headers: EM_HEADERS, signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) return null;
    const text = await res.text();
    return { html: text };
  } catch {
    return null;
  }
}

// push2 单股查行业（f127 = 东财细分行业）；主接口偶发限流，备用 push2delay 延时口径
async function fetchStockIndustry(secid: string): Promise<string | undefined> {
  const hosts = ["push2.eastmoney.com", "push2delay.eastmoney.com"];
  for (const host of hosts) {
    try {
      const url = `https://${host}/api/qt/stock/get?secid=${secid}&fields=f127&ut=fa5fd1943c7b386f172d6893dbfba10b`;
      const res = await fetch(url, { headers: STOCK_HEADERS, signal: AbortSignal.timeout(4000), cache: "no-store" });
      if (!res.ok) continue;
      const j = (await res.json()) as { data?: { f127?: string } };
      const ind = j.data?.f127;
      if (ind) return ind;
    } catch { /* try next host */ }
  }
  return undefined;
}

// 模块内简易内存缓存（同一 Node 进程命中即可避免重复打外网）
const HOLDINGS_CACHE = new Map<string, { ts: number; value: FundHoldings | null }>();
const STOCK_INDUSTRY_CACHE = new Map<string, { ts: number; value: string | undefined }>();
const HOLDINGS_TTL_MS = 6 * 60 * 60 * 1000;     // 6 小时（季报变更频率低）
const INDUSTRY_TTL_MS = 24 * 60 * 60 * 1000;    // 24 小时

async function getStockIndustryCached(secid: string): Promise<string | undefined> {
  const cached = STOCK_INDUSTRY_CACHE.get(secid);
  if (cached && Date.now() - cached.ts < INDUSTRY_TTL_MS) return cached.value;
  const value = await fetchStockIndustry(secid);
  STOCK_INDUSTRY_CACHE.set(secid, { ts: Date.now(), value });
  return value;
}

// 通过 ttfund 拉持仓（含行业）；若是联接基金，再递归穿透到底层 ETF（与 investassist3 _resolve_holdings_with_lookthrough 一致）
async function fetchHoldingsFromTTFund(fundCode: string, depth = 0): Promise<FundHoldings | null> {
  const raw = await getTTFundHoldings(fundCode);
  if (!raw) return null;

  // 如果直接拿到了底层持仓，先组装结果
  const buildResult = (source: typeof raw, codeOverride?: string, etfCode?: string, etfName?: string): FundHoldings => {
    const topStocks: FundTopStock[] = source.topStocks
      .filter((s) => s.name && s.weight !== undefined)
      .map((s) => {
        const stockCode = s.code ?? "";
        // ttfund 的 code 形如 600519 / 000333，没带市场前缀；用代码首位判断市场拼 secid
        const secid = stockCode
          ? (stockCode.startsWith("6") || stockCode.startsWith("9") || stockCode.startsWith("5") ? "1." : "0.") + stockCode
          : "";
        return {
          code: stockCode,
          secid,
          name: s.name!,
          weight: s.weight!,
          rawIndustry: s.industryName,
          industryName: normalizeIndustry(s.industryName),
        };
      });
    return {
      fundCode: codeOverride ?? fundCode,
      reportDate: source.reportDate,
      topStocks,
      top10Ratio: topStocks.reduce((sum, x) => sum + x.weight, 0),
      etfCode,
      etfName,
      source: "ttfund",
    };
  };

  // 联接基金：本身可能没有重仓股或重仓股是 ETF；穿透到 etf_code 再拿一次（限一层防环）
  if (raw.etfCode && raw.etfCode !== fundCode && depth < 1) {
    const inner = await getTTFundHoldings(raw.etfCode);
    if (inner && inner.topStocks.some((s) => s.weight && s.weight > 0)) {
      return buildResult(inner, raw.etfCode, raw.etfCode, raw.etfShortname);
    }
  }

  if (raw.topStocks.length === 0) return null;
  return buildResult(raw);
}

// 备用：东财公开口径 + push2 单股行业接口（与原 MVP 一致）
async function fetchHoldingsFromEastmoney(fundCode: string): Promise<FundHoldings | null> {
  const raw = await fetchTopHoldingsHtml(fundCode);
  if (!raw || !raw.html) return null;
  const { stocks: rawStocks, reportDate } = parseTopHoldingsHtml(raw.html);
  if (rawStocks.length === 0) return null;
  const industries = await Promise.all(rawStocks.map((s) => getStockIndustryCached(s.secid)));
  const topStocks: FundTopStock[] = rawStocks.map((s, i) => ({
    ...s,
    rawIndustry: industries[i],
    industryName: normalizeIndustry(industries[i]),
  }));
  return {
    fundCode,
    reportDate,
    topStocks,
    top10Ratio: topStocks.reduce((sum, s) => sum + s.weight, 0),
    source: "eastmoney",
  };
}

// 主入口：先 ttfund（若 key 已配置）→ 失败时回落到东财。
export async function getFundHoldings(fundCode: string): Promise<FundHoldings | null> {
  const cached = HOLDINGS_CACHE.get(fundCode);
  if (cached && Date.now() - cached.ts < HOLDINGS_TTL_MS) return cached.value;

  let result: FundHoldings | null = null;
  if (isTTFundEnabled()) {
    try { result = await fetchHoldingsFromTTFund(fundCode); }
    catch (e) { console.warn("[holdings/ttfund]", (e as Error).message); }
  }
  if (!result) {
    try { result = await fetchHoldingsFromEastmoney(fundCode); }
    catch (e) { console.warn("[holdings/eastmoney]", (e as Error).message); }
  }

  if (result && !result.fundName) {
    result.fundName = await getFundNameByCode(fundCode).catch(() => undefined);
  }
  HOLDINGS_CACHE.set(fundCode, { ts: Date.now(), value: result });
  return result;
}

// 批量并发拉持仓，单基金失败不影响其余
export async function getManyFundHoldings(codes: string[]): Promise<Map<string, FundHoldings | null>> {
  const results = await Promise.all(codes.map((c) => getFundHoldings(c).catch(() => null)));
  const map = new Map<string, FundHoldings | null>();
  codes.forEach((c, i) => map.set(c, results[i]));
  return map;
}
