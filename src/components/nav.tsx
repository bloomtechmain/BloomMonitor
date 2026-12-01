"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/resources", label: "Resources" },
  { href: "/costs", label: "Costs" },
  { href: "/alerts", label: "Alerts" },
  { href: "/automation", label: "Automation" },
  { href: "/changes", label: "Changes" },
  { href: "/settings/accounts", label: "Accounts" },
];

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/" || pathname.startsWith("/accounts") || pathname === "/resource";
  return pathname.startsWith(href);
}

function SideLinks({ pathname }: { pathname: string }) {
  return (
    <nav className="flex flex-col text-[13px]">
      {NAV.map((n) => (
        <Link
          key={n.href}
          href={n.href}
          className={`border-l-2 px-4 py-2 ${
            isActive(pathname, n.href)
              ? "border-accent bg-side-active text-white"
              : "border-transparent hover:bg-side-active hover:text-white"
          }`}
        >
          {n.label}
        </Link>
      ))}
    </nav>
  );
}

function TopLinks({ pathname }: { pathname: string }) {
  return (
    <nav className="flex gap-4 text-[13px]">
      {NAV.map((n) => (
        <Link key={n.href} href={n.href} className={isActive(pathname, n.href) ? "text-white" : "hover:text-white"}>
          {n.label}
        </Link>
      ))}
    </nav>
  );
}

function CurrentSideLinks() {
  return <SideLinks pathname={usePathname()} />;
}

function CurrentTopLinks() {
  return <TopLinks pathname={usePathname()} />;
}

// The active-link highlight reads the URL, which must sit inside <Suspense>;
// the fallback shows the same links without a highlight.
export function SideNav() {
  return (
    <Suspense fallback={<SideLinks pathname="" />}>
      <CurrentSideLinks />
    </Suspense>
  );
}

export function TopNav() {
  return (
    <Suspense fallback={<TopLinks pathname="" />}>
      <CurrentTopLinks />
    </Suspense>
  );
}
