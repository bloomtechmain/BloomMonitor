"use server";

import { refresh } from "next/cache";
import { listAllAccounts, removeManagedAccount, saveManagedAccount } from "@/lib/accounts";
import { testAccount, type TestStep } from "@/lib/aws";
import { SCHEDULE_CHOICES, saveSetting } from "@/lib/config";
import { collectAccountNow, runJob } from "@/lib/scheduler";

export interface FormState {
  ok: boolean;
  message: string;
  steps?: TestStep[];
}

/** Accepts "1234-5678-9012" or "1234 5678 9012" as well as plain digits. */
function parseAccountId(value: FormDataEntryValue | null): string | null {
  const id = String(value ?? "").replace(/[\s-]/g, "");
  return /^\d{12}$/.test(id) ? id : null;
}

function parseBudget(value: FormDataEntryValue | null): number | null | "invalid" {
  const s = String(value ?? "").trim().replace(/[$,]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : "invalid";
}

export async function testConnection(_prev: FormState, form: FormData): Promise<FormState> {
  const id = parseAccountId(form.get("id"));
  if (!id) return { ok: false, message: "Account ID must be 12 digits." };
  const steps = await testAccount(id);
  const ok = steps.every((s) => s.ok);
  return { ok, steps, message: ok ? "Connection works. You can add this account." : "Connection failed. See the failing step below." };
}

export async function addAccount(_prev: FormState, form: FormData): Promise<FormState> {
  const id = parseAccountId(form.get("id"));
  if (!id) return { ok: false, message: "Account ID must be 12 digits." };
  const budget = parseBudget(form.get("budget"));
  if (budget === "invalid") return { ok: false, message: "Budget must be a positive number, or empty." };
  const name = String(form.get("name") ?? "").trim() || id;

  const existing = listAllAccounts().find((a) => a.id === id);
  if (existing) return { ok: false, message: `Account ${id} is already in the list as "${existing.name}".` };

  saveManagedAccount(id, { name, budget, enabled: true }, true);
  collectAccountNow(id);
  refresh();
  return { ok: true, message: `Added ${name}. Its first inventory is being collected now.` };
}

export async function testExisting(id: string): Promise<TestStep[]> {
  return testAccount(id);
}

export async function updateAccount(id: string, form: FormData): Promise<FormState> {
  const budget = parseBudget(form.get("budget"));
  if (budget === "invalid") return { ok: false, message: "Budget must be a positive number, or empty." };
  saveManagedAccount(id, { name: String(form.get("name") ?? "").trim() || null, budget }, false);
  refresh();
  return { ok: true, message: "Saved." };
}

export async function setAccountEnabled(id: string, enabled: boolean) {
  saveManagedAccount(id, { enabled }, false);
  if (enabled) collectAccountNow(id);
  refresh();
}

export async function removeAccount(id: string) {
  const account = listAllAccounts().find((a) => a.id === id);
  // Only accounts added here can be removed; others come back from the Organization or config.yaml.
  if (account?.source === "ui") removeManagedAccount(id);
  refresh();
}

export async function saveOrganization(_prev: FormState, form: FormData): Promise<FormState> {
  const autoDiscover = form.get("auto_discover") === "on";
  const consolidated = form.get("consolidated_billing") === "on";
  const mgmt = String(form.get("management_account_id") ?? "").trim();
  const mgmtId = mgmt ? parseAccountId(mgmt) : null;
  if ((autoDiscover || consolidated) && !mgmtId) {
    return { ok: false, message: "Enter the 12-digit ID of the Organization's management account." };
  }

  saveSetting("organization", { auto_discover: autoDiscover, management_account_id: mgmtId ?? undefined });
  saveSetting("billing_mode", consolidated ? "organization" : "per_account");
  if (autoDiscover) void runJob("inventory"); // runs discovery first
  refresh();
  return {
    ok: true,
    message: autoDiscover ? "Saved. Discovering accounts from the Organization now; refresh in a minute." : "Saved.",
  };
}

export async function saveSchedule(_prev: FormState, form: FormData): Promise<FormState> {
  const schedule: Record<string, number> = {};
  for (const [key, allowed] of Object.entries(SCHEDULE_CHOICES)) {
    const v = Number(form.get(key));
    if (!(allowed as readonly number[]).includes(v)) return { ok: false, message: `Invalid value for ${key}.` };
    schedule[key] = v;
  }
  if (schedule.fast_metrics_minutes > schedule.metrics_minutes || schedule.metrics_minutes > schedule.idle_metrics_minutes) {
    return { ok: false, message: "Busy resources must be checked at least as often as normal ones, and normal ones at least as often as idle ones." };
  }
  saveSetting("schedule", schedule);
  refresh();
  return { ok: true, message: "Saved. New intervals apply from the next check." };
}
