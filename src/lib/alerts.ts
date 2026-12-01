import { accountName, budgetFor, getAccounts, projectMonth } from "./accounts";
import { metricDef } from "./catalog";
import { loadConfig, type AlertRule, type Severity } from "./config";
import { all, get, run } from "./db";
import { notify } from "./notify";

interface Firing {
  fingerprint: string;
  accountId: string;
  region?: string;
  type?: string;
  resourceId?: string;
  rule: string;
  severity: Severity;
  message: string;
  advice?: string;
  value?: number;
}

const compare = (op: AlertRule["op"], v: number, t: number) =>
  op === ">" ? v > t : op === ">=" ? v >= t : op === "<" ? v < t : v <= t;

const round = (v: number) => (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 100) / 100);

/** A rule fires when the newest `for_points` datapoints of the metric all breach the threshold. */
function evaluateMetricRules(): Firing[] {
  const cfg = loadConfig();
  const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const firing: Firing[] = [];

  for (const rule of cfg.alert_rules) {
    const resources = all<{ account_id: string; region: string; resource_id: string; name: string | null }>(
      "SELECT account_id, region, resource_id, name FROM resources WHERE type=?",
      rule.resource_type,
    );
    const unit = metricDef(rule.resource_type, rule.metric)?.unit ?? "";
    for (const r of resources) {
      const points = all<{ value: number }>(
        `SELECT value FROM metrics WHERE account_id=? AND region=? AND type=? AND resource_id=? AND metric=? AND ts>=?
         ORDER BY ts DESC LIMIT ?`,
        r.account_id,
        r.region,
        rule.resource_type,
        r.resource_id,
        rule.metric,
        since,
        rule.for_points,
      );
      if (points.length < rule.for_points || !points.every((p) => compare(rule.op, p.value, rule.threshold))) continue;

      const label = r.name && r.name !== r.resource_id ? `${r.name} (${r.resource_id})` : r.resource_id;
      firing.push({
        fingerprint: `${rule.name}|${r.account_id}|${r.region}|${r.resource_id}`,
        accountId: r.account_id,
        region: r.region,
        type: rule.resource_type,
        resourceId: r.resource_id,
        rule: rule.name,
        severity: rule.severity,
        message: `${label}: ${rule.metric} is ${round(points[0].value)}${unit} (${rule.op} ${rule.threshold}${unit} for ${rule.for_points} checks)`,
        advice: rule.advice,
        value: points[0].value,
      });
    }
  }
  return firing;
}

function evaluateCostRules(): Firing[] {
  const cfg = loadConfig();
  const firing: Firing[] = [];
  const month = new Date().toISOString().slice(0, 7);

  for (const { id } of getAccounts()) {
    const budget = budgetFor(id);
    if (budget) {
      const mtd = get<{ total: number }>(
        "SELECT COALESCE(SUM(amount),0) total FROM costs WHERE account_id=? AND day LIKE ?",
        id,
        `${month}%`,
      )!.total;
      const projected = projectMonth(id, mtd);
      if (projected > budget) {
        firing.push({
          fingerprint: `budget|${id}|${month}`,
          accountId: id,
          rule: "Monthly budget",
          severity: mtd > budget ? "critical" : "warning",
          message: `Projected spend $${projected.toFixed(2)} exceeds budget $${budget} (month to date $${mtd.toFixed(2)})`,
          advice: "Review the top services on the account page for unexpected usage.",
          value: projected,
        });
      }
    }

    const spikePct = cfg.cost_alerts.daily_spike_percent;
    if (spikePct) {
      const days = all<{ day: string; total: number }>(
        "SELECT day, SUM(amount) total FROM costs WHERE account_id=? GROUP BY day ORDER BY day DESC LIMIT 9",
        id,
      );
      // days[0] is today (incomplete), days[1] is yesterday, days[2..8] the week before.
      const yesterday = days[1];
      const prior = days.slice(2);
      if (yesterday && prior.length >= 3) {
        const avg = prior.reduce((s, d) => s + d.total, 0) / prior.length;
        const minUsd = cfg.cost_alerts.min_daily_usd ?? 0;
        if (yesterday.total > avg * (1 + spikePct / 100) && yesterday.total - avg >= minUsd) {
          firing.push({
            fingerprint: `spike|${id}|${yesterday.day}`,
            accountId: id,
            rule: "Daily cost spike",
            severity: "warning",
            message: `Spend on ${yesterday.day} was $${yesterday.total.toFixed(2)}, ${Math.round((yesterday.total / avg - 1) * 100)}% above the ${prior.length}-day average of $${avg.toFixed(2)}`,
            advice: "Check which service grew on the Costs page.",
            value: yesterday.total,
          });
        }
      }
    }
  }
  return firing;
}

/** Opens, refreshes, re-notifies (after cooldown) and resolves alerts for one rule family. */
async function reconcile(kind: "metric" | "cost", firing: Firing[]) {
  const cfg = loadConfig();
  const now = new Date();
  const cooldownMs = cfg.notifications.cooldown_minutes * 60_000;
  const seen = new Set<string>();

  for (const f of firing) {
    seen.add(f.fingerprint);
    const open = get<{ id: number; last_notified: string | null }>(
      "SELECT id, last_notified FROM alerts WHERE fingerprint=? AND status='open'",
      f.fingerprint,
    );
    const due = !open?.last_notified || now.getTime() - Date.parse(open.last_notified) >= cooldownMs;

    if (open) {
      run("UPDATE alerts SET message=?, value=?, severity=? WHERE id=?", f.message, f.value ?? null, f.severity, open.id);
    } else {
      run(
        `INSERT INTO alerts (fingerprint, account_id, region, type, resource_id, rule, severity, message, advice, value, status, opened_at)
         VALUES (?,?,?,?,?,?,?,?,?,?, 'open', ?)`,
        f.fingerprint,
        f.accountId,
        f.region ?? null,
        f.type ?? null,
        f.resourceId ?? null,
        f.rule,
        f.severity,
        f.message,
        f.advice ?? null,
        f.value ?? null,
        now.toISOString(),
      );
    }
    if (due) {
      await notify({
        title: `${f.rule}: ${accountName(f.accountId)}`,
        severity: f.severity,
        lines: [
          f.message,
          `Account: ${accountName(f.accountId)} (${f.accountId})${f.region ? `  Region: ${f.region}` : ""}`,
          ...(f.advice ? [`Suggested action: ${f.advice}`] : []),
        ],
      });
      run("UPDATE alerts SET last_notified=? WHERE fingerprint=? AND status='open'", now.toISOString(), f.fingerprint);
    }
  }

  // Resolve open alerts of this family that are no longer firing.
  const familyFilter = kind === "metric" ? "type IS NOT NULL" : "type IS NULL";
  const open = all<{ id: number; fingerprint: string; rule: string; account_id: string; message: string }>(
    `SELECT id, fingerprint, rule, account_id, message FROM alerts WHERE status='open' AND ${familyFilter}`,
  );
  for (const a of open) {
    if (seen.has(a.fingerprint)) continue;
    run("UPDATE alerts SET status='resolved', resolved_at=? WHERE id=?", now.toISOString(), a.id);
    await notify({
      title: `${a.rule}: ${accountName(a.account_id)}`,
      severity: "resolved",
      lines: [`Resolved: ${a.message}`],
    });
  }
}

export async function evaluateMetricAlerts() {
  await reconcile("metric", evaluateMetricRules());
}

export async function evaluateCostAlerts() {
  await reconcile("cost", evaluateCostRules());
}
