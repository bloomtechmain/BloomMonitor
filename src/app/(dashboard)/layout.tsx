import { SideNav, TopNav } from "@/components/nav";
import { logout } from "../login/actions";

function LogoutButton({ className }: { className: string }) {
  return (
    <form action={logout}>
      <button type="submit" className={className}>
        Log out
      </button>
    </form>
  );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <aside className="sticky top-0 hidden h-screen w-48 shrink-0 flex-col bg-side text-side-fg md:flex">
        <div className="px-4 py-4 text-[15px] font-semibold tracking-tight text-white">BloomMonitor</div>
        <div className="px-4 pb-1 text-[11px] uppercase tracking-wider text-side-fg/60">AWS</div>
        <SideNav />
        <div className="mt-auto border-t border-side-active px-4 py-3">
          <LogoutButton className="text-[13px] hover:text-white" />
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="flex items-center justify-between gap-4 bg-side px-4 py-3 text-side-fg md:hidden">
          <span className="font-semibold text-white">BloomMonitor</span>
          <div className="flex items-center gap-4">
            <TopNav />
            <LogoutButton className="text-[13px] hover:text-white" />
          </div>
        </header>
        <main className="mx-auto max-w-[1400px] px-4 py-5 md:px-6">{children}</main>
      </div>
    </>
  );
}
