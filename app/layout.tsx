import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "GrowBot 养基场 · 智能基金投顾",
  description: "GrowBot（养基场）—— 你的智能基金投顾助手",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen bg-slate-50">{children}</body>
    </html>
  );
}
