import { DescribeTableCommand, DynamoDBClient, UpdateTableCommand } from "@aws-sdk/client-dynamodb";
import {
  DescribeInstancesCommand,
  DescribeInstanceTypeOfferingsCommand,
  DescribeInstanceTypesCommand,
  EC2Client,
  ModifyInstanceAttributeCommand,
  StartInstancesCommand,
  StopInstancesCommand,
  waitUntilInstanceRunning,
  waitUntilInstanceStopped,
  type _InstanceType,
} from "@aws-sdk/client-ec2";
import { DescribeServicesCommand, ECSClient, UpdateServiceCommand } from "@aws-sdk/client-ecs";
import { GetAccountSettingsCommand, GetFunctionConcurrencyCommand, LambdaClient, PutFunctionConcurrencyCommand } from "@aws-sdk/client-lambda";
import {
  DescribeDBInstancesCommand,
  DescribeOrderableDBInstanceOptionsCommand,
  ModifyDBInstanceCommand,
  RDSClient,
  type DBInstance,
} from "@aws-sdk/client-rds";
import { clientConfig, errorMessage } from "../aws";
import { collectInventory } from "../collectors/inventory";
import { get, run } from "../db";
import type { ResourceLoad } from "../load";
import { ec2Price, rdsPrice } from "./pricing";

export type FixKind = "resize-up" | "resize-down" | "rds-storage" | "rds-autoscale" | "ecs-tasks" | "lambda-concurrency" | "dynamodb-ondemand";

export const FIX_LABEL: Record<FixKind, string> = {
  "resize-up": "Resize up",
  "resize-down": "Resize down",
  "rds-storage": "Add storage",
  "rds-autoscale": "Turn on storage autoscaling",
  "ecs-tasks": "Add tasks",
  "lambda-concurrency": "Raise concurrency",
  "dynamodb-ondemand": "Switch to on-demand",
};

/** Fixes that can be applied to a resource type at any time (offered on the resource page). */
export const FIXES_BY_TYPE: Partial<Record<string, FixKind[]>> = {
  ec2: ["resize-up", "resize-down"],
  rds: ["resize-up", "resize-down", "rds-storage", "rds-autoscale"],
  ecs: ["ecs-tasks"],
  lambda: ["lambda-concurrency"],
  dynamodb: ["dynamodb-ondemand"],
};

export interface Target {
  account: string;
  region: string;
  type: string;
  id: string;
}

/** Which fixes address the problem the Resources page found, best first. */
export function suggestFixes(r: ResourceLoad): FixKind[] {
  if (r.status === "underused") return r.type === "ec2" || r.type === "rds" ? ["resize-down"] : [];
  if (r.status !== "overloaded" && r.status !== "near") return [];
  const hot = new Set(r.values.filter((v) => v.level).map((v) => v.key));
  switch (r.type) {
    case "ec2":
      return hot.has("StatusCheckFailed") && hot.size === 1 ? [] : ["resize-up"];
    case "rds":
      if (hot.has("FreeStorageSpaceGB")) return hot.size === 1 ? ["rds-storage", "rds-autoscale"] : ["rds-storage", "resize-up"];
      return ["resize-up"];
    case "ecs":
      return ["ecs-tasks"];
    case "lambda":
      return hot.has("Throttles") ? ["lambda-concurrency"] : [];
    case "dynamodb":
      return hot.has("ReadThrottleEvents") || hot.has("WriteThrottleEvents") ? ["dynamodb-ondemand"] : [];
    default:
      return [];
  }
}

export interface FixOption {
  value: string;
  label: string;
  detail?: string;
  monthly?: number | null;
}

export interface FixPreview {
  title: string;
  current: { value: string; label: string; detail?: string; monthly?: number | null };
  options: FixOption[];
  /** Shown as a warning that must be acknowledged; null means no downtime. */
  downtime: string | null;
  /** RDS can hold a change until the next maintenance window. */
  window: string | null;
  notes: string[];
  blocked?: string;
  /** The operator role is missing in this account. */
  setupNeeded?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Sizes

const SIZES = ["nano", "micro", "small", "medium", "large", "xlarge", "2xlarge", "3xlarge", "4xlarge", "6xlarge", "8xlarge", "9xlarge", "10xlarge", "12xlarge", "16xlarge", "18xlarge", "24xlarge", "32xlarge", "48xlarge"];

function splitType(t: string) {
  const db = t.startsWith("db.");
  const [family, size] = (db ? t.slice(3) : t).split(".");
  return { prefix: db ? "db." : "", family, size, rank: SIZES.indexOf(size) };
}

/** Same-family sizes next to `current`: up to `count` larger (dir 1) or smaller (dir -1). */
function neighbours(current: string, available: string[], dir: 1 | -1, count: number) {
  const cur = splitType(current);
  return available
    .map((t) => ({ t, ...splitType(t) }))
    .filter((x) => x.family === cur.family && x.rank >= 0 && (dir > 0 ? x.rank > cur.rank : x.rank < cur.rank))
    .sort((a, b) => (a.rank - b.rank) * dir)
    .slice(0, count)
    .map((x) => x.t);
}

const candidateClasses = (current: string, dir: 1 | -1, count: number) => {
  const { prefix, family, rank } = splitType(current);
  const out: string[] = [];
  for (let i = rank + dir; i >= 0 && i < SIZES.length && out.length < count + 3; i += dir) out.push(`${prefix}${family}.${SIZES[i]}`);
  return out;
};

/** Larger sizes in the same family, for picking an automatic-scaling limit (checked against AWS when applied). */
export function largerSizes(current: string, count = 6): string[] {
  const { prefix, family, rank } = splitType(current);
  if (rank < 0) return [];
  return SIZES.slice(rank + 1, rank + 1 + count).map((s) => `${prefix}${family}.${s}`);
}

/** Whether `value` stays within a limit: same family and no larger for sizes, numerically otherwise. */
export function withinLimit(kind: FixKind, value: string, max: string | null): boolean {
  if (!max) return kind === "dynamodb-ondemand";
  if (kind === "resize-up") {
    const v = splitType(value);
    const m = splitType(max);
    return v.prefix === m.prefix && v.family === m.family && v.rank >= 0 && v.rank <= m.rank;
  }
  return Number(value) <= Number(max);
}

const gib = (mib?: number) => (mib == null ? undefined : `${Math.round((mib / 1024) * 10) / 10} GiB`);

// ---------------------------------------------------------------------------------------------
// Previews

const isSetupError = (e: unknown) => /sts:AssumeRole|AccessDenied.*AssumeRole|not authorized to perform: sts/i.test(errorMessage(e));

export async function previewFix(t: Target, kind: FixKind): Promise<FixPreview> {
  try {
    if (t.type === "ec2" && (kind === "resize-up" || kind === "resize-down")) return await previewEc2(t, kind === "resize-up" ? 1 : -1);
    if (t.type === "rds" && (kind === "resize-up" || kind === "resize-down")) return await previewRdsClass(t, kind === "resize-up" ? 1 : -1);
    if (t.type === "rds" && kind === "rds-storage") return await previewRdsStorage(t);
    if (t.type === "rds" && kind === "rds-autoscale") return await previewRdsAutoscale(t);
    if (t.type === "ecs" && kind === "ecs-tasks") return await previewEcs(t);
    if (t.type === "lambda" && kind === "lambda-concurrency") return await previewLambda(t);
    if (t.type === "dynamodb" && kind === "dynamodb-ondemand") return await previewDynamo(t);
    return blocked(FIX_LABEL[kind] ?? kind, "This fix is not available for this resource type.");
  } catch (e) {
    if (isSetupError(e)) {
      return { ...blocked(FIX_LABEL[kind], "The BloomMonitorOperator role is not set up in this account."), setupNeeded: true };
    }
    return blocked(FIX_LABEL[kind], `Could not read the resource from AWS: ${errorMessage(e)}`);
  }
}

function blocked(title: string, reason: string): FixPreview {
  return { title, current: { value: "", label: "-" }, options: [], downtime: null, window: null, notes: [], blocked: reason };
}

async function describeInstance(t: Target) {
  const ec2 = new EC2Client(clientConfig(t.account, t.region, "operator"));
  const inst = (await ec2.send(new DescribeInstancesCommand({ InstanceIds: [t.id] }))).Reservations?.[0]?.Instances?.[0];
  if (!inst) throw new Error(`instance ${t.id} not found`);
  return { ec2, inst };
}

async function previewEc2(t: Target, dir: 1 | -1): Promise<FixPreview> {
  const { ec2, inst } = await describeInstance(t);
  const current = inst.InstanceType!;
  const title = `${dir > 0 ? "Resize up" : "Resize down"} EC2 instance`;
  const asg = inst.Tags?.find((x) => x.Key === "aws:autoscaling:groupName")?.Value;
  const state = inst.State?.Name ?? "";
  if (asg) return blocked(title, `This instance belongs to the Auto Scaling group "${asg}". Change the group's launch template instead, or the group will replace the instance.`);
  if (inst.InstanceLifecycle === "spot") return blocked(title, "Spot instances can't be resized. Launch a new instance of the size you need.");
  if (inst.RootDeviceType !== "ebs") return blocked(title, "Instance-store backed instances can't be stopped, so they can't be resized.");
  if (state !== "running" && state !== "stopped") return blocked(title, `The instance is ${state}. Try again when it is running or stopped.`);

  const { family } = splitType(current);
  const offered = (
    await ec2.send(
      new DescribeInstanceTypeOfferingsCommand({ LocationType: "region", Filters: [{ Name: "instance-type", Values: [`${family}.*`] }] }),
    )
  ).InstanceTypeOfferings?.map((o) => o.InstanceType!) ?? [];
  const targets = neighbours(current, offered, dir, dir > 0 ? 3 : 2);
  if (!targets.length) return blocked(title, `There is no ${dir > 0 ? "larger" : "smaller"} ${family} size in ${t.region}.`);

  const specs = new Map<string, string>(
    ((await ec2.send(new DescribeInstanceTypesCommand({ InstanceTypes: [current, ...targets] as _InstanceType[] }))).InstanceTypes ?? []).map((s) => [
      s.InstanceType!,
      `${s.VCpuInfo?.DefaultVCpus} vCPU, ${gib(s.MemoryInfo?.SizeInMiB)}`,
    ]),
  );
  const prices = await Promise.all([current, ...targets].map((x) => ec2Price(x, t.region)));

  const notes: string[] = [];
  const publicIp = inst.PublicIpAddress;
  const elastic = inst.NetworkInterfaces?.some((n) => n.Association?.IpOwnerId && n.Association.IpOwnerId !== "amazon");
  if (state === "running" && publicIp && !elastic) {
    notes.push(`Its public IP ${publicIp} will change after the restart. Attach an Elastic IP first if anything connects to that address.`);
  }
  if (dir < 0) notes.push("Memory use isn't measured without the CloudWatch agent. Check that the application fits in the smaller memory.");
  if (state === "stopped") notes.push("The instance is stopped. Its type is changed and it stays stopped.");
  notes.push("Prices are on-demand Linux prices; reserved instances or savings plans may change the real cost.");

  return {
    title,
    current: { value: current, label: current, detail: specs.get(current), monthly: prices[0]?.monthly },
    options: targets.map((x, i) => ({ value: x, label: x, detail: specs.get(x), monthly: prices[i + 1]?.monthly })),
    downtime: state === "running" ? "The instance is stopped, resized and started again. Expect 1 to 3 minutes of downtime." : null,
    window: null,
    notes,
  };
}

async function describeDb(t: Target) {
  const rds = new RDSClient(clientConfig(t.account, t.region, "operator"));
  const db = (await rds.send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: t.id }))).DBInstances?.[0];
  if (!db) throw new Error(`database ${t.id} not found`);
  return { rds, db };
}

function dbBusy(db: DBInstance, title: string) {
  return db.DBInstanceStatus !== "available" ? blocked(title, `The database is "${db.DBInstanceStatus}". Try again when it is available.`) : null;
}

async function previewRdsClass(t: Target, dir: 1 | -1): Promise<FixPreview> {
  const { rds, db } = await describeDb(t);
  const title = `${dir > 0 ? "Resize up" : "Resize down"} RDS database`;
  const busy = dbBusy(db, title);
  if (busy) return busy;
  const current = db.DBInstanceClass!;

  const candidates = candidateClasses(current, dir, dir > 0 ? 3 : 2);
  const orderable = await Promise.all(
    candidates.map(async (c) => {
      const resp = await rds.send(
        new DescribeOrderableDBInstanceOptionsCommand({ Engine: db.Engine, EngineVersion: db.EngineVersion, DBInstanceClass: c, MaxRecords: 20 }),
      );
      return resp.OrderableDBInstanceOptions?.length ? c : null;
    }),
  );
  const targets = orderable.filter((c): c is string => !!c).slice(0, dir > 0 ? 3 : 2);
  if (!targets.length) return blocked(title, `There is no ${dir > 0 ? "larger" : "smaller"} class in this family for ${db.Engine} ${db.EngineVersion}.`);

  const prices = await Promise.all([current, ...targets].map((c) => rdsPrice(c, t.region, db.Engine!, !!db.MultiAZ)));
  const spec = (i: number) => (prices[i]?.vcpu ? `${prices[i]!.vcpu} vCPU, ${prices[i]!.memory}` : undefined);
  const notes: string[] = [];
  if (db.PendingModifiedValues?.DBInstanceClass) notes.push(`A change to ${db.PendingModifiedValues.DBInstanceClass} is already waiting for the maintenance window.`);
  if (current.includes(".t") && dir > 0) notes.push("Low free memory is normal for PostgreSQL and MySQL on small instances; they use spare memory for caching.");

  return {
    title,
    current: { value: current, label: current, detail: spec(0), monthly: prices[0]?.monthly },
    options: targets.map((c, i) => ({ value: c, label: c, detail: spec(i + 1), monthly: prices[i + 1]?.monthly })),
    downtime: db.MultiAZ
      ? "AWS switches to the standby while resizing. Connections drop for about 1 to 2 minutes."
      : "The database restarts on the new class. Expect 5 to 10 minutes of downtime.",
    window: db.PreferredMaintenanceWindow ?? "the next maintenance window",
    notes,
  };
}

const isAurora = (db: DBInstance) => db.Engine?.startsWith("aurora");

async function previewRdsStorage(t: Target): Promise<FixPreview> {
  const { db } = await describeDb(t);
  const title = "Add RDS storage";
  if (isAurora(db)) return blocked(title, "Aurora storage grows automatically.");
  const busy = dbBusy(db, title);
  if (busy) return busy;
  const cur = db.AllocatedStorage!;
  const max = db.StorageType === "standard" ? 3072 : 65536;
  const options = [...new Set([Math.ceil(cur * 1.25), Math.ceil(cur * 1.5), cur * 2].map((g) => Math.min(Math.max(g, cur + 1), max)))].filter((g) => g > cur);
  if (!options.length) return blocked(title, `The database already has the maximum storage (${max} GB).`);
  const notes = [
    "Storage can only grow. It can't be reduced later.",
    "After this change, AWS blocks further storage changes for 6 hours.",
    "Storage is billed per GB-month. For gp3 this is about $0.115 to $0.14 per GB depending on the region.",
  ];
  if (db.MaxAllocatedStorage) notes.unshift(`Storage autoscaling is already on, up to ${db.MaxAllocatedStorage} GB.`);
  return {
    title,
    current: { value: String(cur), label: `${cur} GB`, detail: db.StorageType },
    options: options.map((g) => ({ value: String(g), label: `${g} GB`, detail: `+${g - cur} GB` })),
    downtime: null,
    window: null,
    notes,
  };
}

async function previewRdsAutoscale(t: Target): Promise<FixPreview> {
  const { db } = await describeDb(t);
  const title = "Turn on RDS storage autoscaling";
  if (isAurora(db)) return blocked(title, "Aurora storage grows automatically.");
  const busy = dbBusy(db, title);
  if (busy) return busy;
  const cur = db.AllocatedStorage!;
  const now = db.MaxAllocatedStorage ?? cur;
  const options = [...new Set([Math.max(cur * 2, cur + 20), cur * 5, 1000].map((g) => Math.min(g, 65536)))].filter((g) => g > now).sort((a, b) => a - b);
  if (!options.length) return blocked(title, `Autoscaling is already on, up to ${now} GB.`);
  return {
    title,
    current: { value: String(db.MaxAllocatedStorage ?? ""), label: db.MaxAllocatedStorage ? `Up to ${now} GB` : "Off", detail: `${cur} GB allocated` },
    options: options.map((g) => ({ value: String(g), label: `Up to ${g} GB` })),
    downtime: null,
    window: null,
    notes: ["Costs nothing until storage actually grows. AWS adds space when free space drops below 10%."],
  };
}

async function describeEcs(t: Target) {
  const [cluster, service] = t.id.split("/");
  const ecs = new ECSClient(clientConfig(t.account, t.region, "operator"));
  const svc = (await ecs.send(new DescribeServicesCommand({ cluster, services: [service] }))).services?.[0];
  if (!svc) throw new Error(`service ${t.id} not found`);
  return { ecs, svc, cluster, service };
}

async function previewEcs(t: Target): Promise<FixPreview> {
  const { svc } = await describeEcs(t);
  const cur = svc.desiredCount ?? 0;
  const options = [...new Set([cur + 1, cur + 2, Math.max(cur * 2, 1)])].filter((n) => n > cur).sort((a, b) => a - b);
  const notes = ["If the service uses auto scaling, its policy may change the count again. Raise the minimum there for a lasting change."];
  if (svc.launchType === "EC2") notes.push("The cluster's EC2 instances need free CPU and memory for the extra tasks.");
  notes.push("Each extra task costs the same as one of the current tasks.");
  return {
    title: "Add ECS tasks",
    current: { value: String(cur), label: `${cur} tasks`, detail: `${svc.runningCount ?? 0} running` },
    options: options.map((n) => ({ value: String(n), label: `${n} tasks`, detail: `+${n - cur}` })),
    downtime: null,
    window: null,
    notes,
  };
}

async function previewLambda(t: Target): Promise<FixPreview> {
  const lambda = new LambdaClient(clientConfig(t.account, t.region, "operator"));
  const title = "Raise Lambda concurrency";
  const [conc, account] = await Promise.all([
    lambda.send(new GetFunctionConcurrencyCommand({ FunctionName: t.id })),
    lambda.send(new GetAccountSettingsCommand({})),
  ]);
  const reserved = conc.ReservedConcurrentExecutions;
  const limit = account.AccountLimit?.ConcurrentExecutions ?? 0;
  if (reserved == null) {
    return blocked(
      title,
      `This function has no reserved concurrency, so it shares the account limit of ${limit}. Throttling means the whole account is at its limit: request a higher "Concurrent executions" quota for Lambda in Service Quotas.`,
    );
  }
  // AWS keeps at least 100 executions unreserved for the rest of the account.
  const ceiling = reserved + (account.AccountLimit?.UnreservedConcurrentExecutions ?? 0) - 100;
  const options = [...new Set([reserved * 2, reserved * 3, ceiling].map((n) => Math.min(n, ceiling)))].filter((n) => n > reserved).sort((a, b) => a - b);
  if (!options.length) return blocked(title, `The account has no unreserved concurrency left (limit ${limit}). Request a higher quota in Service Quotas.`);
  return {
    title,
    current: { value: String(reserved), label: `${reserved} reserved` },
    options: options.map((n) => ({ value: String(n), label: `${n} reserved` })),
    downtime: null,
    window: null,
    notes: ["Reserved concurrency is free. It is taken from the account's shared pool, so other functions get less."],
  };
}

async function previewDynamo(t: Target): Promise<FixPreview> {
  const ddb = new DynamoDBClient(clientConfig(t.account, t.region, "operator"));
  const table = (await ddb.send(new DescribeTableCommand({ TableName: t.id }))).Table;
  const title = "Switch DynamoDB table to on-demand";
  const mode = table?.BillingModeSummary?.BillingMode ?? "PROVISIONED";
  if (mode === "PAY_PER_REQUEST") {
    return blocked(title, "The table is already on-demand. Throttling then comes from hot partition keys or sudden traffic over twice the previous peak.");
  }
  if (table?.TableStatus !== "ACTIVE") return blocked(title, `The table is ${table?.TableStatus}. Try again when it is active.`);
  const rcu = table.ProvisionedThroughput?.ReadCapacityUnits;
  const wcu = table.ProvisionedThroughput?.WriteCapacityUnits;
  return {
    title,
    current: { value: "PROVISIONED", label: "Provisioned", detail: `${rcu} RCU, ${wcu} WCU` },
    options: [{ value: "PAY_PER_REQUEST", label: "On-demand", detail: "scales automatically, billed per request" }],
    downtime: null,
    window: null,
    notes: [
      "On-demand is often cheaper for spiky tables and more expensive for steady, high traffic.",
      "You can switch back to provisioned once every 24 hours.",
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Applying

export interface ChangeRow {
  id: number;
  account_id: string;
  region: string;
  type: string;
  resource_id: string;
  kind: FixKind;
  from_value: string | null;
  to_value: string;
  mode: "now" | "window";
  status: "running" | "done" | "scheduled" | "failed";
  message: string | null;
  requested_by: string | null;
  created_at: string;
  finished_at: string | null;
}

function update(id: number, status: ChangeRow["status"], message: string) {
  const finished = status === "running" ? null : new Date().toISOString();
  run("UPDATE changes SET status=?, message=?, finished_at=? WHERE id=?", status, message, finished, id);
}

/**
 * Re-checks the fix against AWS, records it and starts it in the background.
 * Only values offered by the preview are accepted.
 */
export async function applyFix(
  t: Target,
  kind: FixKind,
  value: string,
  mode: "now" | "window",
  user: string,
  onFinish?: (change: ChangeRow) => void | Promise<void>,
): Promise<{ id?: number; error?: string }> {
  const running = get<{ id: number }>(
    "SELECT id FROM changes WHERE account_id=? AND region=? AND type=? AND resource_id=? AND status='running'",
    t.account,
    t.region,
    t.type,
    t.id,
  );
  if (running) return { error: "Another change to this resource is still running." };

  const preview = await previewFix(t, kind);
  if (preview.blocked) return { error: preview.blocked };
  if (!preview.options.some((o) => o.value === value)) return { error: "That option is no longer available. Reload the page." };
  if (mode === "window" && !preview.window) mode = "now";

  run(
    "INSERT INTO changes (account_id, region, type, resource_id, kind, from_value, to_value, mode, status, message, requested_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    t.account,
    t.region,
    t.type,
    t.id,
    kind,
    preview.current.value || null,
    value,
    mode,
    "running",
    "Starting",
    user,
    new Date().toISOString(),
  );
  const id = get<{ id: number }>("SELECT last_insert_rowid() id")!.id;

  void execute(id, t, kind, value, mode, preview.window)
    .catch((e) => update(id, "failed", errorMessage(e)))
    .finally(async () => {
      await collectInventory(t.account).catch(() => {});
      const row = get<ChangeRow>("SELECT * FROM changes WHERE id=?", id);
      if (row && onFinish) await Promise.resolve(onFinish(row)).catch(() => {});
    });
  return { id };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function execute(id: number, t: Target, kind: FixKind, value: string, mode: "now" | "window", window: string | null) {
  if (t.type === "ec2") return resizeEc2(id, t, value);

  if (t.type === "rds") {
    const rds = new RDSClient(clientConfig(t.account, t.region, "operator"));
    const input =
      kind === "rds-storage"
        ? { AllocatedStorage: Number(value) }
        : kind === "rds-autoscale"
          ? { MaxAllocatedStorage: Number(value) }
          : { DBInstanceClass: value };
    await rds.send(new ModifyDBInstanceCommand({ DBInstanceIdentifier: t.id, ApplyImmediately: mode === "now", ...input }));
    if (mode === "window") return update(id, "scheduled", `AWS will apply it in the maintenance window (${window} UTC).`);
    if (kind === "rds-autoscale") return update(id, "done", `Storage autoscaling is on, up to ${value} GB.`);

    update(id, "running", "AWS is modifying the database");
    // Poll until AWS reports the new value and the database is available again (up to an hour).
    for (let i = 0; i < 120; i++) {
      await sleep(30_000);
      const db = (await rds.send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: t.id }))).DBInstances?.[0];
      const applied = kind === "rds-storage" ? String(db?.AllocatedStorage) === value : db?.DBInstanceClass === value;
      if (applied && db?.DBInstanceStatus === "available") return update(id, "done", `Now ${kind === "rds-storage" ? `${value} GB` : value}.`);
      update(id, "running", `AWS is modifying the database (status: ${db?.DBInstanceStatus})`);
    }
    return update(id, "done", "AWS accepted the change and is still applying it. Check the database in the AWS console.");
  }

  if (t.type === "ecs") {
    const { ecs, cluster, service } = await describeEcs(t);
    await ecs.send(new UpdateServiceCommand({ cluster, service, desiredCount: Number(value) }));
    return update(id, "done", `Desired count set to ${value}. New tasks start within a few minutes.`);
  }

  if (t.type === "lambda") {
    const lambda = new LambdaClient(clientConfig(t.account, t.region, "operator"));
    await lambda.send(new PutFunctionConcurrencyCommand({ FunctionName: t.id, ReservedConcurrentExecutions: Number(value) }));
    return update(id, "done", `Reserved concurrency set to ${value}.`);
  }

  if (t.type === "dynamodb") {
    const ddb = new DynamoDBClient(clientConfig(t.account, t.region, "operator"));
    await ddb.send(new UpdateTableCommand({ TableName: t.id, BillingMode: "PAY_PER_REQUEST" }));
    return update(id, "done", "The table is switching to on-demand. This takes a few minutes and the table stays available.");
  }

  throw new Error(`no handler for ${t.type} ${kind}`);
}

async function resizeEc2(id: number, t: Target, to: string) {
  const { ec2, inst } = await describeInstance(t);
  const from = inst.InstanceType!;
  const wasRunning = inst.State?.Name === "running";
  const waiter = { client: ec2, maxWaitTime: 900 };

  if (wasRunning) {
    update(id, "running", "Stopping the instance");
    await ec2.send(new StopInstancesCommand({ InstanceIds: [t.id] }));
    await waitUntilInstanceStopped(waiter, { InstanceIds: [t.id] });
  }

  try {
    update(id, "running", `Changing type ${from} → ${to}`);
    await ec2.send(new ModifyInstanceAttributeCommand({ InstanceId: t.id, InstanceType: { Value: to } }));
  } catch (e) {
    // Never leave a production instance stopped because the resize failed.
    if (wasRunning) {
      await ec2.send(new StartInstancesCommand({ InstanceIds: [t.id] }));
      await waitUntilInstanceRunning(waiter, { InstanceIds: [t.id] });
    }
    return update(id, "failed", `${errorMessage(e)}${wasRunning ? ` The instance was started again as ${from}.` : ""}`);
  }

  if (!wasRunning) return update(id, "done", `Type changed to ${to}. The instance is still stopped.`);
  update(id, "running", "Starting the instance");
  await ec2.send(new StartInstancesCommand({ InstanceIds: [t.id] }));
  await waitUntilInstanceRunning(waiter, { InstanceIds: [t.id] });
  update(id, "done", `Resized to ${to} and running again.`);
}

/** A restart during a change leaves it unfinished; flag it so nobody assumes it completed. */
export function markInterruptedChanges() {
  run(
    "UPDATE changes SET status='failed', message=?, finished_at=? WHERE status='running'",
    "BloomMonitor restarted while this change was running. Check the resource in the AWS console.",
    new Date().toISOString(),
  );
}
