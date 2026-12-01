"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAccounts } from "@/lib/accounts";
import { applyFix, FIX_LABEL, type FixKind } from "@/lib/fixes";

export interface ApplyState {
  error?: string;
}

/** The basic-auth user who confirmed the change, for the change history. */
async function currentUser() {
  const auth = (await headers()).get("authorization");
  if (auth?.startsWith("Basic ")) return atob(auth.slice(6)).split(":")[0] || "unknown";
  return "local";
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
