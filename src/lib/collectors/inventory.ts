import { DescribeInstancesCommand, EC2Client } from "@aws-sdk/client-ec2";
import { DescribeDBInstancesCommand, RDSClient } from "@aws-sdk/client-rds";
import { LambdaClient, ListFunctionsCommand } from "@aws-sdk/client-lambda";
import { DescribeServicesCommand, ECSClient, ListClustersCommand, ListServicesCommand } from "@aws-sdk/client-ecs";
import { DescribeClusterCommand, EKSClient, ListClustersCommand as ListEksClustersCommand } from "@aws-sdk/client-eks";
import {
  DescribeLoadBalancersCommand,
  ElasticLoadBalancingV2Client,
} from "@aws-sdk/client-elastic-load-balancing-v2";
import { DescribeTableCommand, DynamoDBClient, ListTablesCommand } from "@aws-sdk/client-dynamodb";
import { DescribeCacheClustersCommand, ElastiCacheClient } from "@aws-sdk/client-elasticache";
import { ListBucketsCommand, S3Client } from "@aws-sdk/client-s3";
import { clientConfig, errorMessage, regionsFor } from "../aws";
import type { ResourceType } from "../config";
import { recordRun, run, transaction } from "../db";

export interface Resource {
  type: ResourceType;
  id: string;
  name?: string;
  state?: string;
  size?: string;
  details?: Record<string, unknown>;
}

type Lister = (accountId: string, region: string) => Promise<Resource[]>;

const tagName = (tags?: { Key?: string; Value?: string }[]) => tags?.find((t) => t.Key === "Name")?.Value;

const listers: Partial<Record<ResourceType, Lister>> = {
  async ec2(accountId, region) {
    const ec2 = new EC2Client(clientConfig(accountId, region));
    const out: Resource[] = [];
    let NextToken: string | undefined;
    do {
      const resp = await ec2.send(new DescribeInstancesCommand({ NextToken, MaxResults: 1000 }));
      for (const r of resp.Reservations ?? []) {
        for (const i of r.Instances ?? []) {
          if (i.State?.Name === "terminated") continue;
          out.push({
            type: "ec2",
            id: i.InstanceId!,
            name: tagName(i.Tags),
            state: i.State?.Name,
            size: i.InstanceType,
            details: { az: i.Placement?.AvailabilityZone, privateIp: i.PrivateIpAddress, launched: i.LaunchTime },
          });
        }
      }
      NextToken = resp.NextToken;
    } while (NextToken);
    return out;
  },

  async rds(accountId, region) {
    const rds = new RDSClient(clientConfig(accountId, region));
    const out: Resource[] = [];
    let Marker: string | undefined;
    do {
      const resp = await rds.send(new DescribeDBInstancesCommand({ Marker }));
      for (const d of resp.DBInstances ?? []) {
        out.push({
          type: "rds",
          id: d.DBInstanceIdentifier!,
          name: d.DBInstanceIdentifier,
          state: d.DBInstanceStatus,
          size: d.DBInstanceClass,
          details: { engine: `${d.Engine} ${d.EngineVersion}`, storageGB: d.AllocatedStorage, multiAZ: d.MultiAZ },
        });
      }
      Marker = resp.Marker;
    } while (Marker);
    return out;
  },

  async lambda(accountId, region) {
    const lambda = new LambdaClient(clientConfig(accountId, region));
    const out: Resource[] = [];
    let Marker: string | undefined;
    do {
      const resp = await lambda.send(new ListFunctionsCommand({ Marker }));
      for (const f of resp.Functions ?? []) {
        out.push({
          type: "lambda",
          id: f.FunctionName!,
          name: f.FunctionName,
          state: f.State ?? "Active",
          size: `${f.MemorySize} MB`,
          details: { runtime: f.Runtime, timeout: f.Timeout, lastModified: f.LastModified },
        });
      }
      Marker = resp.NextMarker;
    } while (Marker);
    return out;
  },

  async ecs(accountId, region) {
    const ecs = new ECSClient(clientConfig(accountId, region));
    const out: Resource[] = [];
    const clusterArns: string[] = [];
    let nextToken: string | undefined;
    do {
      const resp = await ecs.send(new ListClustersCommand({ nextToken }));
      clusterArns.push(...(resp.clusterArns ?? []));
      nextToken = resp.nextToken;
    } while (nextToken);

    for (const cluster of clusterArns) {
      const serviceArns: string[] = [];
      let serviceToken: string | undefined;
      do {
        const resp = await ecs.send(new ListServicesCommand({ cluster, nextToken: serviceToken }));
        serviceArns.push(...(resp.serviceArns ?? []));
        serviceToken = resp.nextToken;
      } while (serviceToken);

      const clusterName = cluster.split("/").pop()!;
      for (let i = 0; i < serviceArns.length; i += 10) {
        const resp = await ecs.send(new DescribeServicesCommand({ cluster, services: serviceArns.slice(i, i + 10) }));
        for (const s of resp.services ?? []) {
          out.push({
            type: "ecs",
            id: `${clusterName}/${s.serviceName}`,
            name: s.serviceName,
            state: s.status,
            size: `${s.runningCount}/${s.desiredCount} tasks`,
            details: { cluster: clusterName, launchType: s.launchType, taskDefinition: s.taskDefinition?.split("/").pop() },
          });
        }
      }
    }
    return out;
  },

  async eks(accountId, region) {
    const eks = new EKSClient(clientConfig(accountId, region));
    const out: Resource[] = [];
    let nextToken: string | undefined;
    do {
      const resp = await eks.send(new ListEksClustersCommand({ nextToken }));
      for (const name of resp.clusters ?? []) {
        const c = (await eks.send(new DescribeClusterCommand({ name }))).cluster;
        out.push({ type: "eks", id: name, name, state: c?.status, size: `k8s ${c?.version}` });
      }
      nextToken = resp.nextToken;
    } while (nextToken);
    return out;
  },

  async alb(accountId, region) {
    // Lists both ALBs and NLBs; they are stored as separate types.
    const elb = new ElasticLoadBalancingV2Client(clientConfig(accountId, region));
    const out: Resource[] = [];
    let Marker: string | undefined;
    do {
      const resp = await elb.send(new DescribeLoadBalancersCommand({ Marker }));
      for (const lb of resp.LoadBalancers ?? []) {
        const type = lb.Type === "application" ? "alb" : lb.Type === "network" ? "nlb" : null;
        if (!type) continue;
        out.push({
          type,
          // CloudWatch dimension value: everything after "loadbalancer/"
          id: lb.LoadBalancerArn!.split(":loadbalancer/")[1],
          name: lb.LoadBalancerName,
          state: lb.State?.Code,
          size: lb.Scheme,
          details: { dns: lb.DNSName },
        });
      }
      Marker = resp.NextMarker;
    } while (Marker);
    return out;
  },

  async dynamodb(accountId, region) {
    const ddb = new DynamoDBClient(clientConfig(accountId, region));
    const out: Resource[] = [];
    let ExclusiveStartTableName: string | undefined;
    do {
      const resp = await ddb.send(new ListTablesCommand({ ExclusiveStartTableName }));
      for (const name of resp.TableNames ?? []) {
        const t = (await ddb.send(new DescribeTableCommand({ TableName: name }))).Table;
        const onDemand = t?.BillingModeSummary?.BillingMode === "PAY_PER_REQUEST";
        out.push({
          type: "dynamodb",
          id: name,
          name,
          state: t?.TableStatus,
          size: onDemand
            ? "on-demand"
            : `${t?.ProvisionedThroughput?.ReadCapacityUnits} RCU / ${t?.ProvisionedThroughput?.WriteCapacityUnits} WCU`,
          details: { items: t?.ItemCount, sizeMB: Math.round((t?.TableSizeBytes ?? 0) / 1024 ** 2) },
        });
      }
      ExclusiveStartTableName = resp.LastEvaluatedTableName;
    } while (ExclusiveStartTableName);
    return out;
  },

  async elasticache(accountId, region) {
    const ec = new ElastiCacheClient(clientConfig(accountId, region));
    const out: Resource[] = [];
    let Marker: string | undefined;
    do {
      const resp = await ec.send(new DescribeCacheClustersCommand({ Marker }));
      for (const c of resp.CacheClusters ?? []) {
        out.push({
          type: "elasticache",
          id: c.CacheClusterId!,
          name: c.CacheClusterId,
          state: c.CacheClusterStatus,
          size: c.CacheNodeType,
          details: { engine: `${c.Engine} ${c.EngineVersion}`, nodes: c.NumCacheNodes },
        });
      }
      Marker = resp.Marker;
    } while (Marker);
    return out;
  },
};

async function listBuckets(accountId: string): Promise<Resource[]> {
  const s3 = new S3Client(clientConfig(accountId));
  const resp = await s3.send(new ListBucketsCommand({}));
  return (resp.Buckets ?? []).map((b) => ({
    type: "s3" as const,
    id: b.Name!,
    name: b.Name,
    state: "available",
    details: { created: b.CreationDate, region: b.BucketRegion },
  }));
}

/** Replaces the stored inventory for one (account, region, lister) after a successful listing. */
function save(accountId: string, region: string, types: ResourceType[], resources: Resource[]) {
  const now = new Date().toISOString();
  transaction(() => {
    for (const t of types) run("DELETE FROM resources WHERE account_id=? AND region=? AND type=?", accountId, region, t);
    for (const r of resources) {
      run(
        "INSERT OR REPLACE INTO resources VALUES (?,?,?,?,?,?,?,?,?)",
        accountId,
        region,
        r.type,
        r.id,
        r.name ?? null,
        r.state ?? null,
        r.size ?? null,
        r.details ? JSON.stringify(r.details) : null,
        now,
      );
    }
  });
}

export async function collectInventory(accountId: string): Promise<void> {
  const errors: string[] = [];
  try {
    const regions = await regionsFor(accountId);
    await Promise.all(
      regions.map(async (region) => {
        for (const [key, lister] of Object.entries(listers) as [ResourceType, Lister][]) {
          try {
            const types: ResourceType[] = key === "alb" ? ["alb", "nlb"] : [key];
            save(accountId, region, types, await lister(accountId, region));
          } catch (e) {
            errors.push(`${region}/${key}: ${errorMessage(e)}`);
          }
        }
      }),
    );
    try {
      save(accountId, "global", ["s3"], await listBuckets(accountId));
    } catch (e) {
      errors.push(`s3: ${errorMessage(e)}`);
    }
  } catch (e) {
    errors.push(errorMessage(e));
  }
  recordRun("inventory", accountId, errors.length ? errors.slice(0, 5).join(" | ") : undefined);
}
