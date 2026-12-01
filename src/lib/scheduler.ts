import { evaluateCostAlerts, evaluateMetricAlerts } from "./alerts";
import { errorMessage } from "./aws";
import { collectCosts } from "./collectors/costs";
import { collectInventory } from "./collectors/inventory";
import { collectMetrics, pruneMetrics } from "./collectors/metrics";
import { discoverAccounts, getAccounts, mapLimit } from "./accounts";
import { loadConfig } from "./config";
import { get, run } from "./db";
import { markInterruptedChanges } from "./fixes";
import { runAutoFixes } from "./fixes/auto";

export type Job = "inventory" | "metrics" | "costs";

// Survives dev-mode hot reloads so jobs are never scheduled twice.
const state = globalThis as unknown as {
  bloomScheduler?: { started: boolean; running: Set<Job>; lastRun: Partial<Record<Job, string>> };
};
state.bloomScheduler ??= { started: false, running: new Set(), lastRun: {} };
const sched = state.bloomScheduler;

const jobs: Record<Job, () => Promise<void>> = {
  async inventory() {
    await discoverAccounts();
    const accounts = getAccounts();
    // Forget resources of accounts that were closed, excluded or removed from config.
    const ids = accounts.map((a) => a.id);
    run(`DELETE FROM resources WHERE account_id NOT IN (${ids.map(() => "?").join(",") || "''"})`, ...ids);
    await mapLimit(accounts, loadConfig().max_parallel_accounts, (a) => collectInventory(a.id));
  },
  async metrics() {
    const cfg = loadConfig();
    await mapLimit(getAccounts(), cfg.max_parallel_accounts, (a) => collectMetrics(a.id));
    pruneMetrics(cfg.retention_days);
    await evaluateMetricAlerts();
    await runAutoFixes();
  },
  async costs() {
    await collectCosts();
    await evaluateCostAlerts();
  },
};

/** Runs a job unless it is already running. Returns false if skipped. */
export async function runJob(job: Job): Promise<boolean> {
  if (sched.running.has(job)) return false;
  sched.running.add(job);
  const t0 = Date.now();
  try {
    await jobs[job]();
    console.log(`[BloomMonitor] ${job} finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    console.error(`[BloomMonitor] ${job} failed:`, errorMessage(e));
  } finally {
    sched.running.delete(job);
    sched.lastRun[job] = new Date().toISOString();
  }
  return true;
}

/** Collects a newly added account right away instead of waiting for the next scheduled run. */
export function collectAccountNow(accountId: string) {
  void (async () => {
    try {
      await collectInventory(accountId);
      await collectMetrics(accountId);
      await collectCosts([accountId]);
      await evaluateCostAlerts();
    } catch (e) {
      console.error(`[BloomMonitor] first collection for ${accountId} failed:`, errorMessage(e));
    }
  })();
}

/** Cost Explorer is paid per request: only read costs when the last successful read is older than cost_hours, even across restarts. */
function costsDue() {
  const last = get<{ t: string | null }>("SELECT MAX(finished_at) t FROM collector_runs WHERE job='costs' AND ok=1")?.t;
  return !last || Date.now() - Date.parse(last) >= loadConfig().schedule.cost_hours * 3600_000 - 60_000;
}

export function schedulerStatus() {
  return { running: [...sched.running], lastRun: { ...sched.lastRun } };
}

export function startScheduler() {
  if (sched.started) return;
  sched.started = true;
  markInterruptedChanges();
  const { schedule } = loadConfig();

  // Initial pass: inventory first so metrics know what to query.
  void (async () => {
    await runJob("inventory");
    await Promise.all([runJob("metrics"), costsDue() ? runJob("costs") : null]);
  })();

  // Intervals are re-read on every tick, so changes on the Accounts page apply without a restart.
  setInterval(() => void runJob("inventory"), schedule.inventory_minutes * 60_000);
  // Runs at the fastest tier; collectMetrics only reads the resources that are due.
  setInterval(() => void runJob("metrics"), schedule.fast_metrics_minutes * 60_000);
  setInterval(() => costsDue() && void runJob("costs"), 10 * 60_000);
  console.log(
    `[BloomMonitor] scheduler started: inventory ${schedule.inventory_minutes}m, metrics ${schedule.fast_metrics_minutes}/${schedule.metrics_minutes}/${schedule.idle_metrics_minutes}m, costs ${schedule.cost_hours}h`,
  );
}
