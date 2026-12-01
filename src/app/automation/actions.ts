"use server";

import { headers } from "next/headers";
import { refresh } from "next/cache";
import { getAccounts } from "@/lib/accounts";
import { get, run } from "@/lib/db";
import { FIXES_BY_TYPE, largerSizes, previewFix, type FixKind } from "@/lib/fixes";
import { AUTO_KINDS, setAutoFixPaused } from "@/lib/fixes/auto";

export interface PolicyState {
  ok: boolean;
  message: string;
}

async function currentUser() {
  const auth = (await headers()).get("authorization");
  if (auth?.startsWith("Basic ")) return atob(auth.slice(6)).split(":")[0] || "unknown";
  return "local";
}

export async function saveAutoPolicy(_prev: PolicyState, form: FormData): Promise<PolicyState> {
  const field = (k: string) => String(form.get(k) ?? "").trim();
  const t = { account: field("account"), region: field("region"), type: field("type"), id: field("id") };
  const kind = field("kind") as FixKind;
  if (!getAccounts().some((a) => a.id === t.account)) return { ok: false, message: "Unknown account." };
  if (!AUTO_KINDS.includes(kind) || !FIXES_BY_TYPE[t.type]?.includes(kind)) return { ok: false, message: "This fix can't be automated for this resource." };

  const resource = get<{ size: string | null }>(
    "SELECT size FROM resources WHERE account_id=? AND region=? AND type=? AND resource_id=?",
    t.account,
    t.region,
    t.type,
    t.id,
  );
  if (!resource) return { ok: false, message: "Resource not found." };

  let max: string | null = field("max_value") || null;
  if (kind === "resize-up") {
    if (!max || !largerSizes(resource.size ?? "").includes(max)) return { ok: false, message: "Choose the largest size it may grow to." };
    if (form.get("allow_downtime") !== "on") {
      return { ok: false, message: "Resizing restarts the resource. Tick 'Allow downtime' to let it resize automatically." };
    }
  } else if (kind === "dynamodb-ondemand") {
    max = null;
  } else if (!max || !(Number(max) > 0) || !Number.isInteger(Number(max))) {
    return { ok: false, message: "Enter the maximum as a whole number." };
  }
  const cooldown = Number(field("cooldown"));
  if (![15, 30, 60, 120, 240].includes(cooldown)) return { ok: false, message: "Invalid cooldown." };

  // The operator role must exist, or the policy could never act.
  const preview = await previewFix(t, kind);
  if (preview.setupNeeded) return { ok: false, message: "The BloomMonitorOperator role is not set up in this account. Deploy it first (see the Accounts page)." };

  run(
    `INSERT INTO autofix_policies (account_id, region, type, resource_id, kind, max_value, allow_downtime, cooldown_minutes, enabled, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,1,?,?)
     ON CONFLICT (account_id, region, type, resource_id, kind) DO UPDATE SET
       max_value=excluded.max_value, allow_downtime=excluded.allow_downtime, cooldown_minutes=excluded.cooldown_minutes, enabled=1`,
    t.account,
    t.region,
    t.type,
    t.id,
    kind,
    max,
    form.get("allow_downtime") === "on" ? 1 : 0,
    cooldown,
    await currentUser(),
    new Date().toISOString(),
  );
  refresh();
  return {
    ok: true,
    message: preview.blocked
      ? `Saved, but this fix is currently blocked: ${preview.blocked}`
      : "Saved. BloomMonitor will apply this fix by itself when the resource's alert fires.",
  };
}

export async function setPolicyEnabled(id: number, enabled: boolean) {
  run("UPDATE autofix_policies SET enabled=? WHERE id=?", enabled ? 1 : 0, id);
  refresh();
}

export async function deletePolicy(id: number) {
  run("DELETE FROM autofix_policies WHERE id=?", id);
  refresh();
}

export async function setPaused(paused: boolean) {
  setAutoFixPaused(paused);
  refresh();
}
