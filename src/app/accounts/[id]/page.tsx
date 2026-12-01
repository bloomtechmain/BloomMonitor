import { notFound } from "next/navigation";
import { Suspense } from "react";
import { StackedDailyCost } from "@/components/charts";
import { A, Badge, Card, Empty, money, num, PageTitle, resourceHref, Skeleton, Table } from "@/components/ui";
import { CATALOG } from "@/lib/catalog";
import type { ResourceType } from "@/lib/config";
import { getAccount } from "@/lib/queries";

export default function AccountPage({ params }: PageProps<"/accounts/[id]">) {
  return (
    <Suspense fallback={<Skeleton />}>
      <Account params={params} />
    </Suspense>
  );
}

async function Account({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getAccount(id);
  if (!data) notFound();
  const { account, services, credits, resources, daily, alerts } = data;

  const mtd = services.reduce((s, x) => s + x.mtd, 0);
  const byType = new Map<string, typeof resources>();
  for (const r of resources) byType.set(r.type, [...(byType.get(r.type) ?? []), r]);

  return (
    <div className="space-y-4">
      <PageTitle
        crumbs={<A href="/">Overview</A>}
        title={account.name}
        sub={<><span className="num">{account.id}</span>, {resources.length} resources, {money(mtd)} this month{credits.mtd > 0 && <>, {money(credits.mtd)} covered by credits</>}</>}
      />

      {alerts.length > 0 && (
        <Card title={`Open alerts (${alerts.length})`}>
          <Table head={["Severity", "Rule", "Details", "Suggested action"]}>
            {alerts.map((a) => (
              <tr key={a.id}>
                <td>
                  <Badge>{a.severity}</Badge>
                </td>
                <td>{a.rule}</td>
                <td className="whitespace-normal">{a.message}</td>
                <td className="whitespace-normal text-muted">{a.advice ?? "-"}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Daily spend by service, last 30 days" className="lg:col-span-2">
          <StackedDailyCost rows={daily.map((d) => ({ day: d.day, series: d.service, total: d.total }))} />
        </Card>
        <Card title="Services billed">
          {services.length ? (
            <Table head={["Service", "This month", "Last month"]} numeric={[1, 2]}>
              {services.map((s) => (
                <tr key={s.service}>
                  <td className="max-w-48 truncate" title={s.service}>
                    {s.service}
                  </td>
                  <td className="num text-right">{money(s.mtd)}</td>
                  <td className="num text-right text-muted">{money(s.last_month)}</td>
                </tr>
              ))}
              {(credits.mtd > 0 || credits.last_month > 0) && (
                <tr>
                  <td className="text-good">Credits applied</td>
                  <td className="num text-right text-good">-{money(credits.mtd)}</td>
                  <td className="num text-right text-muted">-{money(credits.last_month)}</td>
                </tr>
              )}
            </Table>
          ) : (
            <Empty>No cost data yet.</Empty>
          )}
        </Card>
      </div>

      {[...byType].map(([type, list]) => {
        const def = CATALOG[type as ResourceType];
        const metricCols = def?.metrics.slice(0, 4) ?? [];
        return (
          <Card key={type} title={`${def?.label ?? type} (${list.length})`}>
            <Table
              head={["Name", "Region", "State", "Size", ...metricCols.map((m) => `${m.key}${m.unit ? ` (${m.unit})` : ""}`)]}
              numeric={metricCols.map((_, i) => i + 4)}
            >
              {list.map((r) => (
                <tr key={`${r.region}|${r.resource_id}`}>
                  <td>
                    {def?.metrics.length ? (
                      <A href={resourceHref(account.id, r.region, r.type, r.resource_id)}>{r.name || r.resource_id}</A>
                    ) : (
                      r.name || r.resource_id
                    )}
                    {r.name && r.name !== r.resource_id && <span className="num ml-2 text-xs text-muted">{r.resource_id}</span>}
                  </td>
                  <td className="text-muted">{r.region}</td>
                  <td>
                    <Badge>{r.state}</Badge>
                  </td>
                  <td className="text-muted">{r.size ?? "-"}</td>
                  {metricCols.map((m) => (
                    <td key={m.key} className="num text-right">
                      {num(r.metrics[m.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </Table>
          </Card>
        );
      })}
      {!resources.length && (
        <Card>
          <Empty>No resources discovered yet in this account.</Empty>
        </Card>
      )}
    </div>
  );
}
