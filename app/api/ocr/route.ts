// 截图 OCR：用 Vision 模型识别基金持仓截图（默认 OpenAI gpt-4o-mini，失败回落到 Claude）
// 支持的截图格式：
//  1) 直接显示份额 + 成本价（如天天基金 / 蛋卷）
//  2) 显示总金额 + 持有收益率（如支付宝）
//  3) 显示总金额 + 持有收益（金额）（部分券商）
//  4) 仅显示总金额（兜底：成本暂取当前净值）
// 后端会主动拉取实时净值，补全 current_nav，并计算 return_pct
import { NextResponse } from "next/server";
import { getFundQuote, getFundNameByCode, searchFundByName } from "@/lib/providers/fundProvider";
import { llmVisionCall, parseJsonLoose } from "@/lib/llm/adapter";

interface OcrItem {
  fund_code: string;
  fund_name?: string;
  shares?: number;
  cost_price?: number;
  total_value?: number;
  return_pct?: number;
  return_amount?: number;
}

export interface ResolvedItem {
  fund_code: string;
  fund_name: string;
  shares: number;
  cost_price: number;
  current_nav: number;
  market_value: number;   // 当前市值 = shares × current_nav
  return_pct: number;     // 持有收益率 %
  return_amount: number;  // 持有收益 ¥
  resolved_from: "direct" | "value_pct" | "value_amount" | "value_only";
  note?: string;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { imageBase64: string; mediaType?: string };
    if (!body.imageBase64) {
      return NextResponse.json({ ok: false, error: "缺少图像数据", items: [] }, { status: 400 });
    }
    const mediaType = (body.mediaType || (body.imageBase64.match(/^data:(image\/[a-zA-Z]+);/)?.[1])) || "image/png";

    const prompt = `这是一张基金持仓截图（可能来自支付宝、天天基金、蛋卷、雪球、招商等 App）。
请逐行识别每一只基金，提取以下字段（无法识别的字段填 null，绝不要瞎猜）：

- fund_code: 6 位数字基金代码（如截图无代码，留 null，后端会按名称反查）
- fund_name: 基金简称（必须，连后缀 A/C/QDII/LOF 等都要带上）
- shares: 持有份额
- cost_price: 持仓成本净值（持有成本，单价/单位净值，4位小数）
- total_value: 持仓总市值/总金额（人民币元，去掉 ¥；只有金额没有代码的截图，这个字段必须有）
- return_pct: 持有收益率（百分比数字，如 -2.5 表示 -2.5%）
- return_amount: 持有收益的金额（人民币元，可正可负）

不同 App 显示的字段不同：
- 支付宝：通常给 total_value + return_pct（或 return_amount）
- 天天基金/蛋卷：通常给 shares + cost_price
- 雪球/同花顺：可能给 total_value + 收益率

只输出严格 JSON 数组（不要 markdown 代码块）：
[
  {"fund_code":"110022","fund_name":"易方达消费行业","shares":null,"cost_price":null,"total_value":14662.50,"return_pct":-2.89,"return_amount":-435.20}
]

如果整张图没有可识别的基金，返回 []。`;

    const vision = await llmVisionCall(prompt, body.imageBase64, { mediaType, maxTokens: 2000, detail: "high" });
    if (vision.error || !vision.text) {
      return NextResponse.json({
        ok: false,
        error: `视觉识别失败（${vision.provider}）：${vision.error || "返回为空"}`,
        items: [],
      }, { status: 200 });
    }
    const parsed = parseJsonLoose<OcrItem[]>(vision.text);
    if (!parsed) {
      return NextResponse.json({ ok: false, error: "AI 返回格式无法解析，请尝试更清晰的截图", items: [], raw: vision.text.slice(0, 200) }, { status: 200 });
    }

    const items = Array.isArray(parsed) ? parsed : [];
    const resolvedAll = await Promise.all(items.map(resolveItem));
    const resolved = resolvedAll.filter((x): x is ResolvedItem => x !== null);
    const skipped = resolvedAll.length - resolved.length;

    return NextResponse.json({
      ok: true,
      items: resolved,
      total: resolvedAll.length,
      skipped,
      vision_provider: vision.provider,
      vision_model: vision.model,
      ...(skipped > 0 ? { warning: `识别到 ${resolvedAll.length} 条，其中 ${skipped} 条因关键字段缺失（如未识别到 6 位代码或金额）已跳过。` } : {}),
    });
  } catch (e) {
    console.error("[ocr]", e);
    return NextResponse.json({ ok: false, error: (e as Error).message, items: [] }, { status: 500 });
  }
}

async function resolveItem(it: OcrItem): Promise<ResolvedItem | null> {
  // 步骤 1：确认 6 位代码。OCR 出了就直接用；没出但有名字，就用 fundsuggest 反查。
  let fundCode = it.fund_code && /^\d{6}$/.test(it.fund_code) ? it.fund_code : undefined;
  let resolvedName = it.fund_name;
  if (!fundCode && it.fund_name && it.fund_name.length >= 2) {
    const matched = await searchFundByName(it.fund_name);
    if (matched) {
      fundCode = matched.code;
      // 反查到的官方名比 OCR 里更准（OCR 可能漏后缀），优先用
      if (matched.name) resolvedName = matched.name;
    }
  }
  if (!fundCode) return null;

  // 步骤 2：拉实时净值
  const quote = await getFundQuote(fundCode);
  const currentNav = quote.nav;
  if (!currentNav) return null;

  // 步骤 3：名称兜底
  let fundName = resolvedName;
  if (!fundName || fundName.length < 2) {
    if (quote.name && !quote.name.startsWith("基金")) fundName = quote.name;
    else fundName = await getFundNameByCode(fundCode);
  }
  // 让下游 code 字段也对齐
  it = { ...it, fund_code: fundCode };

  let shares: number | undefined;
  let costPrice: number | undefined;
  let from: ResolvedItem["resolved_from"];
  let note: string | undefined;

  // 模式 1：直接模式（OCR 出了 shares + cost_price）
  if (it.shares && it.cost_price) {
    shares = it.shares;
    costPrice = it.cost_price;
    from = "direct";
  }
  // 模式 2：总额 + 持有收益（金额）反推
  else if (it.total_value && it.return_amount !== undefined && it.return_amount !== null) {
    shares = it.total_value / currentNav;
    const costAmount = it.total_value - it.return_amount;
    costPrice = costAmount / shares;
    from = "value_amount";
    note = `市值 ¥${it.total_value.toFixed(0)} / 净值 ${currentNav.toFixed(4)}`;
  }
  // 模式 3：总额 + 持有收益率反推
  else if (it.total_value && it.return_pct !== undefined && it.return_pct !== null) {
    shares = it.total_value / currentNav;
    const costAmount = it.total_value / (1 + it.return_pct / 100);
    costPrice = costAmount / shares;
    from = "value_pct";
    note = `按收益率 ${it.return_pct >= 0 ? "+" : ""}${it.return_pct}% 反推`;
  }
  // 模式 4：仅总额，无任何收益信息（兜底，成本=当前净值，需用户校对）
  else if (it.total_value) {
    shares = it.total_value / currentNav;
    costPrice = currentNav;
    from = "value_only";
    note = "缺收益信息，成本暂取当前净值，建议人工校对";
  } else {
    return null;
  }

  if (!shares || !costPrice) return null;

  shares = +shares.toFixed(2);
  costPrice = +costPrice.toFixed(4);
  const marketValue = shares * currentNav;
  const returnPct = costPrice > 0 ? ((currentNav - costPrice) / costPrice) * 100 : 0;
  const returnAmount = marketValue - shares * costPrice;

  return {
    fund_code: it.fund_code,
    fund_name: fundName,
    shares,
    cost_price: costPrice,
    current_nav: currentNav,
    market_value: +marketValue.toFixed(2),
    return_pct: +returnPct.toFixed(2),
    return_amount: +returnAmount.toFixed(2),
    resolved_from: from,
    note,
  };
}
