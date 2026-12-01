import { runJob, schedulerStatus, type Job } from "@/lib/scheduler";

const JOBS: Job[] = ["inventory", "metrics", "costs"];

/** GET: scheduler status. POST ?job=inventory|metrics|costs: run a job now and wait for it. */
export async function GET() {
  return Response.json(schedulerStatus());
}

export async function POST(request: Request) {
  const job = new URL(request.url).searchParams.get("job") as Job;
  if (!JOBS.includes(job)) return Response.json({ error: `job must be one of ${JOBS.join(", ")}` }, { status: 400 });
  const ran = await runJob(job);
  return Response.json({ job, ran, ...schedulerStatus() }, { status: ran ? 200 : 409 });
}
