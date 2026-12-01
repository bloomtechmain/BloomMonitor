"use client";

import { useActionState, useState } from "react";
import type { FixKind, FixPreview, Target } from "@/lib/fixes";
import { applyFixAction, type ApplyState } from "./actions";

const primary =
  "rounded-sm border border-accent bg-accent px-3 py-1.5 text-[13px] text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function Delta({ from, to }: { from?: number | null; to?: number | null }) {
  if (to == null) return <span className="text-muted">price unavailable</span>;
  if (from == null) return <span className="num">{money(to)}/month</span>;
  const d = to - from;
  return (
    <span className="num">
      {money(to)}/month{" "}
      <span className={d > 0 ? "text-warn" : "text-good"}>
        ({d > 0 ? "+" : "-"}
        {money(Math.abs(d))})
      </span>
    </span>
  );
}

export function FixForm({ target, kind, preview, preset }: { target: Target; kind: FixKind; preview: FixPreview; preset?: string }) {
  const [state, action, pending] = useActionState<ApplyState, FormData>(applyFixAction, {});
  const initial = preview.options.find((o) => o.value === preset)?.value ?? preview.options[0]?.value;
  const [value, setValue] = useState(initial);
  const [mode, setMode] = useState<"now" | "window">("now");
  const [ack, setAck] = useState(false);
  const needsAck = !!preview.downtime && mode === "now";
  const chosen = preview.options.find((o) => o.value === value);

  return (
    <form action={action} className="space-y-4 text-[13px]">
      {Object.entries({ ...target, kind }).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <input type="hidden" name="downtime" value={needsAck ? "required" : ""} />

      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-xs text-muted">Change to</legend>
        {preview.options.map((o) => (
          <label key={o.value} className={`flex cursor-pointer items-center gap-3 rounded-sm border px-3 py-2 ${value === o.value ? "border-accent bg-sub" : "border-line"}`}>
            <input type="radio" name="value" value={o.value} checked={value === o.value} onChange={() => setValue(o.value)} />
            <span className="num w-40 font-medium">{o.label}</span>
            <span className="w-40 text-muted">{o.detail}</span>
            {(o.monthly !== undefined || preview.current.monthly !== undefined) && <Delta from={preview.current.monthly} to={o.monthly} />}
          </label>
        ))}
      </fieldset>

      {preview.window && (
        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-xs text-muted">When</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="mode" value="now" checked={mode === "now"} onChange={() => setMode("now")} />
            Apply now
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="mode" value="window" checked={mode === "window"} onChange={() => setMode("window")} />
            In the next maintenance window <span className="num text-muted">({preview.window} UTC)</span>
          </label>
        </fieldset>
      )}

      {preview.downtime && (
        <div className="rounded-sm border border-warn px-3 py-2">
          <p className="font-medium text-warn">Downtime</p>
          <p>{mode === "window" ? `Applied in the maintenance window. ${preview.downtime}` : preview.downtime}</p>
          {needsAck && (
            <label className="mt-2 flex items-center gap-2">
              <input type="checkbox" name="ack" checked={ack} onChange={(e) => setAck(e.target.checked)} />I understand the resource will be
              unavailable during the change.
            </label>
          )}
        </div>
      )}

      {state.error && <p className="text-bad">{state.error}</p>}
      <div className="flex items-center gap-3">
        <button className={primary} disabled={pending || !chosen || (needsAck && !ack)}>
          {pending ? "Starting..." : `${mode === "window" ? "Schedule" : "Apply"}: ${preview.current.label} → ${chosen?.label ?? ""}`}
        </button>
        <span className="text-xs text-muted">The change runs in AWS and is logged on the Changes page.</span>
      </div>
    </form>
  );
}
