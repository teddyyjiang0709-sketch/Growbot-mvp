"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Briefcase, Newspaper, UserCircle2, Sprout } from "lucide-react";

const NAV = [
  { href: "/dashboard", label: "首页", icon: LayoutDashboard },
  { href: "/portfolio", label: "持仓", icon: Briefcase },
  { href: "/news", label: "热点资讯", icon: Newspaper },
  { href: "/settings", label: "投资风格", icon: UserCircle2 },
];

export default function Nav() {
  const path = usePathname();
  return (
    <nav className="fixed bottom-0 left-0 right-0 bg-white border-t border-slate-100 z-50 md:hidden">
      <div className="flex">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = path === href;
          return (
            <Link key={href} href={href} className={`flex-1 flex flex-col items-center py-2 gap-0.5 text-xs transition-colors ${active ? "text-sky-600" : "text-slate-400"}`}>
              <Icon size={20} />
              {label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export function SideNav() {
  const path = usePathname();
  return (
    <aside className="hidden md:flex flex-col w-56 bg-white border-r border-slate-100 min-h-screen p-4 gap-1">
      <div className="flex items-center gap-2 mb-8 px-2 pt-2">
        <div className="w-9 h-9 bg-gradient-to-br from-sky-500 to-blue-600 rounded-xl flex items-center justify-center shadow-sm">
          <Sprout size={18} className="text-white" />
        </div>
        <div className="flex flex-col">
          <span className="font-bold text-slate-800 leading-tight">GrowBot</span>
          <span className="text-[10px] text-slate-400 leading-tight">养基场</span>
        </div>
      </div>
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = path === href;
        return (
          <Link key={href} href={href} className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${active ? "bg-sky-50 text-sky-700" : "text-slate-600 hover:bg-slate-50"}`}>
            <Icon size={18} />
            {label}
          </Link>
        );
      })}
    </aside>
  );
}
