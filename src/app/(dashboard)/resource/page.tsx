import { Suspense } from "react";
import { MetricChart } from "@/components/charts";
import { A, Badge, Card, Empty, fixHref, PageTitle, Skeleton, timeAgo } from "@/components/ui";
import { CATALOG } from "@/lib/catalog";
import { accountName } from "@/lib/accounts";
import { loadConfig, type ResourceType } from "@/lib/config";
import { FIX_LABEL, FIXES_BY_TYPE } from "@/lib/fixes";
import { autoFixPaused, policiesFor } from "@/lib/fixes/auto";
import { autoChoices } from "../automation/choices";
import { AutoPolicyForm, PolicyActions } from "../automation/forms";
import { getResource } from "@/lib/queries";
import { fetchResourceMetrics } from "@/lib/collectors/metrics";

export default function ResourcePage({ searchParams }: PageProps<"/resource">) {
  return (
    <Suspense fallback={<Skeleton />}>
      <Resource searchParams={searchParams} />
    </Suspense>
  );
}

async function Resource({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const [account, region, type, id] = ["account", "region", "type", "id"].map((k) => String(sp[k] ?? ""));
  const { resource, points: stored, alerts } = await getResource(account, region, type, id);
  // Only a few metrics are collected in the background; the full set is read now (a fraction of a cent).
  let points = stored;
  let live = false;
  if (resource) {
    try {
      const fresh = await fetchResourceMetrics(account, region, type as ResourceType, id);
      if (fresh.length) [points, live] = [fresh, true];
    } catch {
      // fall back to the stored metrics
    }
  }
  const def = CATALOG[type as ResourceType];
  const rules = loadConfig().alert_rules.filter((r) => r.resource_type === type);

  if (!resource || !def) {
    return (
      <Card>
        <Empty>Resource not found. It may have been deleted; inventory refreshes hourly.</Empty>
      </Card>
    );
  }

  const details = resource.details ? (JSON.parse(resource.details) as Record<string, unknown>) : {};
  const policies = policiesFor(account, region, type, id);
  const choices = autoChoices(type, resource.size, details, policies);

  return (
    <div className="space-y-4">
      <PageTitle
        crumbs={
          <>
            <A href="/">Overview</A> / <A href={`/accounts/${account}`}>{accountName(account)}</A> / {def.label}
          </>
        }
        title={resource.name || id}
        sub={`${region}, last seen ${timeAgo(resource.last_seen)}. Charts: ${live ? "last 24 hours, read live from CloudWatch" : "stored metrics"}`}
        actions={
          <div className="flex items-center gap-4 text-[13px]">
            {(FIXES_BY_TYPE[type] ?? []).map((k) => (
              <A key={k} href={fixHref(account, region, type, id, k)}>
                {FIX_LABEL[k]}
              </A>
            ))}
            <Badge>{resource.state}</Badge>
          </div>
        }
      />

      <Card>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[13px] sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted">ID</dt>
            <dd className="num break-all">{id}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Size</dt>
            <dd>{resource.size ?? "-"}</dd>
          </div>
          {Object.entries(details).map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-muted">{k}</dt>
              <dd className="break-all">{String(v ?? "-")}</dd>
            </div>
          ))}
        </dl>
      </Card>

      {choices.length > 0 && (
        <Card title="Automatic fix" actions={<A href="/automation">All automatic fixes</A>}>
          {autoFixPaused() && <p className="mb-2 text-[13px] text-warn">All automatic fixes are paused on the Automation page.</p>}
          {policies.length > 0 && (
            <ul className="mb-3 space-y-1 border-b border-line pb-3 text-[13px]">
              {policies.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-3">
                  <Badge tone={p.enabled ? "good" : "muted"}>{p.enabled ? "On" : "Paused"}</Badge>
                  <span>
                    {FIX_LABEL[p.kind]}
                    {p.max_value && <> up to <span className="num">{p.max_value}</span></>}, cooldown {p.cooldown_minutes} min
                  </span>
                  <span className="text-xs text-muted">{p.last_result}</span>
                  <PolicyActions id={p.id} enabled={!!p.enabled} />
                </li>
              ))}
            </ul>
          )}
          <p className="mb-3 text-[13px] text-muted">
            Let BloomMonitor apply this fix by itself when this resource&apos;s alert fires, one step at a time and never above the limit.
          </p>
          <AutoPolicyForm target={{ account, region, type, id }} choices={choices} />
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {def.metrics.map((m) => {
          const series = points.filter((p) => p.metric === m.key);
          const rule = rules.find((r) => r.metric === m.key);
          return (
            <Card key={m.key} title={`${m.key}${m.unit ? ` (${m.unit})` : ""}`} actions={rule && <span className="text-xs text-muted">alert {rule.op} {rule.threshold}</span>}>
              {series.length ? <MetricChart points={series} unit={m.unit} threshold={rule?.threshold} /> : <Empty>No datapoints.</Empty>}
            </Card>
          );
        })}
      </div>

      <Card title="Alert history">
        {alerts.length ? (
          <ul className="space-y-1.5 text-[13px]">
            {alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline gap-2">
                <Badge>{a.status === "open" ? a.severity : "resolved"}</Badge>
                <span className="font-medium">{a.rule}</span>
                <span>{a.message}</span>
                <span className="text-xs text-muted">{timeAgo(a.opened_at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No alerts for this resource.</Empty>
        )}
      </Card>
    </div>
  );
}
