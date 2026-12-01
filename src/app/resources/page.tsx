import Link from "next/link";
import { Suspense } from "react";
import { RunButton } from "@/components/buttons";
import { A, Badge, Card, Empty, fixHref, PageTitle, resourceHref, SetupNotice, Skeleton, Table } from "@/components/ui";
import { getAccounts } from "@/lib/accounts";
import { CATALOG } from "@/lib/catalog";
import { loadConfig, type ResourceType } from "@/lib/config";
import { FIX_LABEL, suggestFixes } from "@/lib/fixes";
import { listPolicies } from "@/lib/fixes/auto";
import { getResourceLoad, LOAD_STATUS, type LoadStatus, type LoadValue, type ResourceLoad } from "@/lib/load";

export default function ResourcesPage({ searchParams }: PageProps<"/resources">) {
  return (
    <>
      <PageTitle
        title="Resources"
        sub="Current load of every resource in every account, compared with the alert limits. Busiest first."
        actions={<RunButton job="metrics" label="Check load now" />}
      />
      <Suspense fallback={<Skeleton />}>
        <Resources searchParams={searchParams} />
      </Suspense>
    </>
  );
}

const fmt = (v: number, unit: string) =>
  `${Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : Math.round(v * 10) / 10}${unit === "%" ? "%" : unit ? ` ${unit}` : ""}`;

function Value({ v }: { v: LoadValue }) {
  const color = v.level === "bad" ? "text-bad" : v.level === "warn" ? "text-warn" : "";
  const bar = v.unit === "%" && !v.lowIsBad;
  return (
    <div className="flex items-center gap-2 whitespace-nowrap">
      <span className="w-24 text-muted">{v.label}</span>
      {bar && (
        <span className="inline-block h-1.5 w-16 bg-sub">
          <span
            className={`block h-full ${v.level === "bad" ? "bg-bad" : v.level === "warn" ? "bg-warn" : "bg-accent"}`}
            style={{ width: `${Math.min(Math.max(v.now, 0), 100)}%` }}
          />
        </span>
      )}
      <span className={`num w-20 ${color}`}>{fmt(v.now, v.unit)}</span>
      <span className="num text-xs text-muted">
        {v.lowIsBad ? "24h low" : "24h peak"} {fmt(v.worst, v.unit)}
      </span>
    </div>
  );
}

function FixLinks({ r }: { r: ResourceLoad }) {
  const fixes = suggestFixes(r);
  if (!fixes.length) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-x-3">
      {fixes.map((k) => (
        <A key={k} href={fixHref(r.account_id, r.region, r.type, r.resource_id, k)}>
          {FIX_LABEL[k]}
        </A>
      ))}
    </div>
  );
}

async function Resources({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const [account, type, status, q] = ["account", "type", "status", "q"].map((k) => String(sp[k] ?? ""));
  const accounts = getAccounts();
  if (!accounts.length) return <SetupNotice />;
  const { schedule } = loadConfig();

  const all = await getResourceLoad();
  const automated = new Set(listPolicies().filter((p) => p.enabled).map((p) => `${p.account_id}|${p.region}|${p.type}|${p.resource_id}`));
  const scoped = all.filter((r) => (!account || r.account_id === account) && (!type || r.type === type));
  const needle = q.toLowerCase();
  const rows = scoped.filter(
    (r) =>
      (!status || (status === "attention" ? r.status === "overloaded" || r.status === "near" : r.status === status)) &&
      (!needle || `${r.name ?? ""} ${r.resource_id} ${r.size ?? ""}`.toLowerCase().includes(needle)),
  );

  const counts = new Map<LoadStatus, number>();
  for (const r of scoped) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  const types = [...new Set(all.map((r) => r.type))].sort();
  const href = (s: string) => {
    const p = new URLSearchParams(Object.entries({ account, type, status: s, q }).filter(([, v]) => v));
    return `/resources${p.size ? `?${p}` : ""}`;
  };

  const tabs: { key: string; label: string; n: number; tone?: string }[] = [
    { key: "", label: "All", n: scoped.length },
    { key: "attention", label: "Needs attention", n: (counts.get("overloaded") ?? 0) + (counts.get("near") ?? 0), tone: "text-bad" },
    ...(Object.keys(LOAD_STATUS) as LoadStatus[])
      .filter((s) => counts.get(s))
      .map((s) => ({ key: s, label: LOAD_STATUS[s].label, n: counts.get(s)! })),
  ];

  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-3 rounded-sm border border-line bg-panel p-3 text-[13px]">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">Account</span>
          <select name="account" defaultValue={account} className="min-w-44 rounded-sm border border-line bg-bg px-2 py-1">
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">Type</span>
          <select name="type" defaultValue={type} className="min-w-44 rounded-sm border border-line bg-bg px-2 py-1">
            <option value="">All types</option>
            {types.map((t) => (
              <option key={t} value={t}>
                {CATALOG[t as ResourceType]?.label ?? t}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">Name or ID</span>
          <input name="q" defaultValue={q} className="w-48 rounded-sm border border-line bg-bg px-2 py-1" />
        </label>
        {status && <input type="hidden" name="status" value={status} />}
        <button className="rounded-sm border border-line bg-sub px-3 py-1 hover:bg-line">Filter</button>
        {(account || type || q || status) && <A href="/resources">Clear</A>}
      </form>

      <nav className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line text-[13px]">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={href(t.key)}
            className={`-mb-px border-b-2 pb-2 ${status === t.key ? "border-accent font-medium" : "border-transparent text-muted hover:text-fg"}`}
          >
            {t.label} <span className={`num ${t.n && t.tone ? t.tone : ""}`}>{t.n}</span>
          </Link>
        ))}
      </nav>

      <Card title={`${rows.length} resources`}>
        {rows.length ? (
          <Table head={["Status", "Resource", "Account", "Type", "Region", "Size", "Load now", "Why / what to do"]}>
            {rows.map((r) => (
              <tr key={`${r.account_id}|${r.region}|${r.type}|${r.resource_id}`} className="align-top">
                <td>
                  <Badge tone={LOAD_STATUS[r.status].tone}>{LOAD_STATUS[r.status].label}</Badge>
                </td>
                <td>
                  {r.type === "s3" ? (
                    r.name ?? r.resource_id
                  ) : (
                    <A href={resourceHref(r.account_id, r.region, r.type, r.resource_id)}>{r.name ?? r.resource_id}</A>
                  )}
                  {automated.has(`${r.account_id}|${r.region}|${r.type}|${r.resource_id}`) && (
                    <span className="ml-2 rounded-sm border border-line px-1 text-[11px] text-muted" title="Scales up by itself (see Automation)">
                      auto
                    </span>
                  )}
                  {r.name && r.name !== r.resource_id && <div className="num text-xs text-muted">{r.resource_id}</div>}
                </td>
                <td>
                  <A href={`/accounts/${r.account_id}`}>{r.account}</A>
                </td>
                <td className="text-muted">{CATALOG[r.type as ResourceType]?.label ?? r.type}</td>
                <td className="text-muted">{r.region}</td>
                <td className="num">{r.size ?? "-"}</td>
                <td>
                  {r.values.length ? (
                    <div className="space-y-0.5">
                      {r.values.map((v) => (
                        <Value key={v.key} v={v} />
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted">{r.status === "unmeasured" ? "No free load metrics" : r.state ?? "-"}</span>
                  )}
                </td>
                <td className="max-w-96 whitespace-normal">
                  {r.reason && <div className={r.status === "overloaded" ? "text-bad" : r.status === "near" ? "text-warn" : ""}>{r.reason}</div>}
                  {r.advice && <div className="text-muted">{r.advice}</div>}
                  {!r.reason && !r.advice && <span className="text-muted">-</span>}
                  <FixLinks r={r} />
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>{scoped.length ? "No resources match these filters." : "No resources discovered yet. Inventory refreshes hourly."}</Empty>
        )}
      </Card>

      <p className="text-xs text-muted">
        Limits come from the alert rules. Values are from CloudWatch basic monitoring. To keep CloudWatch costs low, resources near a
        limit are checked every {schedule.fast_metrics_minutes} minutes, normal ones every {schedule.metrics_minutes} and idle ones every{" "}
        {schedule.idle_metrics_minutes} (change this on the <A href="/settings/accounts">Accounts</A> page). EC2 memory and disk usage are
        not included: AWS only reports them with the CloudWatch agent, which is a paid custom metric.
      </p>
    </div>
  );
}
