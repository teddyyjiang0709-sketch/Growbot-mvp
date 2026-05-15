import { NextResponse } from "next/server";
import { store, type FundPosition } from "@/lib/store";
import { getFundQuote, getFundNameByCode } from "@/lib/providers/fundProvider";
import { nanoid } from "nanoid";

// 必须强制动态：GET 内部读 store + 触发净值自愈刷新。
// 不加这个，Vercel 会把 GET 响应进全路由缓存 → 持仓净值卡在某一天不再更新。
export const dynamic = "force-dynamic";
export const revalidate = 0;

function isPlaceholderName(n: string | undefined): boolean {
  if (!n) return true;
  return n.length < 2 || n.startsWith("基金") || /^\d+$/.test(n);
}

const STALE_THRESHOLD_MS = 6 * 60 * 60 * 1000; // 6 小时：覆盖盘后净值披露窗口

export async function GET() {
  const positions = await store.getPositions();

  // 自愈 1：基金名是 "基金xxx" 降级名 → 后台异步重解析
  const broken = positions.filter((p) => isPlaceholderName(p.name));
  if (broken.length > 0) {
    void Promise.all(broken.map(async (p) => {
      try {
        const name = await getFundNameByCode(p.code);
        if (!isPlaceholderName(name)) await store.addPosition({ ...p, name });
      } catch { /* ignore */ }
    }));
  }

  /**
   * 自愈 2：净值过期 / 仍是默认值时 → 后台异步刷新。
   * 触发条件：
   *   a) updatedAt 缺失或 > 6 小时前（盘后净值披露后用户首次进入会自动刷一遍）
   *   b) currentNav 是 1.0（mockFund 默认值，说明上次获取失败了，比如 QDII 没兜底成功）
   * 不阻塞 GET 响应（首次返回旧值，下次刷新看到新值）。
   */
  const now = Date.now();
  const needRefresh = positions.some((p) => {
    if (Math.abs(p.currentNav - 1.0) < 1e-6) return true;
    if (!p.updatedAt) return true;
    if (!p.navDate) return true; // 老持仓没存净值日 → 回刷一次补上（简报靠它定"数据截止日"）
    return now - new Date(p.updatedAt).getTime() > STALE_THRESHOLD_MS;
  });
  if (needRefresh) {
    void (async () => {
      for (const p of positions) {
        try {
          const q = await getFundQuote(p.code);
          if (!q || !q.nav || q.nav <= 0) continue;
          let name = p.name;
          if (isPlaceholderName(name)) {
            name = (await getFundNameByCode(p.code).catch(() => name)) || name;
          }
          await store.addPosition({
            ...p,
            name,
            currentNav: q.nav,
            previousNav: q.previousNav,
            navDate: q.date || p.navDate,
            updatedAt: new Date().toISOString(),
          });
        } catch { /* per-fund failure shouldn't block others */ }
      }
    })();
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
    navDate: quote?.date,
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
      navDate: q?.date ?? p.navDate,
      updatedAt: new Date().toISOString(),
    };
    await store.addPosition(next);
    updated.push(next);
  }
  return NextResponse.json({ ok: true, updated: updated.length, positions: await store.getPositions() });
}
