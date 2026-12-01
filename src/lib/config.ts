import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { get, run } from "./db";
import { DEFAULT_ALERT_RULES } from "./defaults";

export type ResourceType =
  | "ec2"
  | "rds"
  | "lambda"
  | "ecs"
  | "eks"
  | "alb"
  | "nlb"
  | "dynamodb"
  | "elasticache"
  | "s3";

export type Severity = "info" | "warning" | "critical";

export interface AlertRule {
  name: string;
  resource_type: ResourceType;
  metric: string;
  op: ">" | ">=" | "<" | "<=";
  threshold: number;
  for_points: number;
  severity: Severity;
  advice?: string;
}

export interface Schedule {
  inventory_minutes: number;
  fast_metrics_minutes: number;
  metrics_minutes: number;
  idle_metrics_minutes: number;
  cost_hours: number;
}

/** Check intervals offered on the Accounts page; each keeps alerts useful while controlling CloudWatch cost. */
export const SCHEDULE_CHOICES = {
  fast_metrics_minutes: [5, 10],
  metrics_minutes: [5, 10, 15, 30, 60],
  idle_metrics_minutes: [30, 60, 120, 240],
  cost_hours: [6, 12, 24],
} as const;

export interface BloomConfig {
  role_name: string;
  /** Optional role that can resize resources. Fixes are only offered in accounts that have it. */
  operator_role_name: string;
  external_id?: string;
  regions: string[];
  /** Accounts listed by hand. With organization.auto_discover these only rename or add accounts. */
  accounts: { id: string; name: string }[];
  organization: {
    auto_discover: boolean;
    management_account_id?: string;
    exclude: string[];
  };
  /** How many accounts are scanned at the same time. */
  max_parallel_accounts: number;
  billing: {
    mode: "organization" | "per_account";
    payer_account_id?: string;
    monthly_budgets?: Record<string, number>;
  };
  /**
   * Resources near a limit are checked every fast_metrics_minutes, normal ones every metrics_minutes,
   * and idle ones (underused, no recent data) every idle_metrics_minutes. Fewer checks = lower CloudWatch cost.
   */
  schedule: Schedule;
  retention_days: number;
  alert_rules: AlertRule[];
  cost_alerts: { daily_spike_percent?: number; min_daily_usd?: number };
  notifications: {
    cooldown_minutes: number;
    slack_webhook_url?: string;
    teams_webhook_url?: string;
    telegram?: { bot_token?: string; chat_id?: string };
    email?: {
      smtp_host?: string;
      smtp_port?: number;
      username?: string;
      password?: string;
      from?: string;
      to?: string[];
    };
  };
}

export const CONFIG_PATH = path.resolve(/* turbopackIgnore: true */ process.cwd(), process.env.BLOOM_CONFIG ?? "config.yaml");

let cached: { mtime: number; cfg: BloomConfig } | null = null;

export function configExists(): boolean {
  return fs.existsSync(CONFIG_PATH);
}

/**
 * The effective configuration: config.yaml (optional) with settings saved from the
 * Accounts page applied on top. File edits apply without a restart.
 */
export function loadConfig(): BloomConfig {
  const cfg = structuredClone(fileConfig());
  const ui = uiSettings();

  if (ui.organization) {
    cfg.organization.auto_discover = ui.organization.auto_discover;
    cfg.organization.management_account_id = ui.organization.management_account_id || undefined;
  }
  if (ui.billing_mode) cfg.billing.mode = ui.billing_mode;
  if (ui.schedule) cfg.schedule = { ...cfg.schedule, ...ui.schedule };
  // The Organization's management account is also the payer account.
  cfg.billing.payer_account_id ??= cfg.organization.management_account_id;
  cfg.external_id = externalId(cfg.external_id);
  return cfg;
}

function uiSettings() {
  const read = <T,>(key: string) => {
    const row = get<{ value: string }>("SELECT value FROM settings WHERE key=?", key);
    return row ? (JSON.parse(row.value) as T) : undefined;
  };
  return {
    organization: read<{ auto_discover: boolean; management_account_id?: string }>("organization"),
    billing_mode: read<"organization" | "per_account">("billing_mode"),
    schedule: read<Partial<Schedule>>("schedule"),
  };
}

export function saveSetting(key: string, value: unknown) {
  run("INSERT OR REPLACE INTO settings VALUES (?,?)", key, JSON.stringify(value));
}

/** config.yaml > BLOOM_EXTERNAL_ID > one generated on first start and kept in the database. */
function externalId(fromFile?: string): string {
  if (fromFile) return fromFile;
  if (process.env.BLOOM_EXTERNAL_ID) return process.env.BLOOM_EXTERNAL_ID;
  const row = get<{ value: string }>("SELECT value FROM settings WHERE key='external_id'");
  if (row) return JSON.parse(row.value);
  const generated = `bloom-${randomBytes(12).toString("hex")}`;
  saveSetting("external_id", generated);
  return generated;
}

function fileConfig(): BloomConfig {
  const mtime = configExists() ? fs.statSync(CONFIG_PATH).mtimeMs : -1;
  if (cached && cached.mtime === mtime) return cached.cfg;

  const raw = mtime < 0 ? {} : (YAML.parse(fs.readFileSync(CONFIG_PATH, "utf8")) ?? {});
  const org = raw.organization ?? {};
  const cfg: BloomConfig = {
    role_name: raw.role_name ?? "BloomMonitorReadOnly",
    operator_role_name: raw.operator_role_name ?? "BloomMonitorOperator",
    external_id: raw.external_id,
    regions: raw.regions ?? [],
    accounts: (raw.accounts ?? []).map((a: { id: string | number; name?: string }) => ({
      id: accountId(a.id),
      name: a.name ?? accountId(a.id),
    })),
    organization: {
      auto_discover: org.auto_discover ?? false,
      management_account_id: org.management_account_id ? accountId(org.management_account_id) : undefined,
      exclude: (org.exclude ?? []).map(accountId),
    },
    max_parallel_accounts: raw.max_parallel_accounts ?? 5,
    billing: { mode: "per_account", ...raw.billing },
    schedule: { inventory_minutes: 60, fast_metrics_minutes: 5, metrics_minutes: 15, idle_metrics_minutes: 60, cost_hours: 12, ...raw.schedule },
    retention_days: raw.retention_days ?? 14,
    alert_rules: (raw.alert_rules ?? DEFAULT_ALERT_RULES).map((r: Partial<AlertRule>) => ({
      ...r,
      for_points: r.for_points ?? 1,
      severity: r.severity ?? "warning",
    })),
    cost_alerts: raw.cost_alerts ?? {},
    notifications: { cooldown_minutes: 60, ...raw.notifications },
  };
  if (cfg.billing.payer_account_id) cfg.billing.payer_account_id = accountId(cfg.billing.payer_account_id);
  cfg.billing.monthly_budgets = Object.fromEntries(
    Object.entries(cfg.billing.monthly_budgets ?? {}).map(([id, usd]) => [id === "default" ? id : accountId(id), usd]),
  );
  if (process.env.BLOOM_SMTP_PASSWORD) {
    cfg.notifications.email = { ...cfg.notifications.email, password: process.env.BLOOM_SMTP_PASSWORD };
  }
  cached = { mtime, cfg };
  return cfg;
}

/** YAML reads unquoted IDs as numbers and drops leading zeros; restore the 12-digit form. */
export function accountId(id: string | number): string {
  return String(id).padStart(12, "0");
}
