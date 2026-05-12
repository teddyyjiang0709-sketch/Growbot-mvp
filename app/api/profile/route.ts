import { NextResponse } from "next/server";
import { store } from "@/lib/store";

export async function GET() {
  return NextResponse.json(await store.getProfile());
}

export async function POST(req: Request) {
  const profile = await req.json();
  await store.setProfile({ ...profile, completedOnboarding: true });
  return NextResponse.json({ ok: true });
}
