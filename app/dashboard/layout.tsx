import Nav, { SideNav } from "@/components/Nav";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <SideNav />
      <main className="flex-1 pb-20 md:pb-0 overflow-auto">
        {children}
      </main>
      <Nav />
    </div>
  );
}
