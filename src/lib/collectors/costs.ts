import {
  CostExplorerClient,
  GetCostAndUsageCommand,
  type Expression,
  type GetCostAndUsageCommandInput,
} from "@aws-sdk/client-cost-explorer";
import { getAccounts, mapLimit } from "../accounts";
import { clientConfig, errorMessage } from "../aws";
import { loadConfig, saveSetting } from "../config";
import { get, recordRun, recordUsage, run, transaction } from "../db";

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

// Cost Explorer nets credits (free tier credits, promotional credits) and refunds into each
// service by default, so usage paid for by credits shows as $0. Costs are stored before credits,
// and credits are stored separately so the dashboard can show both.
const CREDIT_TYPES = ["Credit", "Refund"];
const NOT_CREDITS: Expression = { Not: { Dimensions: { Key: "RECORD_TYPE", Values: CREDIT_TYPES } } };
const ONLY_CREDITS: Expression = { Dimensions: { Key: "RECORD_TYPE", Values: CREDIT_TYPES } };

function window(lastMonthStored = false) {
  const now = new Date();
  const lastMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const thisMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return { start: isoDay(lastMonthStored ? thisMonthStart : lastMonthStart), end: isoDay(tomorrow), lastMonth: isoDay(lastMonthStart).slice(0, 7) };
}

// Last month's costs stop changing a few days into the new month. Once they are stored after that,
// only the current month is requested: smaller responses mean fewer paid pages.
const FINAL_AFTER_DAY = 5;

function finalMonths(): Record<string, string> {
  const row = get<{ value: string }>("SELECT value FROM settings WHERE key='costs_final'");
  return row ? JSON.parse(row.value) : {};
}

function lastMonthStored(accounts: string[]) {
  const final = finalMonths();
  const { lastMonth } = window();
  return accounts.length > 0 && accounts.every((a) => final[a] === lastMonth);
}

function markFinal(accounts: string[]) {
  if (new Date().getUTCDate() <= FINAL_AFTER_DAY) return;
  const { lastMonth } = window();
  saveSetting("costs_final", { ...finalMonths(), ...Object.fromEntries(accounts.map((a) => [a, lastMonth])) });
}

interface CostRow {
  keys: string[];
  day: string;
  amount: number;
}

/** Daily cost groups from the start of last month until today. Each call (page) costs $0.01. */
async function fetchDaily(
  ce: CostExplorerClient,
  input: Omit<GetCostAndUsageCommandInput, "TimePeriod" | "Granularity" | "Metrics">,
  start: string,
  end: string,
): Promise<CostRow[]> {
  const rows: CostRow[] = [];
  let NextPageToken: string | undefined;
  do {
    const resp = await ce.send(
      new GetCostAndUsageCommand({
        ...input,
        TimePeriod: { Start: start, End: end },
        Granularity: "DAILY",
        Metrics: ["UnblendedCost"],
        NextPageToken,
      }),
    );
    recordUsage("cost_explorer", 1);
    for (const day of resp.ResultsByTime ?? []) {
      for (const g of day.Groups ?? []) {
        const amount = Number(g.Metrics?.UnblendedCost?.Amount ?? 0);
        if (Math.abs(amount) < 0.0001) continue;
        rows.push({ keys: g.Keys ?? [], day: day.TimePeriod!.Start!, amount });
      }
    }
    NextPageToken = resp.NextPageToken;
  } while (NextPageToken);
  return rows;
}

/** [account, service, day, amount] rows, and [account, day, credit] rows (credit is positive). */
type Costs = [string, string, string, number][];
type Credits = [string, string, number][];

function saveCosts(accounts: string[], start: string, costs: Costs, credits: Credits) {
  // Several record types (usage, tax, fees) can fall on the same service and day.
  const summed = new Map<string, number>();
  for (const [a, s, d, amt] of costs) summed.set(`${a}\0${s}\0${d}`, (summed.get(`${a}\0${s}\0${d}`) ?? 0) + amt);
  const creditSums = new Map<string, number>();
  for (const [a, d, amt] of credits) creditSums.set(`${a}\0${d}`, (creditSums.get(`${a}\0${d}`) ?? 0) + amt);

  transaction(() => {
    for (const a of accounts) {
      run("DELETE FROM costs WHERE account_id=? AND day>=?", a, start);
      run("DELETE FROM credits WHERE account_id=? AND day>=?", a, start);
    }
    for (const [k, amt] of summed) run("INSERT INTO costs VALUES (?,?,?,?)", ...k.split("\0"), amt);
    for (const [k, amt] of creditSums) run("INSERT INTO credits VALUES (?,?,?)", ...k.split("\0"), amt);
  });
}

/** Reads costs for all monitored accounts, or only `only` (e.g. a newly added account). */
export async function collectCosts(only?: string[]): Promise<void> {
  const cfg = loadConfig();
  const accountIds = getAccounts()
    .map((a) => a.id)
    .filter((id) => !only || only.includes(id));

  if (cfg.billing.mode === "organization" && cfg.billing.payer_account_id) {
    // Two queries from the payer account (usage, then credits) cover every linked account.
    const payer = cfg.billing.payer_account_id;
    try {
      const ce = new CostExplorerClient(clientConfig(payer));
      const monitored = new Set(accountIds);
      const { start, end } = window(lastMonthStored(accountIds));
      const usage = await fetchDaily(ce, {
        Filter: NOT_CREDITS,
        GroupBy: [
          { Type: "DIMENSION", Key: "LINKED_ACCOUNT" },
          { Type: "DIMENSION", Key: "SERVICE" },
        ],
      }, start, end);
      const credits = await fetchDaily(ce, {
        Filter: ONLY_CREDITS,
        GroupBy: [{ Type: "DIMENSION", Key: "LINKED_ACCOUNT" }],
      }, start, end);
      saveCosts(
        accountIds,
        start,
        usage.filter((r) => monitored.has(r.keys[0])).map((r) => [r.keys[0], r.keys[1], r.day, r.amount]),
        credits.filter((r) => monitored.has(r.keys[0])).map((r) => [r.keys[0], r.day, -r.amount]),
      );
      markFinal(accountIds);
      for (const id of accountIds) recordRun("costs", id);
    } catch (e) {
      for (const id of accountIds) recordRun("costs", id, `payer ${payer}: ${errorMessage(e)}`);
    }
    return;
  }

  // Standalone accounts: one query per account per run, split by record type locally.
  await mapLimit(accountIds, cfg.max_parallel_accounts, async (id) => {
    try {
      const ce = new CostExplorerClient(clientConfig(id));
      const { start, end } = window(lastMonthStored([id]));
      const rows = await fetchDaily(ce, {
        GroupBy: [
          { Type: "DIMENSION", Key: "SERVICE" },
          { Type: "DIMENSION", Key: "RECORD_TYPE" },
        ],
      }, start, end);
      const isCredit = (r: CostRow) => CREDIT_TYPES.includes(r.keys[1]);
      saveCosts(
        [id],
        start,
        rows.filter((r) => !isCredit(r)).map((r) => [id, r.keys[0], r.day, r.amount]),
        rows.filter(isCredit).map((r) => [id, r.day, -r.amount]),
      );
      markFinal([id]);
      recordRun("costs", id);
    } catch (e) {
      recordRun("costs", id, errorMessage(e));
    }
  });
}
