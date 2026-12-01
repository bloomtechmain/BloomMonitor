import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

const DB_PATH = path.resolve(/* turbopackIgnore: true */ process.cwd(), process.env.BLOOM_DB ?? "data/bloommonitor.db");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS resources (
  account_id TEXT NOT NULL,
  region TEXT NOT NULL,
  type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  name TEXT,
  state TEXT,
  size TEXT,
  details TEXT,
  last_seen TEXT NOT NULL,
  PRIMARY KEY (account_id, region, type, resource_id)
);

CREATE TABLE IF NOT EXISTS metrics (
  account_id TEXT NOT NULL,
  region TEXT NOT NULL,
  type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  ts TEXT NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (account_id, region, type, resource_id, metric, ts)
);
CREATE INDEX IF NOT EXISTS idx_metrics_ts ON metrics (ts);

CREATE TABLE IF NOT EXISTS costs (
  account_id TEXT NOT NULL,
  service TEXT NOT NULL,
  day TEXT NOT NULL,
  amount REAL NOT NULL,
  PRIMARY KEY (account_id, service, day)
);

-- Credits applied per day, stored as a positive amount (costs above are before credits)
CREATE TABLE IF NOT EXISTS credits (
  account_id TEXT NOT NULL,
  day TEXT NOT NULL,
  amount REAL NOT NULL,
  PRIMARY KEY (account_id, day)
);

-- Accounts discovered from AWS Organizations
CREATE TABLE IF NOT EXISTS accounts (
  account_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT,
  discovered_at TEXT NOT NULL
);

-- Accounts added on the Accounts page (added=1), and UI overrides (name, budget, paused)
-- for accounts that come from the Organization or config.yaml (added=0)
CREATE TABLE IF NOT EXISTS managed_accounts (
  account_id TEXT PRIMARY KEY,
  name TEXT,
  budget REAL,
  enabled INTEGER NOT NULL DEFAULT 1,
  added INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL,
  account_id TEXT,
  region TEXT,
  type TEXT,
  resource_id TEXT,
  rule TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  advice TEXT,
  value REAL,
  status TEXT NOT NULL DEFAULT 'open',
  opened_at TEXT NOT NULL,
  last_notified TEXT,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_alerts_fp ON alerts (fingerprint, status);

-- Paid AWS API usage by BloomMonitor itself, so its own cost is visible
CREATE TABLE IF NOT EXISTS api_usage (
  day TEXT NOT NULL,
  api TEXT NOT NULL,           -- cloudwatch_metrics | cost_explorer
  units INTEGER NOT NULL,
  PRIMARY KEY (day, api)
);

-- Resources BloomMonitor may scale up by itself when their alert fires, within a limit
CREATE TABLE IF NOT EXISTS autofix_policies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  region TEXT NOT NULL,
  type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  max_value TEXT,              -- largest size / GB / tasks / concurrency it may go to
  allow_downtime INTEGER NOT NULL DEFAULT 0,
  cooldown_minutes INTEGER NOT NULL DEFAULT 60,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_result TEXT,
  last_checked TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (account_id, region, type, resource_id, kind)
);

-- Fixes applied from the dashboard (resizes, scaling), with their progress
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  region TEXT NOT NULL,
  type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  from_value TEXT,
  to_value TEXT NOT NULL,
  mode TEXT NOT NULL,          -- now | window
  status TEXT NOT NULL,        -- running | done | scheduled | failed
  message TEXT,
  requested_by TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS collector_runs (
  job TEXT NOT NULL,
  account_id TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  error TEXT,
  PRIMARY KEY (job, account_id)
);
`;

const globalForDb = globalThis as unknown as { bloomDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (!globalForDb.bloomDb) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    const conn = new DatabaseSync(DB_PATH);
    conn.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    conn.exec(SCHEMA);
    globalForDb.bloomDb = conn;
  }
  return globalForDb.bloomDb;
}

// node:sqlite returns null-prototype rows, which React can't pass to Client Components.
export function all<T>(sql: string, ...params: SQLInputValue[]): T[] {
  return db().prepare(sql).all(...params).map((r) => ({ ...r })) as T[];
}

export function get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
  const row = db().prepare(sql).get(...params);
  return row ? ({ ...row } as T) : undefined;
}

export function run(sql: string, ...params: SQLInputValue[]) {
  return db().prepare(sql).run(...params);
}

export function transaction(fn: () => void) {
  const conn = db();
  conn.exec("BEGIN");
  try {
    fn();
    conn.exec("COMMIT");
  } catch (e) {
    conn.exec("ROLLBACK");
    throw e;
  }
}

export function recordRun(job: string, accountId: string, error?: string) {
  run(
    "INSERT OR REPLACE INTO collector_runs VALUES (?,?,?,?,?)",
    job,
    accountId,
    new Date().toISOString(),
    error ? 0 : 1,
    error ?? null,
  );
}

/** Paid units per API: CloudWatch bills per 1,000 metrics requested, Cost Explorer per request. */
export const API_PRICES = { cloudwatch_metrics: 0.01 / 1000, cost_explorer: 0.01 } as const;
export type PaidApi = keyof typeof API_PRICES;

export function recordUsage(api: PaidApi, units: number) {
  if (units <= 0) return;
  run(
    "INSERT INTO api_usage VALUES (?,?,?) ON CONFLICT (day, api) DO UPDATE SET units = units + excluded.units",
    new Date().toISOString().slice(0, 10),
    api,
    units,
  );
}
