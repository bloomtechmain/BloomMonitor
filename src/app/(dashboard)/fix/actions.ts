"use server";

import { redirect } from "next/navigation";
import { getAccounts } from "@/lib/accounts";
import { currentUser } from "@/lib/current-user";
import { applyFix, FIX_LABEL, type FixKind } from "@/lib/fixes";

export interface ApplyState {
  error?: string;
}

export async function applyFixAction(_prev: ApplyState, form: FormData): Promise<ApplyState> {
  const field = (k: string) => String(form.get(k) ?? "");
  const t = { account: field("account"), region: field("region"), type: field("type"), id: field("id") };
  const kind = field("kind") as FixKind;
  if (!FIX_LABEL[kind] || !getAccounts().some((a) => a.id === t.account)) return { error: "Unknown resource or fix." };
  if (form.get("downtime") === "required" && form.get("ack") !== "on") return { error: "Tick the box to confirm the downtime." };

  const mode = field("mode") === "window" ? "window" : "now";
  const result = await applyFix(t, kind, field("value"), mode, await currentUser());
  if (result.error) return { error: result.error };
  redirect(`/changes?started=${result.id}`);
}
