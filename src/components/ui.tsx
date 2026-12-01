import Link from "next/link";
import type { ReactNode } from "react";

export const money = (n: number | null | undefined, digits = 2) =>
  n == null ? "-" : `$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

export const num = (n: number | undefined) =>
  n == null ? "-" : Math.abs(n) >= 100 ? Math.round(n).toLocaleString() : (Math.round(n * 100) / 100).toString();

export function timeAgo(iso: string | null | undefined) {
  if (!iso) return "never";
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function resourceHref(account: string, region: string, type: string, id: string) {
  const q = new URLSearchParams({ account, region, type, id });
  return `/resource?${q}`;
}

export function fixHref(account: string, region: string, type: string, id: string, kind: string) {
  const q = new URLSearchParams({ account, region, type, id, kind });
  return `/fix?${q}`;
}

export function Card({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-sm border border-line bg-panel ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-3 border-b border-line bg-sub px-3 py-2">
          <h2 className="text-[13px] font-semibold">{title}</h2>
          {actions}
        </header>
      )}
      <div className="p-3">{children}</div>
    </section>
  );
}

/** A row of key figures separated by dividers. */
export function Summary({ items }: { items: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone }[] }) {
  return (
    <dl className="grid grid-cols-2 rounded-sm border border-line bg-panel sm:grid-cols-3 lg:grid-cols-6 [&>div]:border-line [&>div]:border-b lg:[&>div]:border-b-0 lg:[&>div:not(:last-child)]:border-r">
      {items.map((i) => (
        <div key={i.label} className="px-4 py-3">
          <dt className="text-[11px] font-medium uppercase tracking-wider text-muted">{i.label}</dt>
          <dd className={`num mt-1 text-lg ${i.tone ? TONE_TEXT[i.tone] : ""}`}>{i.value}</dd>
          {i.sub && <dd className="mt-0.5 text-xs text-muted">{i.sub}</dd>}
        </div>
      ))}
    </dl>
  );
}

type Tone = "bad" | "warn" | "good" | "muted";
const TONE_TEXT: Record<Tone, string> = { bad: "text-bad", warn: "text-warn", good: "text-good", muted: "text-muted" };
const TONE_BG: Record<Tone, string> = { bad: "bg-bad", warn: "bg-warn", good: "bg-good", muted: "bg-muted" };

const STATUS_TONE: Record<string, Tone> = {
  critical: "bad",
  failed: "bad",
  warning: "warn",
  resolved: "good",
  ok: "good",
  running: "good",
  available: "good",
  active: "good",
  inservice: "good",
};

/** Status text with a small square marker. Tone is derived from the text unless given. */
export function Badge({ children, tone }: { children: string | null | undefined; tone?: Tone }) {
  const t = tone ?? STATUS_TONE[(children ?? "").toLowerCase()] ?? "muted";
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px]">
      <span className={`inline-block h-2 w-2 ${TONE_BG[t]}`} />
      {children ?? "-"}
    </span>
  );
}

export function Table({ head, children, numeric = [] }: { head: ReactNode[]; children: ReactNode; numeric?: number[] }) {
  return (
    <div className="-mx-3 -my-3 overflow-x-auto">
      <table className="w-full min-w-max text-[13px]">
        <thead>
          <tr className="border-b border-line bg-sub text-left text-[12px] text-muted">
            {head.map((h, i) => (
              <th key={i} className={`px-3 py-1.5 font-medium ${numeric.includes(i) ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line [&_td]:px-3 [&_td]:py-1.5 [&_tr:hover]:bg-sub">{children}</tbody>
      </table>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-4 text-center text-[13px] text-muted">{children}</p>;
}

export function SetupNotice() {
  return (
    <Card title="No accounts yet">
      <p className="text-[13px]">
        Add your first AWS account on the <A href="/settings/accounts">Accounts</A> page, or turn on automatic discovery from AWS
        Organizations there.
      </p>
    </Card>
  );
}

export function PageTitle({ title, sub, actions, crumbs }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; crumbs?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3 border-b border-line pb-3">
      <div className="min-w-0">
        {crumbs && <div className="mb-1 text-xs text-muted">{crumbs}</div>}
        <h1 className="text-lg font-semibold">{title}</h1>
        {sub && <p className="mt-0.5 text-[13px] text-muted">{sub}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Skeleton() {
  return <div className="h-64 animate-pulse rounded-sm border border-line bg-panel" />;
}

export function A({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="text-accent hover:underline">
      {children}
    </Link>
  );
}
