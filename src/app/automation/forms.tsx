"use client";

import { useActionState, useState, useTransition } from "react";
import { deletePolicy, saveAutoPolicy, setPaused, setPolicyEnabled, type PolicyState } from "./actions";

const input = "w-full rounded-sm border border-line bg-panel px-2 py-1 text-[13px] outline-none focus:border-accent";
const btn = "rounded-sm border border-line bg-panel px-2.5 py-1 text-[13px] hover:bg-sub disabled:cursor-wait disabled:text-muted";
const primary =
  "rounded-sm border border-accent bg-accent px-2.5 py-1 text-[13px] text-white hover:opacity-90 disabled:cursor-wait disabled:opacity-60";

export interface KindChoice {
  kind: string;
  label: string;
  /** "size" offers the sizes list, "number" a numeric limit with `unit`, "none" no limit. */
  limit: "size" | "number" | "none";
  unit?: string;
  sizes?: string[];
  current?: string;
  downtime: boolean;
  /** Existing policy values, when editing. */
  saved?: { max: string | null; downtime: boolean; cooldown: number };
}

export function AutoPolicyForm({ target, choices }: { target: Record<string, string>; choices: KindChoice[] }) {
  const [state, action, pending] = useActionState<PolicyState, FormData>(saveAutoPolicy, { ok: true, message: "" });
  const [kind, setKind] = useState(choices[0]?.kind ?? "");
  const c = choices.find((x) => x.kind === kind);
  if (!c) return null;

  return (
    <form action={action} className="space-y-3 text-[13px]" key={kind}>
      {Object.entries(target).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Fix</span>
          <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)} className={input}>
            {choices.map((x) => (
              <option key={x.kind} value={x.kind}>
                {x.label}
                {x.saved ? " (on)" : ""}
              </option>
            ))}
          </select>
        </label>
        {c.limit !== "none" && (
          <label className="block">
            <span className="mb-1 block text-xs text-muted">
              Never go above{c.current ? ` (now ${c.current})` : ""}
            </span>
            {c.limit === "size" ? (
              <select name="max_value" defaultValue={c.saved?.max ?? c.sizes?.[1] ?? c.sizes?.[0]} className={`${input} num`}>
                {c.sizes?.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            ) : (
              <input name="max_value" type="number" min={1} required defaultValue={c.saved?.max ?? ""} placeholder={c.unit} className={`${input} num`} />
            )}
          </label>
        )}
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Wait between steps</span>
          <select name="cooldown" defaultValue={c.saved?.cooldown ?? 60} className={input}>
            {[15, 30, 60, 120, 240].map((m) => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
          </select>
        </label>
      </div>
      {c.downtime && (
        <label className="flex items-start gap-2 rounded-sm border border-warn px-3 py-2">
          <input type="checkbox" name="allow_downtime" defaultChecked={c.saved?.downtime} className="mt-0.5" />
          <span>
            <b>Allow downtime.</b> Resizing restarts the resource (EC2: 1 to 3 minutes, RDS: 5 to 10 minutes). It happens whenever the
            overload is detected, also during business hours.
          </span>
        </label>
      )}
      <div className="flex items-center gap-3">
        <button className={primary} disabled={pending}>
          {pending ? "Saving..." : c.saved ? "Update automatic fix" : "Turn on automatic fix"}
        </button>
        {state.message && <span className={state.ok ? "text-good" : "text-bad"}>{state.message}</span>}
      </div>
    </form>
  );
}

export function PolicyActions({ id, enabled }: { id: number; enabled: boolean }) {
  const [pending, start] = useTransition();
  return (
    <div className="flex gap-2">
      <button className={btn} disabled={pending} onClick={() => start(() => setPolicyEnabled(id, !enabled))}>
        {enabled ? "Pause" : "Resume"}
      </button>
      <button
        className={btn}
        disabled={pending}
        onClick={() => confirm("Remove this automatic fix?") && start(() => deletePolicy(id))}
      >
        Remove
      </button>
    </div>
  );
}

export function PauseAllButton({ paused }: { paused: boolean }) {
  const [pending, start] = useTransition();
  return (
    <button
      className={paused ? primary : btn}
      disabled={pending}
      onClick={() => (paused || confirm("Pause all automatic fixes? Alerts keep working.")) && start(() => setPaused(!paused))}
    >
      {pending ? "..." : paused ? "Resume all automatic fixes" : "Pause all automatic fixes"}
    </button>
  );
}
