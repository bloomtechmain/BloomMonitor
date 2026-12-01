import { connection } from "next/server";
import { getAccounts } from "./accounts";
import { CATALOG, LOAD_METRICS, metricDef } from "./catalog";
import { loadConfig, type AlertRule, type ResourceType } from "./config";
import { all } from "./db";

export type LoadStatus = "overloaded" | "near" | "underused" | "normal" | "stopped" | "nodata" | "unmeasured";

export const LOAD_STATUS: Record<LoadStatus, { label: string; tone: "bad" | "warn" | "good" | "muted"; rank: number }> = {
  overloaded: { label: "Overloaded", tone: "bad", rank: 0 },
  near: { label: "Near limit", tone: "warn", rank: 1 },
  underused: { label: "Underused", tone: "muted", rank: 2 },
  normal: { label: "Normal", tone: "good", rank: 3 },
  nodata: { label: "No data", tone: "muted", rank: 4 },
  stopped: { label: "Stopped", tone: "muted", rank: 5 },
  unmeasured: { label: "Not measured", tone: "muted", rank: 6 },
};

export interface LoadValue {
  key: string;
  label: string;
  unit: string;
  now: number;
  /** Highest value in the last 24 hours, or the lowest when a low value is the problem. */
  worst: number;
  lowIsBad: boolean;
  /** Breach state of this metric against the alert rules. */
  level: "bad" | "warn" | null;
}

export interface ResourceLoad {
  account_id: string;
  account: string;
  region: string;
  type: string;
  resource_id: string;
  name: string | null;
  state: string | null;
  size: string | null;
  status: LoadStatus;
  values: LoadValue[];
  reason: string | null;
  advice: string | null;
}

const DAY_MS = 86400_000;
/** A rule's metric counts as "near limit" at 75% of a ">" threshold, or 150% of a "<" threshold. */
const NEAR_RATIO = 0.75;
/** CPU peaking below this over 24 hours means the resource is bigger than it needs to be. */
const IDLE_CPU = 5;
const STOPPED_STATES = new Set(["stopped", "stopping", "shutting-down", "terminated", "inactive", "draining"]);

const breaches = (op: AlertRule["op"], v: number, t: number) =>
  op === ">" ? v > t : op === ">=" ? v >= t : op === "<" ? v < t : v <= t;
const isNear = (rule: AlertRule, v: number) =>
  rule.op.startsWith(">") ? rule.threshold > 0 && v >= rule.threshold * NEAR_RATIO : v <= rule.threshold * 1.5;
const fmt = (v: number, unit: string) => `${Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : Math.round(v * 10) / 10}${unit === "%" ? "%" : unit ? ` ${unit}` : ""}`;

/** Current and 24-hour load for every monitored resource, with a status derived from the alert rules. */
export async function getResourceLoad(): Promise<ResourceLoad[]> {
  await connection();
  return computeResourceLoad();
}

/** The same, outside a request: the metrics collector uses the status to decide how often to check each resource. */
export function computeResourceLoad(): ResourceLoad[] {
  const accounts = new Map(getAccounts().map((a) => [a.id, a.name]));
  const { alert_rules: rules, schedule } = loadConfig();
  const since = new Date(Date.now() - DAY_MS).toISOString();
  // Idle resources are checked less often, so allow for that before calling their data missing.
  const recent = new Date(Date.now() - Math.max(120, schedule.idle_metrics_minutes + 30) * 60_000).toISOString();

  const key = (r: { account_id: string; region: string; type: string; resource_id: string }) =>
    `${r.account_id}|${r.region}|${r.type}|${r.resource_id}`;

  // SQLite returns the row holding MAX(ts) for bare columns, so `value` is the newest point.
  const latest = all<{ account_id: string; region: string; type: string; resource_id: string; metric: string; ts: string; value: number }>(
    "SELECT account_id, region, type, resource_id, metric, MAX(ts) ts, value FROM metrics WHERE ts>=? GROUP BY account_id, region, type, resource_id, metric",
    since,
  );
  const range = all<{ account_id: string; region: string; type: string; resource_id: string; metric: string; hi: number; lo: number }>(
    "SELECT account_id, region, type, resource_id, metric, MAX(value) hi, MIN(value) lo FROM metrics WHERE ts>=? GROUP BY account_id, region, type, resource_id, metric",
    since,
  );
  const points = new Map<string, Map<string, { now: number; ts: string; hi: number; lo: number }>>();
  for (const l of latest) {
    const k = key(l);
    if (!points.has(k)) points.set(k, new Map());
    points.get(k)!.set(l.metric, { now: l.value, ts: l.ts, hi: l.value, lo: l.value });
  }
  for (const r of range) {
    const p = points.get(key(r))?.get(r.metric);
    if (p) Object.assign(p, { hi: r.hi, lo: r.lo });
  }

  const openAlerts = all<{ account_id: string; region: string; type: string; resource_id: string; severity: string; message: string; advice: string | null }>(
    "SELECT account_id, region, type, resource_id, severity, message, advice FROM alerts WHERE status='open' AND resource_id IS NOT NULL ORDER BY severity='critical' DESC",
  );
  const alertBy = new Map<string, (typeof openAlerts)[number]>();
  for (const a of openAlerts) if (!alertBy.has(key(a))) alertBy.set(key(a), a);

  const resources = all<{ account_id: string; region: string; type: string; resource_id: string; name: string | null; state: string | null; size: string | null }>(
    "SELECT account_id, region, type, resource_id, name, state, size FROM resources",
  );

  const out: ResourceLoad[] = [];
  for (const r of resources) {
    const account = accounts.get(r.account_id);
    if (!account) continue;
    const metrics = points.get(key(r)) ?? new Map();
    const typeRules = rules.filter((x) => x.resource_type === r.type);
    const defs = LOAD_METRICS[r.type as ResourceType] ?? [];
    const base = { ...r, account, values: [] as LoadValue[], reason: null as string | null, advice: null as string | null };

    if (!defs.length) {
      out.push({ ...base, status: "unmeasured" });
      continue;
    }
    if (STOPPED_STATES.has((r.state ?? "").toLowerCase())) {
      out.push({ ...base, status: "stopped" });
      continue;
    }

    const findings: { level: "bad" | "warn"; reason: string; advice: string | null }[] = [];
    for (const d of defs) {
      const p = metrics.get(d.key);
      if (!p || p.ts < recent) continue;
      const unit = metricDef(r.type, d.key)?.unit ?? "";
      const worst = d.lowIsBad ? p.lo : p.hi;
      let level: LoadValue["level"] = null;
      for (const rule of typeRules.filter((x) => x.metric === d.key)) {
        const limit = `alert at ${rule.op} ${fmt(rule.threshold, unit)}`;
        if (breaches(rule.op, p.now, rule.threshold)) {
          level = "bad";
          findings.push({ level, reason: `${d.label} is ${fmt(p.now, unit)} (${limit})`, advice: rule.advice ?? null });
        } else if (breaches(rule.op, worst, rule.threshold)) {
          level ??= "warn";
          findings.push({
            level: "warn",
            reason: `${d.label} ${d.lowIsBad ? "dropped to" : "peaked at"} ${fmt(worst, unit)} in the last 24h (${limit})`,
            advice: rule.advice ?? null,
          });
        } else if (isNear(rule, p.now)) {
          level ??= "warn";
          findings.push({
            level: "warn",
            reason: `${d.label} is ${fmt(p.now, unit)}, close to the limit (${limit})`,
            advice: "Plan extra capacity if it keeps rising.",
          });
        }
      }
      base.values.push({ key: d.key, label: d.label, unit, now: p.now, worst, lowIsBad: !!d.lowIsBad, level });
    }

    const alert = alertBy.get(key(r));
    const bad = findings.find((f) => f.level === "bad");
    const warn = findings.find((f) => f.level === "warn");
    const cpu = metrics.get("CPUUtilization");

    if (alert || bad) {
      out.push({ ...base, status: "overloaded", reason: bad?.reason ?? alert!.message, advice: bad?.advice ?? alert?.advice ?? null });
    } else if (warn) {
      out.push({ ...base, status: "near", reason: warn.reason, advice: warn.advice });
    } else if (!base.values.length) {
      out.push({ ...base, status: "nodata", reason: "No recent metrics" });
    } else if (cpu && cpu.hi < IDLE_CPU && CATALOG[r.type as ResourceType]?.metrics.some((m) => m.key === "CPUUtilization")) {
      out.push({
        ...base,
        status: "underused",
        reason: `CPU peaked at ${fmt(cpu.hi, "%")} in the last 24h`,
        advice: "A smaller size would cost less.",
      });
    } else {
      out.push({ ...base, status: "normal" });
    }
  }

  // Problems first; within a status, the busiest resource first.
  const pressure = (r: ResourceLoad) => r.values.find((v) => v.unit === "%" && !v.lowIsBad)?.now ?? -1;
  return out.sort(
    (a, b) =>
      LOAD_STATUS[a.status].rank - LOAD_STATUS[b.status].rank ||
      pressure(b) - pressure(a) ||
      a.account.localeCompare(b.account) ||
      (a.name ?? a.resource_id).localeCompare(b.name ?? b.resource_id),
  );
}
