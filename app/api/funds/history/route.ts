import { NextResponse } from "next/server";
import { getFundHistory } from "@/lib/providers/fundProvider";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// GET /api/funds/history?code=110022&range=1m|1y
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const range = (url.searchParams.get("range") as "1m" | "1y") || "1m";
  if (!code) return NextResponse.json({ error: "missing code" }, { status: 400 });
  const history = await getFundHistory(code, range);
  return NextResponse.json(history);
}
