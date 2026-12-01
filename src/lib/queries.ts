import { connection } from "next/server";
import { budgetFor, getAccounts, projectMonth } from "./accounts";
import { all, API_PRICES, get, type PaidApi } from "./db";

// Every read awaits connection() so pages are rendered per request (DB data is never prerendered).

const monthPrefix = (offset = 0) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)).toISOString().slice(0, 7);
};

export interface AccountSummary {
  id: string;
  name: string;
  mtd: number;
  lastMonth: number;
  /** Credits applied (positive). mtd and lastMonth are before credits. */
  credits: number;
  forecast: number | null;
  budget: number | null;
  resources: number;
  critical: number;
  warning: number;
  errors: { job: string; error: string; at: string }[];
  lastSync: string | null;
}

export async function getOverview() {
  await connection();
  const monitoredAccounts = getAccounts();
  if (!monitoredAccounts.length) return null;
  const thisMonth = monthPrefix();
  const lastMonth = monthPrefix(-1);

  const accounts: AccountSummary[] = monitoredAccounts.map(({ id, name }) => {
    const sum = (prefix: string) =>
      get<{ t: number }>("SELECT COALESCE(SUM(amount),0) t FROM costs WHERE account_id=? AND day LIKE ?", id, `${prefix}%`)!.t;
    const mtd = sum(thisMonth);
    const credits = get<{ t: number }>(
      "SELECT COALESCE(SUM(amount),0) t FROM credits WHERE account_id=? AND day LIKE ?",
      id,
      `${thisMonth}%`,
    )!.t;
    const alertCounts = all<{ severity: string; n: number }>(
      "SELECT severity, COUNT(*) n FROM alerts WHERE account_id=? AND status='open' GROUP BY severity",
      id,
    );
    const runs = all<{ job: string; ok: number; error: string | null; finished_at: string }>(
      "SELECT job, ok, error, finished_at FROM collector_runs WHERE account_id=?",
      id,
    );
    return {
      id,
      name,
      mtd,
      lastMonth: sum(lastMonth),
      credits,
      forecast: projectMonth(id, mtd),
      budget: budgetFor(id),
      resources: get<{ n: number }>("SELECT COUNT(*) n FROM resources WHERE account_id=?", id)!.n,
      critical: alertCounts.find((a) => a.severity === "critical")?.n ?? 0,
      warning: alertCounts.find((a) => a.severity === "warning")?.n ?? 0,
      errors: runs.filter((r) => !r.ok).map((r) => ({ job: r.job, error: r.error ?? "", at: r.finished_at })),
      lastSync: runs.map((r) => r.finished_at).sort().at(-1) ?? null,
    };
  });
  // Biggest spenders first, so the table stays useful with dozens of accounts.
  accounts.sort((a, b) => b.mtd - a.mtd || a.name.localeCompare(b.name));

  // Chart the top 7 accounts and fold the rest into "Other" so colors stay distinguishable.
  const names = new Map(accounts.slice(0, 7).map((a) => [a.id, a.name]));
  const monitored = new Set(accounts.map((a) => a.id));
  const since = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const daily = all<{ day: string; account_id: string; total: number }>(
    "SELECT day, account_id, SUM(amount) total FROM costs WHERE day>=? GROUP BY day, account_id ORDER BY day",
    since,
  )
    .filter((d) => monitored.has(d.account_id))
    .map((d) => ({ day: d.day, series: names.get(d.account_id) ?? "Other accounts", total: d.total }));
  const topServices = all<{ service: string; total: number }>(
    "SELECT service, SUM(amount) total FROM costs WHERE day LIKE ? GROUP BY service ORDER BY total DESC LIMIT 10",
    `${thisMonth}%`,
  );
  const resourceTypes = all<{ type: string; n: number }>(
    "SELECT type, COUNT(*) n FROM resources GROUP BY type ORDER BY n DESC",
  );

  return { accounts, daily, topServices, resourceTypes };
}

export async function getAccount(accountId: string) {
  await connection();
  const account = getAccounts().find((a) => a.id === accountId);
  if (!account) return null;
  const thisMonth = monthPrefix();
  const lastMonth = monthPrefix(-1);

  const services = all<{ service: string; mtd: number; last_month: number }>(
    `SELECT service,
            SUM(CASE WHEN day LIKE ? THEN amount ELSE 0 END) mtd,
            SUM(CASE WHEN day LIKE ? THEN amount ELSE 0 END) last_month
     FROM costs WHERE account_id=? GROUP BY service ORDER BY mtd DESC, last_month DESC`,
    `${thisMonth}%`,
    `${lastMonth}%`,
    accountId,
  );

  const resources = all<{
    region: string;
    type: string;
    resource_id: string;
    name: string | null;
    state: string | null;
    size: string | null;
    details: string | null;
  }>(
    "SELECT region, type, resource_id, name, state, size, details FROM resources WHERE account_id=? ORDER BY type, region, name",
    accountId,
  );

  const latest = all<{ region: string; type: string; resource_id: string; metric: string; value: number }>(
    `SELECT m.region, m.type, m.resource_id, m.metric, m.value FROM metrics m
     JOIN (SELECT region, type, resource_id, metric, MAX(ts) ts FROM metrics WHERE account_id=?
           GROUP BY region, type, resource_id, metric) x
     USING (region, type, resource_id, metric, ts)
     WHERE m.account_id=?`,
    accountId,
    accountId,
  );
  const latestByResource = new Map<string, Record<string, number>>();
  for (const l of latest) {
    const k = `${l.region}|${l.type}|${l.resource_id}`;
    latestByResource.set(k, { ...latestByResource.get(k), [l.metric]: l.value });
  }

  const since = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const top = services.slice(0, 6).map((s) => s.service);
  const dailyRaw = all<{ day: string; service: string; total: number }>(
    "SELECT day, service, SUM(amount) total FROM costs WHERE account_id=? AND day>=? GROUP BY day, service ORDER BY day",
    accountId,
    since,
  );
  const daily = dailyRaw.map((d) => ({ ...d, service: top.includes(d.service) ? d.service : "Other" }));

  const alerts = all<AlertRow>(
    "SELECT * FROM alerts WHERE account_id=? AND status='open' ORDER BY severity='critical' DESC, opened_at DESC",
    accountId,
  );

  const credits = get<{ mtd: number; last_month: number }>(
    `SELECT COALESCE(SUM(CASE WHEN day LIKE ? THEN amount END),0) mtd,
            COALESCE(SUM(CASE WHEN day LIKE ? THEN amount END),0) last_month
     FROM credits WHERE account_id=?`,
    `${thisMonth}%`,
    `${lastMonth}%`,
    accountId,
  )!;

  return {
    account,
    services,
    credits,
    resources: resources.map((r) => ({
      ...r,
      details: r.details ? (JSON.parse(r.details) as Record<string, unknown>) : {},
      metrics: latestByResource.get(`${r.region}|${r.type}|${r.resource_id}`) ?? {},
    })),
    daily,
    alerts,
  };
}

export async function getResource(accountId: string, region: string, type: string, resourceId: string) {
  await connection();
  const resource = get<{ name: string | null; state: string | null; size: string | null; details: string | null; last_seen: string }>(
    "SELECT name, state, size, details, last_seen FROM resources WHERE account_id=? AND region=? AND type=? AND resource_id=?",
    accountId,
    region,
    type,
    resourceId,
  );
  const points = all<{ metric: string; ts: string; value: number }>(
    "SELECT metric, ts, value FROM metrics WHERE account_id=? AND region=? AND type=? AND resource_id=? ORDER BY ts",
    accountId,
    region,
    type,
    resourceId,
  );
  const alerts = all<AlertRow>(
    "SELECT * FROM alerts WHERE account_id=? AND region=? AND resource_id=? ORDER BY opened_at DESC LIMIT 20",
    accountId,
    region,
    resourceId,
  );
  return { resource, points, alerts };
}

export interface AlertRow {
  id: number;
  account_id: string;
  region: string | null;
  type: string | null;
  resource_id: string | null;
  rule: string;
  severity: string;
  message: string;
  advice: string | null;
  status: string;
  opened_at: string;
  resolved_at: string | null;
}

export async function getAlerts() {
  await connection();
  return {
    open: all<AlertRow>("SELECT * FROM alerts WHERE status='open' ORDER BY severity='critical' DESC, opened_at DESC"),
    recent: all<AlertRow>("SELECT * FROM alerts WHERE status='resolved' ORDER BY resolved_at DESC LIMIT 100"),
  };
}

export async function getCostMatrix() {
  await connection();
  const accounts = getAccounts();
  if (!accounts.length) return null;
  const monitored = new Set(accounts.map((a) => a.id));
  const rows = all<{ service: string; account_id: string; total: number }>(
    "SELECT service, account_id, SUM(amount) total FROM costs WHERE day LIKE ? GROUP BY service, account_id",
    `${monthPrefix()}%`,
  ).filter((r) => monitored.has(r.account_id));
  const services = new Map<string, Record<string, number>>();
  const accountTotals = new Map<string, number>();
  for (const r of rows) {
    services.set(r.service, { ...services.get(r.service), [r.account_id]: r.total });
    accountTotals.set(r.account_id, (accountTotals.get(r.account_id) ?? 0) + r.total);
  }
  const matrix = [...services]
    .map(([service, byAccount]) => ({ service, byAccount, total: Object.values(byAccount).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total);
  // Highest-spending accounts on the left.
  accounts.sort((a, b) => (accountTotals.get(b.id) ?? 0) - (accountTotals.get(a.id) ?? 0));
  return { accounts, matrix };
}

/** What BloomMonitor itself has cost in paid AWS API calls this month, with a projection for the month. */
export async function getAppCost() {
  await connection();
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const rows = all<{ api: PaidApi; units: number }>("SELECT api, SUM(units) units FROM api_usage WHERE day LIKE ? GROUP BY api", `${month}%`);
  const week = all<{ api: PaidApi; units: number }>(
    "SELECT api, SUM(units) units FROM api_usage WHERE day >= ? GROUP BY api",
    new Date(now.getTime() - 7 * 86400_000).toISOString().slice(0, 10),
  );
  const days = all<{ n: number }>("SELECT COUNT(DISTINCT day) n FROM api_usage WHERE day >= ?", new Date(now.getTime() - 7 * 86400_000).toISOString().slice(0, 10))[0]?.n || 1;
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const remaining = daysInMonth - now.getUTCDate();

  const apis = (Object.keys(API_PRICES) as PaidApi[]).map((api) => {
    const units = rows.find((r) => r.api === api)?.units ?? 0;
    const perDay = (week.find((r) => r.api === api)?.units ?? 0) / days;
    return { api, units, mtd: units * API_PRICES[api], projected: (units + perDay * remaining) * API_PRICES[api] };
  });
  return { apis, mtd: apis.reduce((s, a) => s + a.mtd, 0), projected: apis.reduce((s, a) => s + a.projected, 0) };
}
