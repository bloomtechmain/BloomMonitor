import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { SideNav, TopNav } from "@/components/nav";
import "./globals.css";

const plexSans = IBM_Plex_Sans({ variable: "--font-plex-sans", subsets: ["latin"], weight: ["400", "500", "600"] });
const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin"], weight: ["400", "500"] });

export const metadata: Metadata = {
  title: "BloomMonitor",
  description: "Inventory, cost and load monitoring across AWS accounts",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${plexSans.variable} ${plexMono.variable} h-full antialiased`}>
      <body className="flex min-h-full font-sans">
        <aside className="sticky top-0 hidden h-screen w-48 shrink-0 flex-col bg-side text-side-fg md:flex">
          <div className="px-4 py-4 text-[15px] font-semibold tracking-tight text-white">BloomMonitor</div>
          <div className="px-4 pb-1 text-[11px] uppercase tracking-wider text-side-fg/60">AWS</div>
          <SideNav />
        </aside>
        <div className="min-w-0 flex-1">
          <header className="flex items-center justify-between gap-4 bg-side px-4 py-3 text-side-fg md:hidden">
            <span className="font-semibold text-white">BloomMonitor</span>
            <TopNav />
          </header>
          <main className="mx-auto max-w-[1400px] px-4 py-5 md:px-6">{children}</main>
        </div>
      </body>
    </html>
  );
}
