import { Suspense } from "react";
import { RunButton } from "@/components/buttons";
import { StackedDailyCost } from "@/components/charts";
import { CATALOG } from "@/lib/catalog";
import type { ResourceType } from "@/lib/config";
import { FIX_LABEL, suggestFixes } from "@/lib/fixes";
import { getResourceLoad, LOAD_STATUS } from "@/lib/load";
import { getAppCost, getOverview } from "@/lib/queries";
import { A, Badge, Card, Empty, fixHref, money, PageTitle, resourceHref, SetupNotice, Skeleton, Summary, Table, timeAgo } from "@/components/ui";

export default function OverviewPage() {
  return (
    <>
      <PageTitle
        title="Overview"
        sub="Spend, deployed resources and open alerts across all monitored accounts"
        actions={
          <div className="flex gap-2">
            <RunButton job="inventory" label="Refresh inventory" />
            <RunButton job="metrics" label="Check load" />
            <RunButton job="costs" label="Refresh costs" />
          </div>
        }
      />
      <Suspense fallback={<Skeleton />}>
        <Overview />
      </Suspense>
    </>
  );
}

async function Overview() {
  const data = await getOverview();
  if (!data) return <SetupNotice />;
  const { accounts, daily, topServices, resourceTypes } = data;

  const mtd = accounts.reduce((s, a) => s + a.mtd, 0);
  const last = accounts.reduce((s, a) => s + a.lastMonth, 0);
  const credits = accounts.reduce((s, a) => s + a.credits, 0);
  const forecast = accounts.reduce((s, a) => s + (a.forecast ?? a.mtd), 0);
  const critical = accounts.reduce((s, a) => s + a.critical, 0);
  const warning = accounts.reduce((s, a) => s + a.warning, 0);
  const resources = accounts.reduce((s, a) => s + a.resources, 0);
  const failing = accounts.filter((a) => a.errors.length).length;
  const load = await getResourceLoad();
  const appCost = await getAppCost();
  const attention = load.filter((r) => r.status === "overloaded" || r.status === "near");

  return (
    <div className="space-y-4">
      <Summary
        items={[
          { label: "Month to date", value: money(mtd), sub: `Last month ${money(last)}` },
          {
            label: "Credits used",
            value: money(credits),
            tone: credits ? "good" : undefined,
            sub: `You pay ${money(Math.max(mtd - credits, 0))} this month`,
          },
          { label: "Projected month", value: money(forecast), tone: last && forecast > last * 1.2 ? "warn" : undefined },
          { label: "Resources", value: resources.toLocaleString(), sub: `${accounts.length} accounts` },
          { label: "Critical alerts", value: critical, tone: critical ? "bad" : undefined },
          {
            label: "Warnings",
            value: warning,
            tone: warning ? "warn" : undefined,
            sub: failing ? <span className="text-bad">{failing} accounts with collector errors</span> : undefined,
          },
        ]}
      />

      <Card
        title={`Accounts (${accounts.length})`}
        actions={
          <A href="/settings/accounts">Add or manage accounts</A>
        }
      >
        <Table head={["Account", "Month to date", "Last month", "Projected", "Budget", "Resources", "Open alerts", "Last sync"]} numeric={[1, 2, 3, 4, 5]}>
          {accounts.map((a) => {
            const overBudget = a.budget != null && a.forecast != null && a.forecast > a.budget;
            return (
              <tr key={a.id}>
                <td>
                  <A href={`/accounts/${a.id}`}>{a.name}</A>
                  <span className="num ml-2 text-xs text-muted">{a.id}</span>
                </td>
                <td className="num text-right">{money(a.mtd)}</td>
                <td className="num text-right text-muted">{money(a.lastMonth)}</td>
                <td className={`num text-right ${overBudget ? "text-bad" : ""}`}>{money(a.forecast)}</td>
                <td className="num text-right text-muted">{money(a.budget, 0)}</td>
                <td className="num text-right">{a.resources}</td>
                <td className="whitespace-nowrap">
                  {a.critical > 0 && <span className="mr-3 text-bad">{a.critical} critical</span>}
                  {a.warning > 0 && <span className="text-warn">{a.warning} warning</span>}
                  {!a.critical && !a.warning && <span className="text-muted">none</span>}
                </td>
                <td className="text-xs">
                  {a.errors.length > 0 ? (
                    <span className="block max-w-72 truncate text-bad" title={a.errors.map((e) => `${e.job}: ${e.error}`).join("\n")}>
                      Error: {a.errors[0].error}
                    </span>
                  ) : (
                    <span className="text-muted">{timeAgo(a.lastSync)}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </Table>
      </Card>

      <Card
        title={`Resources needing attention (${attention.length})`}
        actions={<A href="/resources">All resources</A>}
      >
        {attention.length ? (
          <Table head={["Status", "Resource", "Account", "Why", "What to do"]}>
            {attention.slice(0, 8).map((r) => (
              <tr key={`${r.account_id}|${r.region}|${r.type}|${r.resource_id}`}>
                <td>
                  <Badge tone={LOAD_STATUS[r.status].tone}>{LOAD_STATUS[r.status].label}</Badge>
                </td>
                <td>
                  <A href={resourceHref(r.account_id, r.region, r.type, r.resource_id)}>{r.name ?? r.resource_id}</A>
                </td>
                <td>{r.account}</td>
                <td className="whitespace-normal">{r.reason}</td>
                <td className="whitespace-normal">
                  <span className="text-muted">{r.advice ?? "-"}</span>
                  {suggestFixes(r).map((k) => (
                    <span key={k} className="ml-3">
                      <A href={fixHref(r.account_id, r.region, r.type, r.resource_id, k)}>{FIX_LABEL[k]}</A>
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>
            All {load.filter((r) => r.values.length).length} measured resources are within their limits.
          </Empty>
        )}
        {attention.length > 8 && (
          <p className="mt-3 text-xs">
            <A href="/resources?status=attention">{attention.length - 8} more</A>
          </p>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Daily spend by account, last 30 days" className="lg:col-span-2">
          <StackedDailyCost rows={daily} />
        </Card>
        <Card title="Top services this month">
          {topServices.length ? (
            <Table head={["Service", "Cost"]} numeric={[1]}>
              {topServices.map((s) => (
                <tr key={s.service}>
                  <td className="max-w-56 truncate" title={s.service}>
                    {s.service}
                  </td>
                  <td className="num text-right">{money(s.total)}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty>No cost data yet.</Empty>
          )}
        </Card>
      </div>

      <Card title="Deployed resources by type">
        {resourceTypes.length ? (
          <Table head={["Type", "Count"]} numeric={[1]}>
            {resourceTypes.map((t) => (
              <tr key={t.type}>
                <td>{CATALOG[t.type as ResourceType]?.label ?? t.type}</td>
                <td className="num text-right">{t.n}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No resources discovered yet. Use Refresh inventory.</Empty>
        )}
      </Card>

      <p className="text-xs text-muted">
        BloomMonitor&apos;s own AWS cost this month: <span className="num">{money(appCost.mtd)}</span>, projected{" "}
        <span className="num">{money(appCost.projected)}</span>. <A href="/settings/accounts">Details and check intervals</A>
      </p>
    </div>
  );
}
