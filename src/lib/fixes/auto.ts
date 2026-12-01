import { accountName } from "../accounts";
import { errorMessage } from "../aws";
import { saveSetting } from "../config";
import { all, get, run } from "../db";
import { computeResourceLoad } from "../load";
import { notify } from "../notify";
import { applyFix, FIX_LABEL, previewFix, suggestFixes, withinLimit, type ChangeRow, type FixKind, type Target } from ".";

/** Fixes BloomMonitor may apply by itself. All scale up; nothing is ever scaled down automatically. */
export const AUTO_KINDS: FixKind[] = ["resize-up", "rds-storage", "ecs-tasks", "lambda-concurrency", "dynamodb-ondemand"];
/** At most this many automatic changes per resource in 24 hours, whatever the cooldown. */
export const MAX_AUTO_PER_DAY = 3;

export interface AutoPolicy {
  id: number;
  account_id: string;
  region: string;
  type: string;
  resource_id: string;
  kind: FixKind;
  max_value: string | null;
  allow_downtime: number;
  cooldown_minutes: number;
  enabled: number;
  last_result: string | null;
  last_checked: string | null;
  created_by: string | null;
  created_at: string;
}

export const listPolicies = () => all<AutoPolicy>("SELECT * FROM autofix_policies ORDER BY account_id, type, resource_id, kind");

export function policiesFor(account: string, region: string, type: string, id: string) {
  return all<AutoPolicy>(
    "SELECT * FROM autofix_policies WHERE account_id=? AND region=? AND type=? AND resource_id=? ORDER BY kind",
    account,
    region,
    type,
    id,
  );
}

/** Keys (account|region|type|id) of resources with an enabled policy: the collector checks these at the fast interval. */
export function autoFixKeys(): Set<string> {
  if (autoFixPaused()) return new Set();
  return new Set(
    all<{ k: string }>("SELECT DISTINCT account_id||'|'||region||'|'||type||'|'||resource_id k FROM autofix_policies WHERE enabled=1").map((r) => r.k),
  );
}

export function autoFixPaused(): boolean {
  const row = get<{ value: string }>("SELECT value FROM settings WHERE key='autofix_paused'");
  return row ? JSON.parse(row.value) === true : false;
}

export function setAutoFixPaused(paused: boolean) {
  saveSetting("autofix_paused", paused);
}

const target = (p: AutoPolicy): Target => ({ account: p.account_id, region: p.region, type: p.type, id: p.resource_id });

/** Records why a policy did or didn't act; notifies only when that reason changes, so a stuck policy doesn't spam. */
async function result(p: AutoPolicy, message: string, notifyIfChanged: boolean) {
  run("UPDATE autofix_policies SET last_result=?, last_checked=? WHERE id=?", message, new Date().toISOString(), p.id);
  if (notifyIfChanged && message !== p.last_result) {
    await notify({
      title: `Auto-fix could not act: ${p.resource_id}`,
      severity: "warning",
      lines: [message, `Account: ${accountName(p.account_id)} (${p.account_id})  Region: ${p.region}`, `Fix: ${FIX_LABEL[p.kind]}`],
    });
  }
}

/**
 * Runs after each metrics check. A policy acts only when its resource is overloaded AND an alert rule
 * has fired for it (so a single high datapoint never triggers it), the fix matches the problem,
 * the cooldown and daily cap allow it, and the next step stays within the policy's limit.
 */
export async function runAutoFixes(): Promise<void> {
  if (autoFixPaused()) return;
  const policies = all<AutoPolicy>("SELECT * FROM autofix_policies WHERE enabled=1");
  if (!policies.length) return;

  const load = new Map(computeResourceLoad().map((r) => [`${r.account_id}|${r.region}|${r.type}|${r.resource_id}`, r]));
  const now = Date.now();

  for (const p of policies) {
    const key = `${p.account_id}|${p.region}|${p.type}|${p.resource_id}`;
    const r = load.get(key);
    try {
      if (!r) {
        await result(p, "The resource is no longer in the inventory.", false);
        continue;
      }
      const alert = get<{ rule: string; message: string }>(
        "SELECT rule, message FROM alerts WHERE account_id=? AND region=? AND resource_id=? AND status='open' ORDER BY severity='critical' DESC LIMIT 1",
        p.account_id,
        p.region,
        p.resource_id,
      );
      if (r.status !== "overloaded" || !alert || !suggestFixes(r).includes(p.kind)) {
        await result(p, "Watching: no sustained overload.", false);
        continue;
      }

      const recent = all<{ created_at: string; requested_by: string | null; status: string }>(
        "SELECT created_at, requested_by, status FROM changes WHERE account_id=? AND region=? AND type=? AND resource_id=? AND created_at>=? ORDER BY id DESC",
        p.account_id,
        p.region,
        p.type,
        p.resource_id,
        new Date(now - 86400_000).toISOString(),
      );
      if (recent.some((c) => c.status === "running")) {
        await result(p, "A change is already running.", false);
        continue;
      }
      // Wait for the cooldown after any change, so the previous step can take effect before judging again.
      const last = recent[0] && Date.parse(recent[0].created_at);
      if (last && now - last < p.cooldown_minutes * 60_000) {
        await result(p, `Overloaded, but in cooldown until ${new Date(last + p.cooldown_minutes * 60_000).toISOString().slice(11, 16)} UTC.`, false);
        continue;
      }
      if (recent.filter((c) => c.requested_by?.startsWith("auto")).length >= MAX_AUTO_PER_DAY) {
        await result(p, `Overloaded, but already scaled ${MAX_AUTO_PER_DAY} times in 24 hours. Check the resource.`, true);
        continue;
      }

      const preview = await previewFix(target(p), p.kind);
      if (preview.blocked) {
        await result(p, `Overloaded, but the fix is blocked: ${preview.blocked}`, true);
        continue;
      }
      if (preview.downtime && !p.allow_downtime) {
        await result(p, "Overloaded, but this fix needs downtime and the policy does not allow it.", true);
        continue;
      }
      // One step at a time: the smallest option that stays within the limit.
      const next = preview.options.find((o) => withinLimit(p.kind, o.value, p.max_value));
      if (!next) {
        await result(p, `Overloaded, but already at the limit (${p.max_value}). Raise the limit or scale manually.`, true);
        continue;
      }

      const started = await applyFix(target(p), p.kind, next.value, "now", `auto (policy ${p.id})`, (c) => finished(p, c));
      if (started.error) {
        await result(p, `Overloaded, but the fix failed to start: ${started.error}`, true);
        continue;
      }
      await result(p, `Started ${FIX_LABEL[p.kind]}: ${preview.current.label} → ${next.label}.`, false);
      await notify({
        title: `Auto-fix started: ${p.resource_id}`,
        severity: "warning",
        lines: [
          `${FIX_LABEL[p.kind]}: ${preview.current.label} → ${next.label}`,
          `Reason: ${alert.message}`,
          ...(preview.downtime ? [`Downtime: ${preview.downtime}`] : []),
          `Account: ${accountName(p.account_id)} (${p.account_id})  Region: ${p.region}`,
          `Limit: ${p.max_value ?? "none"}. Pause automation on the Automation page.`,
        ],
      });
    } catch (e) {
      await result(p, `Error: ${errorMessage(e)}`, true);
    }
  }
}

async function finished(p: AutoPolicy, c: ChangeRow) {
  await notify({
    title: `Auto-fix ${c.status === "failed" ? "failed" : "finished"}: ${p.resource_id}`,
    severity: c.status === "failed" ? "critical" : "resolved",
    lines: [`${FIX_LABEL[p.kind]}: ${c.from_value ?? "-"} → ${c.to_value}`, c.message ?? "", `Account: ${accountName(p.account_id)} (${p.account_id})`],
  });
}
