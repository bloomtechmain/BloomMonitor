import type { AlertRule } from "./config";

/** Used when config.yaml has no alert_rules (or there is no config.yaml at all). */
export const DEFAULT_ALERT_RULES: AlertRule[] = [
  { name: "EC2 high CPU", resource_type: "ec2", metric: "CPUUtilization", op: ">", threshold: 80, for_points: 3, severity: "warning", advice: "Increase instance size or add instances behind an Auto Scaling group." },
  { name: "EC2 status check failed", resource_type: "ec2", metric: "StatusCheckFailed", op: ">", threshold: 0, for_points: 2, severity: "critical", advice: "Instance or host is unhealthy. Reboot, or stop/start to move hosts." },
  { name: "RDS high CPU", resource_type: "rds", metric: "CPUUtilization", op: ">", threshold: 80, for_points: 3, severity: "warning", advice: "Move to a larger DB instance class or add read replicas." },
  { name: "RDS low storage", resource_type: "rds", metric: "FreeStorageSpaceGB", op: "<", threshold: 10, for_points: 1, severity: "critical", advice: "Increase allocated storage or enable storage autoscaling." },
  { name: "RDS low memory", resource_type: "rds", metric: "FreeableMemoryMB", op: "<", threshold: 256, for_points: 3, severity: "warning", advice: "Move to an instance class with more memory." },
  { name: "Lambda throttling", resource_type: "lambda", metric: "Throttles", op: ">", threshold: 0, for_points: 1, severity: "warning", advice: "Raise reserved concurrency or request an account concurrency increase." },
  { name: "Lambda errors", resource_type: "lambda", metric: "Errors", op: ">", threshold: 5, for_points: 1, severity: "warning", advice: "Check the function's CloudWatch logs." },
  { name: "ECS service high CPU", resource_type: "ecs", metric: "CPUUtilization", op: ">", threshold: 80, for_points: 3, severity: "warning", advice: "Increase the service's desired task count or task CPU." },
  { name: "ECS service high memory", resource_type: "ecs", metric: "MemoryUtilization", op: ">", threshold: 85, for_points: 3, severity: "warning", advice: "Increase task memory or desired task count." },
  { name: "ALB 5xx errors", resource_type: "alb", metric: "HTTPCode_Target_5XX_Count", op: ">", threshold: 20, for_points: 2, severity: "critical", advice: "Backends are failing. Check target health and scale the target group." },
  { name: "ALB slow responses", resource_type: "alb", metric: "TargetResponseTime", op: ">", threshold: 2, for_points: 3, severity: "warning", advice: "Backends are slow. Add capacity to the target group." },
  { name: "DynamoDB throttling", resource_type: "dynamodb", metric: "ReadThrottleEvents", op: ">", threshold: 0, for_points: 2, severity: "warning", advice: "Raise provisioned capacity or switch the table to on-demand." },
  { name: "ElastiCache high CPU", resource_type: "elasticache", metric: "CPUUtilization", op: ">", threshold: 75, for_points: 3, severity: "warning", advice: "Move to a larger node type or add shards." },
];
