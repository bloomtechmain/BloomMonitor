import { ListAccountsCommand, OrganizationsClient } from "@aws-sdk/client-organizations";
import { clientConfig, errorMessage } from "./aws";
import { loadConfig } from "./config";
import { all, get, recordRun, run, transaction } from "./db";

export interface Account {
  id: string;
  name: string;
}

export type AccountSource = "organization" | "config" | "ui";

export interface AccountEntry extends Account {
  /** Where the account came from; "ui" = added on the Accounts page. */
  source: AccountSource;
  enabled: boolean;
  excludedInConfig: boolean;
  /** Budget set on the Accounts page (overrides config.yaml). */
  budget: number | null;
}

interface ManagedRow {
  account_id: string;
  name: string | null;
  budget: number | null;
  enabled: number;
  added: number;
}

/**
 * Every known account, including paused/excluded ones. Sources merge in this order, later wins
 * for the name: Organization discovery, config.yaml, the Accounts page.
 */
export function listAllAccounts(): AccountEntry[] {
  const cfg = loadConfig();
  const byId = new Map<string, AccountEntry>();
  const base = (id: string, name: string, source: AccountSource): AccountEntry => ({
    id,
    name,
    source,
    enabled: true,
    excludedInConfig: cfg.organization.exclude.includes(id),
    budget: null,
  });

  if (cfg.organization.auto_discover) {
    for (const a of all<{ account_id: string; name: string }>("SELECT account_id, name FROM accounts")) {
      byId.set(a.account_id, base(a.account_id, a.name, "organization"));
    }
  }
  for (const a of cfg.accounts) {
    const existing = byId.get(a.id);
    byId.set(a.id, existing ? { ...existing, name: a.name } : base(a.id, a.name, "config"));
  }
  for (const m of all<ManagedRow>("SELECT * FROM managed_accounts")) {
    const existing = byId.get(m.account_id);
    if (!existing && !m.added) continue; // override for an account that no longer exists
    const entry = existing ?? base(m.account_id, m.account_id, "ui");
    byId.set(m.account_id, { ...entry, name: m.name || entry.name, budget: m.budget, enabled: !!m.enabled });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The accounts to monitor: every known account that isn't paused or excluded. */
export function getAccounts(): Account[] {
  return listAllAccounts()
    .filter((a) => a.enabled && !a.excludedInConfig)
    .map(({ id, name }) => ({ id, name }));
}

export function accountName(accountId: string): string {
  return listAllAccounts().find((a) => a.id === accountId)?.name ?? accountId;
}

/** Budget from the Accounts page, else config.yaml, else billing.monthly_budgets.default, else none. */
export function budgetFor(accountId: string): number | null {
  const ui = get<{ budget: number | null }>("SELECT budget FROM managed_accounts WHERE account_id=?", accountId);
  if (ui?.budget != null) return ui.budget;
  const budgets = loadConfig().billing.monthly_budgets ?? {};
  return budgets[accountId] ?? budgets.default ?? null;
}

/** Adds an account, or saves name/budget/paused overrides for an existing one. */
export function saveManagedAccount(
  id: string,
  fields: { name?: string | null; budget?: number | null; enabled?: boolean },
  added: boolean,
) {
  const current = get<ManagedRow>("SELECT * FROM managed_accounts WHERE account_id=?", id);
  run(
    "INSERT OR REPLACE INTO managed_accounts VALUES (?,?,?,?,?,?)",
    id,
    fields.name !== undefined ? fields.name || null : (current?.name ?? null),
    fields.budget !== undefined ? fields.budget : (current?.budget ?? null),
    fields.enabled !== undefined ? (fields.enabled ? 1 : 0) : (current?.enabled ?? 1),
    added || current?.added ? 1 : 0,
    new Date().toISOString(),
  );
}

/** Removes an account added on the Accounts page, together with all data collected for it. */
export function removeManagedAccount(id: string) {
  transaction(() => {
    run("DELETE FROM managed_accounts WHERE account_id=?", id);
    for (const table of ["resources", "metrics", "costs", "credits", "alerts", "collector_runs", "autofix_policies"]) {
      run(`DELETE FROM ${table} WHERE account_id=?`, id);
    }
    // If it is added again, its last month of costs must be fetched again.
    run("DELETE FROM settings WHERE key='costs_final'");
  });
}

/** Refreshes the stored account list from the Organization's management account. */
export async function discoverAccounts(): Promise<void> {
  const { organization } = loadConfig();
  if (!organization.auto_discover) return;
  const mgmt = organization.management_account_id;
  if (!mgmt) {
    console.warn("[BloomMonitor] organization.auto_discover needs organization.management_account_id");
    return;
  }

  try {
    const orgs = new OrganizationsClient(clientConfig(mgmt));
    const found: { id: string; name: string; email?: string }[] = [];
    let NextToken: string | undefined;
    do {
      const resp = await orgs.send(new ListAccountsCommand({ NextToken }));
      for (const a of resp.Accounts ?? []) {
        // Suspended/closed accounts can't be assumed into.
        if (a.Status === "ACTIVE") found.push({ id: a.Id!, name: a.Name ?? a.Id!, email: a.Email });
      }
      NextToken = resp.NextToken;
    } while (NextToken);

    const now = new Date().toISOString();
    transaction(() => {
      run("DELETE FROM accounts");
      for (const a of found) run("INSERT INTO accounts VALUES (?,?,?,?)", a.id, a.name, a.email ?? null, now);
    });
    recordRun("discovery", mgmt);
    console.log(`[BloomMonitor] discovered ${found.length} active accounts in the Organization`);
  } catch (e) {
    // Keep the last known list so monitoring continues.
    recordRun("discovery", mgmt, errorMessage(e));
  }
}

/** Runs fn over items with at most `limit` running at once. */
export async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}

/**
 * Projected month total: month-to-date plus the average of the last 7 complete days for each
 * remaining day. Computed locally, so it costs nothing (AWS's forecast API is $0.01 per account per call).
 */
export function projectMonth(accountId: string, mtd: number): number {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const weekAgo = new Date(now.getTime() - 7 * 86400_000).toISOString().slice(0, 10);
  const days = all<{ total: number }>(
    "SELECT SUM(amount) total FROM costs WHERE account_id=? AND day>=? AND day<? GROUP BY day",
    accountId,
    weekAgo,
    today,
  );
  if (!days.length) return mtd;
  const avg = days.reduce((s, d) => s + d.total, 0) / days.length;
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  // Today is still incomplete, so count it as a remaining day and drop its partial cost.
  const todaySoFar = all<{ t: number }>(
    "SELECT COALESCE(SUM(amount),0) t FROM costs WHERE account_id=? AND day=?",
    accountId,
    today,
  )[0].t;
  return mtd - todaySoFar + avg * (daysInMonth - now.getUTCDate() + 1);
}
