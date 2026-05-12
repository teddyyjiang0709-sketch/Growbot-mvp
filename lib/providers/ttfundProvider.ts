// 天天基金 AI Smart Skill 适配器
// 完全对照 investassist3 backend/app/adapters/ttfund_provider.py 的工作流：
//   1. POST https://skills.tiantianfunds.com/ai-smart-skill-service/openapi/skill/invoke
//   2. Header: X-API-Key: <ttfund api key>
//   3. Body: {skill_id, _skill_version, ...params}
//   4. Response: data.raw_result.body.{success, errorCode, data}
//
// 需要的环境变量（任一可用即可，多个用英文逗号分隔会做轮询）：
//   TTFUND_APIKEY            - 主 key
//   TTFUND_APIKEY_BACKUP     - 备用 key（用于 429 / 限流时切换）
//   TTFUND_APIKEY_POOL       - 逗号分隔的 key 池
//
// 调用方：当任意 key 都不可用时返回 null，外层 fallback 到东财公开口径。

interface TTFundBody {
  success?: boolean;
  errorCode?: number;
  data?: unknown;
}

interface TTFundResponse {
  data?: { raw_result?: { body?: TTFundBody } };
}

const ENDPOINT = "https://skills.tiantianfunds.com/ai-smart-skill-service/openapi/skill/invoke";

function loadApiKeys(): string[] {
  const candidates = [
    process.env.TTFUND_APIKEY,
    process.env.TTFUND_APIKEY_BACKUP,
    ...(process.env.TTFUND_APIKEY_POOL ? process.env.TTFUND_APIKEY_POOL.split(",") : []),
  ];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const v of candidates) {
    if (!v) continue;
    const k = v.trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    result.push(k);
  }
  return result;
}

export function isTTFundEnabled(): boolean {
  return loadApiKeys().length > 0;
}

async function invoke(payload: Record<string, unknown>): Promise<TTFundBody | null> {
  const keys = loadApiKeys();
  if (keys.length === 0) return null;
  for (const apiKey of keys) {
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "X-API-Key": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 429) continue; // 限流，换下一把 key
      if (!res.ok) continue;
      const json = (await res.json()) as TTFundResponse;
      const body = json.data?.raw_result?.body;
      if (!body || body.success !== true || body.errorCode !== 0) continue;
      return body;
    } catch (e) {
      console.warn("[ttfund] invoke failed:", (e as Error).message);
      continue;
    }
  }
  return null;
}

// ===== 持仓穿透 =====
export interface TTFundStock {
  code?: string;       // GPDM 股票代码
  name?: string;       // GPJC 股票名称
  weight?: number;     // JZBL 占净值比例（%）
  industryCode?: string;
  industryName?: string;
  changeType?: string;
  changeValue?: number;
}

export interface TTFundHoldings {
  fundCode: string;
  reportDate?: string;
  topStocks: TTFundStock[];
  top10Ratio: number;
  etfCode?: string;     // 联接基金穿透到的标的 ETF
  etfShortname?: string;
  dataLagNotice?: string;
  riskDisclaimer?: string;
}

function parseFloatOrUndef(v: unknown): number | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : undefined;
}

function asStr(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s || undefined;
}

// 与 investassist3 ttfund_provider.get_holdings 一致：FUND_HOLDING_INFO + holding_type=all
export async function getTTFundHoldings(fundCode: string): Promise<TTFundHoldings | null> {
  const body = await invoke({
    skill_id: "FUND_HOLDING_INFO",
    _skill_version: "1.0.0",
    fund_id: fundCode,
    holding_type: "all",
  });
  if (!body) return null;
  const data = body.data;
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;

  // 两种返回结构：投资助手新格式 (top_holdings_stock 已展平) / 老格式 (top_holdings.stock)
  let stockRows: unknown[] = [];
  if (Array.isArray(d.top_holdings_stock)) {
    stockRows = d.top_holdings_stock;
  } else if (d.top_holdings && typeof d.top_holdings === "object") {
    const th = d.top_holdings as Record<string, unknown>;
    if (Array.isArray(th.stock)) stockRows = th.stock;
  }

  const topStocks: TTFundStock[] = [];
  for (const item of stockRows) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    // 兼容两种字段命名（新格式直出 / 老格式带前缀）
    topStocks.push({
      code: asStr(r.code ?? r.GPDM),
      name: asStr(r.name ?? r.GPJC),
      weight: parseFloatOrUndef(r.weight ?? r.JZBL),
      industryCode: asStr(r.industry_code ?? r.INDEXCODE),
      industryName: asStr(r.industry_name ?? r.INDEXNAME),
      changeType: asStr(r.change_type ?? r.PCTNVCHGTYPE),
      changeValue: parseFloatOrUndef(r.change_value ?? r.PCTNVCHG),
    });
  }

  const overview =
    (d.holding_overview && typeof d.holding_overview === "object")
      ? (d.holding_overview as Record<string, unknown>)
      : {};
  const topHoldings =
    (d.top_holdings && typeof d.top_holdings === "object")
      ? (d.top_holdings as Record<string, unknown>)
      : {};

  const top10Ratio = topStocks.reduce((s, x) => s + (x.weight ?? 0), 0);

  return {
    fundCode,
    reportDate: asStr(overview.report_date ?? d.report_date),
    dataLagNotice: asStr(overview.data_lag_notice ?? d.data_lag_notice),
    topStocks,
    top10Ratio,
    etfCode: asStr(topHoldings.etf_code ?? d.etf_code),
    etfShortname: asStr(topHoldings.etf_shortname ?? d.etf_shortname),
    riskDisclaimer: asStr(d.risk_disclaimer),
  };
}
