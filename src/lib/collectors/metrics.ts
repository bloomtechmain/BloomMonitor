import { CloudWatchClient, GetMetricDataCommand, type MetricDataQuery } from "@aws-sdk/client-cloudwatch";
import { clientConfig, errorMessage } from "../aws";
import { backgroundMetrics, CATALOG, type MetricDef } from "../catalog";
import { loadConfig, type ResourceType } from "../config";
import { all, recordRun, recordUsage, run, transaction } from "../db";
import { autoFixKeys } from "../fixes/auto";
import { computeResourceLoad, type LoadStatus } from "../load";

const PERIOD = 300; // 5 minutes: the resolution of free basic monitoring
const MAX_QUERIES = 500; // GetMetricData limit per request
// CloudWatch publishes basic metrics a few minutes late, so each read overlaps the previous one.
const OVERLAP_MS = 15 * 60_000;
const MAX_LOOKBACK_MS = 3 * 3600_000;

interface Target {
  type: ResourceType;
  resourceId: string;
  def: MetricDef;
}

// When each resource was last read. Kept in memory: after a restart everything is read once.
const state = globalThis as unknown as { bloomLastRead?: Map<string, number> };
state.bloomLastRead ??= new Map();
const lastRead = state.bloomLastRead;

/** How often a resource is read, by its current load status. null means never (nothing to read). */
function intervalMinutes(status: LoadStatus | undefined): number | null {
  const s = loadConfig().schedule;
  switch (status) {
    case "overloaded":
    case "near":
      return s.fast_metrics_minutes;
    case "underused":
    case "nodata":
      return s.idle_metrics_minutes;
    case "stopped":
    case "unmeasured":
      return null;
    default:
      return s.metrics_minutes;
  }
}

/**
 * Reads load metrics for the resources in an account that are due. GetMetricData costs $0.01 per
 * 1,000 metrics requested (not covered by the free tier), and the cost scales with metrics x reads,
 * not datapoints. So busy resources are read often, quiet ones rarely, and each read covers the
 * time since the previous one: no datapoints are lost, alerts on quiet resources just arrive later.
 */
export async function collectMetrics(accountId: string): Promise<void> {
  const errors: string[] = [];
  const resources = all<{ region: string; type: ResourceType; resource_id: string; size: string | null }>(
    "SELECT region, type, resource_id, size FROM resources WHERE account_id=? AND region!='global' AND (state IS NULL OR state NOT IN ('stopped','stopping','deleting'))",
    accountId,
  );
  const status = new Map(
    computeResourceLoad()
      .filter((r) => r.account_id === accountId)
      .map((r) => [`${r.region}|${r.type}|${r.resource_id}`, r.status]),
  );
  const ruleMetrics = new Set(loadConfig().alert_rules.map((r) => `${r.resource_type}:${r.metric}`));
  // Resources allowed to scale themselves are always checked at the fast interval, so a spike is caught quickly.
  const automated = autoFixKeys();
  const now = Date.now();

  // Group due resources by region and by how far back to read, so one request covers each group.
  const groups = new Map<string, { region: string; since: number; keys: string[]; targets: Target[] }>();
  for (const r of resources) {
    const key = `${accountId}|${r.region}|${r.type}|${r.resource_id}`;
    const s = status.get(`${r.region}|${r.type}|${r.resource_id}`);
    const every = automated.has(key) && s !== "stopped" ? loadConfig().schedule.fast_metrics_minutes : intervalMinutes(s);
    const last = lastRead.get(key);
    if (every == null || (last && now - last < every * 60_000 - 30_000)) continue;
    const since = Math.max(last ? last - OVERLAP_MS : now - 30 * 60_000, now - MAX_LOOKBACK_MS);
    const bucket = `${r.region}|${Math.round((now - since) / OVERLAP_MS)}`;
    const g = groups.get(bucket) ?? { region: r.region, since, keys: [], targets: [] };
    g.since = Math.min(g.since, since);
    g.keys.push(key);
    for (const def of backgroundMetrics(r.type, r.size, ruleMetrics)) g.targets.push({ type: r.type, resourceId: r.resource_id, def });
    groups.set(bucket, g);
  }

  await Promise.all(
    [...groups.values()].map(async (g) => {
      try {
        const rows = await fetchMetrics(accountId, g.region, g.targets, new Date(g.since), new Date(now));
        save(accountId, g.region, rows);
        for (const k of g.keys) lastRead.set(k, now);
      } catch (e) {
        errors.push(`${g.region}: ${errorMessage(e)}`);
      }
    }),
  );
  recordRun("metrics", accountId, errors.length ? errors.join(" | ") : undefined);
}

async function fetchMetrics(accountId: string, region: string, targets: Target[], start: Date, end: Date) {
  const cw = new CloudWatchClient(clientConfig(accountId, region));
  const rows: [Target, string, number][] = [];

  for (let i = 0; i < targets.length; i += MAX_QUERIES) {
    const chunk = targets.slice(i, i + MAX_QUERIES);
    const queries: MetricDataQuery[] = chunk.map((t, idx) => ({
      Id: `m${idx}`,
      MetricStat: {
        Metric: {
          Namespace: CATALOG[t.type].namespace,
          MetricName: t.def.name,
          Dimensions: CATALOG[t.type].dimensions!(t.resourceId),
        },
        Period: PERIOD,
        Stat: t.def.stat,
      },
      ReturnData: true,
    }));

    let NextToken: string | undefined;
    do {
      const resp = await cw.send(new GetMetricDataCommand({ MetricDataQueries: queries, StartTime: start, EndTime: end, NextToken }));
      recordUsage("cloudwatch_metrics", queries.length);
      for (const result of resp.MetricDataResults ?? []) {
        const target = chunk[Number(result.Id!.slice(1))];
        result.Timestamps?.forEach((ts, k) => {
          rows.push([target, ts.toISOString(), (result.Values![k] ?? 0) * (target.def.scale ?? 1)]);
        });
      }
      NextToken = resp.NextToken;
    } while (NextToken);
  }
  return rows;
}

function save(accountId: string, region: string, rows: [Target, string, number][]) {
  transaction(() => {
    for (const [t, ts, value] of rows) {
      run("INSERT OR REPLACE INTO metrics VALUES (?,?,?,?,?,?,?)", accountId, region, t.type, t.resourceId, t.def.key, ts, value);
    }
  });
}

/**
 * Every metric of one resource for the last `hours`, read from CloudWatch when its page is opened.
 * A handful of metrics per view costs a fraction of a cent.
 */
export async function fetchResourceMetrics(accountId: string, region: string, type: ResourceType, resourceId: string, hours = 24) {
  const targets = (CATALOG[type]?.metrics ?? []).map((def) => ({ type, resourceId, def }));
  if (!targets.length || !CATALOG[type].namespace) return [];
  const end = new Date();
  const rows = await fetchMetrics(accountId, region, targets, new Date(end.getTime() - hours * 3600_000), end);
  return rows.map(([t, ts, value]) => ({ metric: t.def.key, ts, value })).sort((a, b) => a.ts.localeCompare(b.ts));
}

export function pruneMetrics(retentionDays: number) {
  const cutoff = new Date(Date.now() - retentionDays * 86400_000).toISOString();
  run("DELETE FROM metrics WHERE ts < ?", cutoff);
}
