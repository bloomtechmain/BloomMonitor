"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { resolveAlert, runNow } from "@/app/actions";
import type { Job } from "@/lib/scheduler";

const btn =
  "rounded-sm border border-line bg-panel px-2.5 py-1 text-[13px] hover:bg-sub disabled:cursor-wait disabled:text-muted";

export function RunButton({ job, label }: { job: Job; label: string }) {
  const [pending, start] = useTransition();
  return (
    <button className={btn} disabled={pending} onClick={() => start(() => runNow(job))}>
      {pending ? "Running..." : label}
    </button>
  );
}

export function ResolveButton({ id }: { id: number }) {
  const [pending, start] = useTransition();
  return (
    <button className={btn} disabled={pending} onClick={() => start(() => resolveAlert(id))}>
      {pending ? "..." : "Resolve"}
    </button>
  );
}

/** Re-renders the page every few seconds, e.g. while a change is running. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}
