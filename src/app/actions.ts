"use server";

import { refresh } from "next/cache";
import { run } from "@/lib/db";
import { runJob, type Job } from "@/lib/scheduler";

export async function runNow(job: Job) {
  await runJob(job);
  refresh();
}

export async function resolveAlert(id: number) {
  run("UPDATE alerts SET status='resolved', resolved_at=? WHERE id=? AND status='open'", new Date().toISOString(), id);
  refresh();
}
