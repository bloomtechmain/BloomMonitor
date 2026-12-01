import { CloudWatchClient, GetMetricDataCommand } from "@aws-sdk/client-cloudwatch";
import { DescribeRegionsCommand, EC2Client } from "@aws-sdk/client-ec2";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { fromTemporaryCredentials } from "@aws-sdk/credential-providers";
import { loadConfig } from "./config";

type AwsCredentialIdentityProvider = ReturnType<typeof fromTemporaryCredentials>;

const HUB_REGION = process.env.AWS_REGION ?? "us-east-1";

/** "read" is the read-only monitoring role; "operator" is the optional role used to apply fixes. */
export type RoleKind = "read" | "operator";

// One auto-refreshing credential provider per account and role. The hub's own credentials
// (env vars, ~/.aws profile, or EC2 instance role) assume the roles in each account.
const providers = new Map<string, { key: string; provider: AwsCredentialIdentityProvider }>();

function newProvider(accountId: string, role: RoleKind = "read") {
  const cfg = loadConfig();
  return fromTemporaryCredentials({
    params: {
      RoleArn: roleArn(accountId, role),
      RoleSessionName: "BloomMonitor",
      DurationSeconds: 3600,
      ExternalId: cfg.external_id,
    },
    clientConfig: { region: HUB_REGION },
  });
}

export function roleArn(accountId: string, role: RoleKind = "read") {
  const cfg = loadConfig();
  return `arn:aws:iam::${accountId}:role/${role === "read" ? cfg.role_name : cfg.operator_role_name}`;
}

export function credentialsFor(accountId: string, role: RoleKind = "read"): AwsCredentialIdentityProvider {
  // Rebuild the provider if the role name or External ID changed.
  const key = `${roleArn(accountId, role)}|${loadConfig().external_id}`;
  const cached = providers.get(`${accountId}|${role}`);
  if (cached?.key === key) return cached.provider;
  const provider = newProvider(accountId, role);
  providers.set(`${accountId}|${role}`, { key, provider });
  return provider;
}

export function clientConfig(accountId: string, region = "us-east-1", role: RoleKind = "read") {
  return { region, credentials: credentialsFor(accountId, role), maxAttempts: 8, retryMode: "adaptive" as const };
}

/** Client config for the hub's own credentials (used for the free AWS Price List API). */
export function hubClientConfig(region = HUB_REGION) {
  return { region, maxAttempts: 3 };
}

export async function regionsFor(accountId: string): Promise<string[]> {
  const cfg = loadConfig();
  if (cfg.regions.length) return cfg.regions;
  const ec2 = new EC2Client(clientConfig(accountId));
  const resp = await ec2.send(new DescribeRegionsCommand({ AllRegions: false }));
  return (resp.Regions ?? []).map((r) => r.RegionName!).sort();
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

/** Who BloomMonitor itself runs as. The hub account is the one member roles must trust. */
export async function hubIdentity(): Promise<{ accountId: string; arn: string } | { error: string }> {
  try {
    const id = await new STSClient({ region: HUB_REGION, maxAttempts: 2 }).send(new GetCallerIdentityCommand({}));
    return { accountId: id.Account!, arn: id.Arn! };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export interface TestStep {
  name: string;
  ok: boolean;
  detail: string;
}

/** Checks, step by step, that BloomMonitor can monitor an account. Uses only free API calls. */
export async function testAccount(accountId: string): Promise<TestStep[]> {
  const steps: TestStep[] = [];

  const hub = await hubIdentity();
  if ("error" in hub) {
    steps.push({ name: "BloomMonitor's own AWS credentials", ok: false, detail: hub.error });
    return steps;
  }
  steps.push({ name: "BloomMonitor's own AWS credentials", ok: true, detail: hub.arn });

  // A fresh provider so a fix made a moment ago in AWS is picked up.
  const credentials = newProvider(accountId);
  const config = { region: "us-east-1", credentials, maxAttempts: 1 };
  try {
    const id = await new STSClient(config).send(new GetCallerIdentityCommand({}));
    if (id.Account !== accountId) throw new Error(`role is in account ${id.Account}, expected ${accountId}`);
    steps.push({ name: `Assume ${roleArn(accountId)}`, ok: true, detail: "OK" });
  } catch (e) {
    steps.push({ name: `Assume ${roleArn(accountId)}`, ok: false, detail: errorMessage(e) });
    return steps;
  }

  try {
    const resp = await new EC2Client(config).send(new DescribeRegionsCommand({ AllRegions: false }));
    steps.push({ name: "Read inventory (ec2:DescribeRegions)", ok: true, detail: `${resp.Regions?.length ?? 0} regions enabled` });
  } catch (e) {
    steps.push({ name: "Read inventory (ec2:DescribeRegions)", ok: false, detail: errorMessage(e) });
  }

  try {
    const now = new Date();
    await new CloudWatchClient(config).send(
      new GetMetricDataCommand({
        StartTime: new Date(now.getTime() - 600_000),
        EndTime: now,
        MetricDataQueries: [
          {
            Id: "probe",
            MetricStat: { Metric: { Namespace: "AWS/EC2", MetricName: "CPUUtilization" }, Period: 300, Stat: "Average" },
          },
        ],
      }),
    );
    steps.push({ name: "Read load metrics (cloudwatch:GetMetricData)", ok: true, detail: "OK" });
  } catch (e) {
    steps.push({ name: "Read load metrics (cloudwatch:GetMetricData)", ok: false, detail: errorMessage(e) });
  }
  return steps;
}
