"use client";

import { useActionState, useState, useTransition } from "react";
import type { TestStep } from "@/lib/aws";
import {
  addAccount,
  removeAccount,
  saveOrganization,
  saveSchedule,
  setAccountEnabled,
  testConnection,
  testExisting,
  updateAccount,
  type FormState,
} from "./actions";

const input =
  "w-full rounded-sm border border-line bg-panel px-2 py-1 text-[13px] outline-none focus:border-accent disabled:text-muted";
const btn = "rounded-sm border border-line bg-panel px-2.5 py-1 text-[13px] hover:bg-sub disabled:cursor-wait disabled:text-muted";
const primary =
  "rounded-sm border border-accent bg-accent px-2.5 py-1 text-[13px] text-white hover:opacity-90 disabled:cursor-wait disabled:opacity-60";
const empty: FormState = { ok: true, message: "" };

function Steps({ steps }: { steps: TestStep[] }) {
  return (
    <ol className="mt-2 space-y-1 text-[13px]">
      {steps.map((s) => (
        <li key={s.name} className="flex gap-2">
          <span className={`mt-1.5 inline-block h-2 w-2 shrink-0 ${s.ok ? "bg-good" : "bg-bad"}`} />
          <span>
            {s.name}
            <span className={`block break-all text-xs ${s.ok ? "text-muted" : "text-bad"}`}>{s.detail}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function Message({ state }: { state: FormState }) {
  if (!state.message) return null;
  return <p className={`text-[13px] ${state.ok ? "text-good" : "text-bad"}`}>{state.message}</p>;
}

export function AddAccountForm() {
  const [addState, add, adding] = useActionState(addAccount, empty);
  const [testState, test, testing] = useActionState(testConnection, empty);
  const [last, setLast] = useState<"add" | "test" | null>(null);
  const state = last === "add" ? addState : last === "test" ? testState : empty;

  return (
    <form action={add} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_10rem]">
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Account ID</span>
          <input name="id" required inputMode="numeric" placeholder="123456789012" className={`${input} num`} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Name</span>
          <input name="name" placeholder="Production" className={input} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Monthly budget, USD (optional)</span>
          <input name="budget" inputMode="decimal" placeholder="1000" className={`${input} num`} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" formAction={test} onClick={() => setLast("test")} disabled={testing || adding} className={btn}>
          {testing ? "Testing..." : "Test connection"}
        </button>
        <button type="submit" onClick={() => setLast("add")} disabled={testing || adding} className={primary}>
          {adding ? "Adding..." : "Add account"}
        </button>
        <Message state={state} />
      </div>
      {last === "test" && testState.steps && <Steps steps={testState.steps} />}
    </form>
  );
}

export function AccountActions({
  id,
  name,
  budget,
  enabled,
  removable,
}: {
  id: string;
  name: string;
  budget: number | null;
  enabled: boolean;
  removable: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [steps, setSteps] = useState<TestStep[] | null>(null);
  const [message, setMessage] = useState<FormState>(empty);
  const [pending, start] = useTransition();

  if (editing) {
    return (
      <form
        className="flex flex-wrap items-center gap-2"
        action={(form) =>
          start(async () => {
            const result = await updateAccount(id, form);
            setMessage(result);
            if (result.ok) setEditing(false);
          })
        }
      >
        <input name="name" defaultValue={name} aria-label="Name" className={`${input} w-40`} />
        <input name="budget" defaultValue={budget ?? ""} placeholder="Budget" aria-label="Monthly budget" className={`${input} num w-24`} />
        <button type="submit" disabled={pending} className={primary}>
          Save
        </button>
        <button type="button" onClick={() => setEditing(false)} className={btn}>
          Cancel
        </button>
        {!message.ok && <span className="text-xs text-bad">{message.message}</span>}
      </form>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        <button className={btn} onClick={() => setEditing(true)}>
          Edit
        </button>
        <button className={btn} disabled={pending} onClick={() => start(async () => setSteps(await testExisting(id)))}>
          {pending && !steps ? "Testing..." : "Test"}
        </button>
        <button className={btn} disabled={pending} onClick={() => start(() => setAccountEnabled(id, !enabled))}>
          {enabled ? "Pause" : "Resume"}
        </button>
        {removable && (
          <button
            className={`${btn} text-bad`}
            disabled={pending}
            onClick={() => {
              if (confirm(`Remove ${name} (${id}) and delete all data collected for it?`)) start(() => removeAccount(id));
            }}
          >
            Remove
          </button>
        )}
      </div>
      {steps && (
        <div className="mt-1 max-w-md">
          <Steps steps={steps} />
          <button className="mt-1 text-xs text-muted hover:underline" onClick={() => setSteps(null)}>
            Hide
          </button>
        </div>
      )}
    </div>
  );
}

export function OrganizationForm({
  autoDiscover,
  managementAccountId,
  consolidatedBilling,
}: {
  autoDiscover: boolean;
  managementAccountId: string;
  consolidatedBilling: boolean;
}) {
  const [state, save, saving] = useActionState(saveOrganization, empty);
  return (
    <form action={save} className="space-y-3 text-[13px]">
      <label className="flex items-start gap-2">
        <input type="checkbox" name="auto_discover" defaultChecked={autoDiscover} className="mt-0.5" />
        <span>
          Discover accounts automatically from AWS Organizations
          <span className="block text-xs text-muted">Every active account is added, including ones created later. Checked hourly.</span>
        </span>
      </label>
      <label className="flex items-start gap-2">
        <input type="checkbox" name="consolidated_billing" defaultChecked={consolidatedBilling} className="mt-0.5" />
        <span>
          Read billing for all accounts from the management account
          <span className="block text-xs text-muted">One Cost Explorer query covers every account (about $1/month in total).</span>
        </span>
      </label>
      <label className="block max-w-xs">
        <span className="mb-1 block text-xs text-muted">Management account ID</span>
        <input name="management_account_id" defaultValue={managementAccountId} placeholder="123456789012" className={`${input} num`} />
      </label>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={saving} className={primary}>
          {saving ? "Saving..." : "Save"}
        </button>
        <Message state={state} />
      </div>
    </form>
  );
}

export function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-center gap-2">
      <code className="num break-all rounded-sm border border-line bg-sub px-1.5 py-0.5">{value}</code>
      <button
        type="button"
        className="text-xs text-accent hover:underline"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

const SCHEDULE_FIELDS = [
  { key: "fast_metrics_minutes", label: "Near or over a limit", unit: "min" },
  { key: "metrics_minutes", label: "Normal", unit: "min" },
  { key: "idle_metrics_minutes", label: "Idle or no recent data", unit: "min" },
  { key: "cost_hours", label: "Costs (Cost Explorer)", unit: "h" },
] as const;

export function ScheduleForm({ values, choices }: { values: Record<string, number>; choices: Record<string, readonly number[]> }) {
  const [state, action, pending] = useActionState(saveSchedule, empty);
  return (
    <form action={action} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-4">
        {SCHEDULE_FIELDS.map((f) => (
          <label key={f.key} className="block">
            <span className="mb-1 block text-xs text-muted">{f.label}</span>
            <select name={f.key} defaultValue={values[f.key]} className={input}>
              {choices[f.key].map((v) => (
                <option key={v} value={v}>
                  every {v} {f.unit}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <button className={primary} disabled={pending}>
          {pending ? "Saving..." : "Save intervals"}
        </button>
        <Message state={state} />
      </div>
    </form>
  );
}
