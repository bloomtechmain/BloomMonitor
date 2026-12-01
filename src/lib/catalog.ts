import type { ResourceType } from "./config";

export interface MetricDef {
  /** Name stored in our DB and used in alert rules. */
  key: string;
  /** CloudWatch metric name. */
  name: string;
  stat: "Average" | "Maximum" | "Sum";
  unit: string;
  /** Converts the raw CloudWatch value (e.g. bytes -> GB). */
  scale?: number;
}

export interface TypeDef {
  label: string;
  namespace?: string;
  /** Builds CloudWatch dimensions from the stored resource id. */
  dimensions?: (resourceId: string) => { Name: string; Value: string }[];
  metrics: MetricDef[];
}

// Only metrics CloudWatch provides for free (basic monitoring). Memory/disk on EC2
// need the CloudWatch agent, which publishes custom metrics (paid), so they are not here.
export const CATALOG: Record<ResourceType, TypeDef> = {
  ec2: {
    label: "EC2 Instances",
    namespace: "AWS/EC2",
    dimensions: (id) => [{ Name: "InstanceId", Value: id }],
    metrics: [
      { key: "CPUUtilization", name: "CPUUtilization", stat: "Average", unit: "%" },
      { key: "NetworkInMB", name: "NetworkIn", stat: "Sum", unit: "MB", scale: 1 / 1024 ** 2 },
      { key: "NetworkOutMB", name: "NetworkOut", stat: "Sum", unit: "MB", scale: 1 / 1024 ** 2 },
      { key: "StatusCheckFailed", name: "StatusCheckFailed", stat: "Maximum", unit: "" },
      { key: "CPUCreditBalance", name: "CPUCreditBalance", stat: "Average", unit: "credits" },
    ],
  },
  rds: {
    label: "RDS Databases",
    namespace: "AWS/RDS",
    dimensions: (id) => [{ Name: "DBInstanceIdentifier", Value: id }],
    metrics: [
      { key: "CPUUtilization", name: "CPUUtilization", stat: "Average", unit: "%" },
      { key: "DatabaseConnections", name: "DatabaseConnections", stat: "Average", unit: "" },
      { key: "FreeStorageSpaceGB", name: "FreeStorageSpace", stat: "Average", unit: "GB", scale: 1 / 1024 ** 3 },
      { key: "FreeableMemoryMB", name: "FreeableMemory", stat: "Average", unit: "MB", scale: 1 / 1024 ** 2 },
      { key: "ReadIOPS", name: "ReadIOPS", stat: "Average", unit: "IOPS" },
      { key: "WriteIOPS", name: "WriteIOPS", stat: "Average", unit: "IOPS" },
    ],
  },
  lambda: {
    label: "Lambda Functions",
    namespace: "AWS/Lambda",
    dimensions: (id) => [{ Name: "FunctionName", Value: id }],
    metrics: [
      { key: "Invocations", name: "Invocations", stat: "Sum", unit: "" },
      { key: "Errors", name: "Errors", stat: "Sum", unit: "" },
      { key: "Throttles", name: "Throttles", stat: "Sum", unit: "" },
      { key: "Duration", name: "Duration", stat: "Average", unit: "ms" },
      { key: "ConcurrentExecutions", name: "ConcurrentExecutions", stat: "Maximum", unit: "" },
    ],
  },
  ecs: {
    label: "ECS Services",
    namespace: "AWS/ECS",
    dimensions: (id) => {
      const [cluster, service] = id.split("/");
      return [
        { Name: "ClusterName", Value: cluster },
        { Name: "ServiceName", Value: service },
      ];
    },
    metrics: [
      { key: "CPUUtilization", name: "CPUUtilization", stat: "Average", unit: "%" },
      { key: "MemoryUtilization", name: "MemoryUtilization", stat: "Average", unit: "%" },
    ],
  },
  alb: {
    label: "Application Load Balancers",
    namespace: "AWS/ApplicationELB",
    // resource id is the ARN suffix, e.g. app/my-alb/50dc6c495c0c9188
    dimensions: (id) => [{ Name: "LoadBalancer", Value: id }],
    metrics: [
      { key: "RequestCount", name: "RequestCount", stat: "Sum", unit: "" },
      { key: "TargetResponseTime", name: "TargetResponseTime", stat: "Average", unit: "s" },
      { key: "HTTPCode_Target_5XX_Count", name: "HTTPCode_Target_5XX_Count", stat: "Sum", unit: "" },
      { key: "HTTPCode_ELB_5XX_Count", name: "HTTPCode_ELB_5XX_Count", stat: "Sum", unit: "" },
      { key: "UnHealthyHostCount", name: "UnHealthyHostCount", stat: "Maximum", unit: "" },
    ],
  },
  nlb: {
    label: "Network Load Balancers",
    namespace: "AWS/NetworkELB",
    dimensions: (id) => [{ Name: "LoadBalancer", Value: id }],
    metrics: [
      { key: "ActiveFlowCount", name: "ActiveFlowCount", stat: "Average", unit: "" },
      { key: "ProcessedBytesMB", name: "ProcessedBytes", stat: "Sum", unit: "MB", scale: 1 / 1024 ** 2 },
      { key: "UnHealthyHostCount", name: "UnHealthyHostCount", stat: "Maximum", unit: "" },
    ],
  },
  dynamodb: {
    label: "DynamoDB Tables",
    namespace: "AWS/DynamoDB",
    dimensions: (id) => [{ Name: "TableName", Value: id }],
    metrics: [
      { key: "ConsumedReadCapacityUnits", name: "ConsumedReadCapacityUnits", stat: "Sum", unit: "RCU" },
      { key: "ConsumedWriteCapacityUnits", name: "ConsumedWriteCapacityUnits", stat: "Sum", unit: "WCU" },
      { key: "ReadThrottleEvents", name: "ReadThrottleEvents", stat: "Sum", unit: "" },
      { key: "WriteThrottleEvents", name: "WriteThrottleEvents", stat: "Sum", unit: "" },
    ],
  },
  elasticache: {
    label: "ElastiCache Clusters",
    namespace: "AWS/ElastiCache",
    dimensions: (id) => [{ Name: "CacheClusterId", Value: id }],
    metrics: [
      { key: "CPUUtilization", name: "CPUUtilization", stat: "Average", unit: "%" },
      { key: "DatabaseMemoryUsagePercentage", name: "DatabaseMemoryUsagePercentage", stat: "Average", unit: "%" },
      { key: "CurrConnections", name: "CurrConnections", stat: "Average", unit: "" },
      { key: "Evictions", name: "Evictions", stat: "Sum", unit: "" },
    ],
  },
  // Inventory only: no free per-resource load metrics.
  eks: { label: "EKS Clusters", metrics: [] },
  s3: { label: "S3 Buckets", metrics: [] },
};

export function metricDef(type: string, key: string): MetricDef | undefined {
  return CATALOG[type as ResourceType]?.metrics.find((m) => m.key === key);
}

export interface LoadMetric {
  key: string;
  label: string;
  /** True when a low value is the problem (free memory, free storage, CPU credits). */
  lowIsBad?: boolean;
}

/**
 * The metrics shown on the Resources page for each type, most important first. Together with the
 * alert-rule metrics, these are the only ones collected in the background (CloudWatch bills per
 * metric read); the resource page loads the full set from CloudWatch only when it is opened.
 */
export const LOAD_METRICS: Partial<Record<ResourceType, LoadMetric[]>> = {
  ec2: [
    { key: "CPUUtilization", label: "CPU" },
    { key: "CPUCreditBalance", label: "CPU credits", lowIsBad: true },
  ],
  rds: [
    { key: "CPUUtilization", label: "CPU" },
    { key: "FreeableMemoryMB", label: "Free memory", lowIsBad: true },
    { key: "FreeStorageSpaceGB", label: "Free storage", lowIsBad: true },
  ],
  lambda: [
    { key: "ConcurrentExecutions", label: "Concurrency" },
    { key: "Errors", label: "Errors" },
    { key: "Throttles", label: "Throttles" },
  ],
  ecs: [
    { key: "CPUUtilization", label: "CPU" },
    { key: "MemoryUtilization", label: "Memory" },
  ],
  alb: [
    { key: "TargetResponseTime", label: "Response time" },
    { key: "HTTPCode_Target_5XX_Count", label: "5xx" },
    { key: "UnHealthyHostCount", label: "Unhealthy hosts" },
  ],
  nlb: [{ key: "UnHealthyHostCount", label: "Unhealthy hosts" }],
  dynamodb: [
    { key: "ReadThrottleEvents", label: "Read throttles" },
    { key: "WriteThrottleEvents", label: "Write throttles" },
  ],
  elasticache: [
    { key: "CPUUtilization", label: "CPU" },
    { key: "DatabaseMemoryUsagePercentage", label: "Memory" },
  ],
};

/** Metrics collected in the background for one resource: those on the Resources page plus those with alert rules. */
export function backgroundMetrics(type: ResourceType, size: string | null, ruleMetrics: Set<string>): MetricDef[] {
  const shown = new Set((LOAD_METRICS[type] ?? []).map((m) => m.key));
  return (CATALOG[type]?.metrics ?? []).filter((m) => {
    // Only burstable (T family) instances have CPU credits.
    if (m.key === "CPUCreditBalance" && !size?.startsWith("t")) return false;
    return shown.has(m.key) || ruleMetrics.has(`${type}:${m.key}`);
  });
}
