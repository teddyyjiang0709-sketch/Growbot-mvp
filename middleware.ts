// 每个访客自动发一个 uid cookie，1 年有效。
// 所有 /api/* 路由通过这个 cookie 找到对应用户的 store 数据，实现多用户隔离。
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

export function middleware(req: NextRequest) {
  const res = NextResponse.next();
  if (!req.cookies.get("uid")) {
    const uid = crypto.randomUUID();
    res.cookies.set("uid", uid, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 60 * 60 * 24 * 365,
      path: "/",
    });
  }
  return res;
}

// 静态资源不走中间件，提升性能
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico)$).*)"],
};
