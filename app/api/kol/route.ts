import { NextResponse } from "next/server";
import { store, type KolOpinion } from "@/lib/store";
import { analyzeKolOpinion } from "@/lib/claude";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const filter = url.searchParams.get("filter"); // 'personal' | 'all'
  const all = await store.getKolOpinions();

  if (filter !== "personal") return NextResponse.json(all);

  const profile = await store.getProfile();
  const positions = await store.getPositions();
  if (!profile || (positions.length === 0 && (profile.followedKols ?? []).length === 0 && (profile.preferredSectors ?? []).length === 0)) {
    // 没有任何个性化信号，原样返回
    return NextResponse.json(all);
  }

  // 个性化关键词集
  const fundNames = new Set<string>();
  const fundCodes = new Set<string>();
  positions.forEach((p) => {
    fundNames.add(p.name);
    fundNames.add(p.name.slice(0, 4));
    fundCodes.add(p.code);
  });
  const sectors = new Set<string>([...positions.map((p) => p.sector), ...(profile.preferredSectors ?? [])]);
  const kolNames = new Set<string>((profile.followedKols ?? []).map((k) => k.name));

  const filtered = all.filter((o) => {
    const c = o.content;
    if (kolNames.has(o.kol)) return true;
    for (const n of fundNames) if (n && c.includes(n)) return true;
    for (const code of fundCodes) if (code && c.includes(code)) return true;
    for (const s of sectors) if (s && s !== "综合" && c.includes(s)) return true;
    return false;
  });
  return NextResponse.json(filtered);
}

export async function POST(req: Request) {
  const body = await req.json();
  const analysis = await analyzeKolOpinion(body.content, body.kol);
  const opinion: KolOpinion = {
    kol: body.kol,
    platform: body.platform || "其他",
    content: body.content,
    sentiment: analysis.sentiment,
    topics: analysis.topics,
    manualInput: true,
  };
  await store.addKolOpinion(opinion);
  return NextResponse.json(opinion);
}
