import { NextResponse } from "next/server";
import { getIndustryHeatMap } from "@/lib/providers/industryProvider";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * GET /api/industry
 * 返回申万行业冷热全图 + 6 类警惕/埋伏分类
 *
 * Query：
 *   - zone=A|B|C|D|E|F  仅返回该区
 *   - limit=N           截断行业数
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const zone = url.searchParams.get("zone");
  const limit = parseInt(url.searchParams.get("limit") ?? "200", 10);

  const heat = await getIndustryHeatMap();
  let industries = heat.industries.slice(0, limit);

  if (zone) {
    const map: Record<string, string> = {
      A: "A_强者突破", B: "B_普通过热", C: "C_危险泡沫",
      D: "D_强者错杀", E: "E_价值陷阱", F: "F_待催化",
    };
    const target = map[zone.toUpperCase()];
    if (target) industries = industries.filter((i) => i.zone === target);
  }

  return NextResponse.json({
    fetchedAt: heat.fetchedAt,
    source: heat.source,
    asOf: heat.asOf,
    summary: heat.summary,
    alerts: {
      A: heat.alerts.A.length, B: heat.alerts.B.length, C: heat.alerts.C.length,
      A_list: heat.alerts.A.slice(0, 20),
      B_list: heat.alerts.B.slice(0, 20),
      C_list: heat.alerts.C.slice(0, 20),
    },
    ambush: {
      D: heat.ambush.D.length, E: heat.ambush.E.length, F: heat.ambush.F.length,
      D_list: heat.ambush.D.slice(0, 20),
      E_list: heat.ambush.E.slice(0, 20),
      F_list: heat.ambush.F.slice(0, 20),
    },
    industries,
    warnings: heat.warnings ?? [],
  });
}
