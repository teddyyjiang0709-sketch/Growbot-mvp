import { NextResponse } from "next/server";
import { store, type FundPosition } from "@/lib/store";
import { getFundQuote, getFundNameByCode } from "@/lib/providers/fundProvider";
import { nanoid } from "nanoid";

function isPlaceholderName(n: string | undefined): boolean {
  if (!n) return true;
  return n.length < 2 || n.startsWith("基金") || /^\d+$/.test(n);
}

export async function GET() {
  const positions = await store.getPositions();
  // 自愈：如果有任何持仓的名称还是 "基金xxxxxx" 这种降级名，后台异步解析并写回 store
  // 不阻塞响应（首次返回旧名，下次刷新就是新名）
  const broken = positions.filter((p) => isPlaceholderName(p.name));
  if (broken.length > 0) {
    void Promise.all(broken.map(async (p) => {
      try {
        const name = await getFundNameByCode(p.code);
        if (!isPlaceholderName(name)) await store.addPosition({ ...p, name });
      } catch { /* ignore */ }
    }));
  }
  return NextResponse.json(positions);
}

export async function POST(req: Request) {
  const body = await req.json();
  const quote = await getFundQuote(body.code);

  // 解析最佳基金名称：用户传入 > quote 实拉 > 搜索 fallback
  let name = body.name;
  if (!name || name.length < 2 || name.startsWith("基金")) {
    if (quote?.name && !quote.name.startsWith("基金")) name = quote.name;
    else name = await getFundNameByCode(body.code);
  }

  const position: FundPosition = {
    id: nanoid(),
    code: body.code,
    name,
    shares: Number(body.shares),
    costPrice: Number(body.costPrice),
    currentNav: quote?.nav || Number(body.costPrice),
    previousNav: quote?.previousNav || Number(body.costPrice),
    category: body.category || quote?.category || "混合型",
    sector: body.sector || "综合",
    updatedAt: new Date().toISOString(),
  };

  await store.addPosition(position);
  return NextResponse.json(position);
}

export async function DELETE(req: Request) {
  const { id } = await req.json();
  await store.removePosition(id);
  return NextResponse.json({ ok: true });
}

// 一键刷新所有持仓的最新净值（同时自愈基金名称：旧持仓里 "基金xxx" 这种降级名会被重新解析）
export async function PATCH() {
  const positions = await store.getPositions();
  const updated: FundPosition[] = [];
  for (const p of positions) {
    const q = await getFundQuote(p.code);
    let name = p.name;
    if (!name || name.length < 2 || name.startsWith("基金") || /^\d+$/.test(name)) {
      name = await getFundNameByCode(p.code);
    }
    const next: FundPosition = {
      ...p,
      name,
      currentNav: q?.nav ?? p.currentNav,
      previousNav: q?.previousNav ?? p.previousNav,
      updatedAt: new Date().toISOString(),
    };
    await store.addPosition(next);
    updated.push(next);
  }
  return NextResponse.json({ ok: true, updated: updated.length, positions: await store.getPositions() });
}
