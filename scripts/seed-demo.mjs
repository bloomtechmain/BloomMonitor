// Fills the database with fake data so the dashboard can be previewed without AWS access.
// Usage: npm run seed:demo   (then start with BLOOM_DISABLE_SCHEDULER=1 so real collectors don't overwrite it)
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import YAML from "yaml";

const cfgPath = path.resolve(process.env.BLOOM_CONFIG ?? "config.yaml");
const dbPath = path.resolve(process.env.BLOOM_DB ?? "data/bloommonitor.db");
const cfg = YAML.parse(fs.readFileSync(cfgPath, "utf8"));
// DEMO_ACCOUNTS=25 adds fake "discovered" Organization accounts on top of those in config.yaml.
const listed = cfg.accounts.map((a) => String(a.id).padStart(12, "0"));
const extra = Math.max(0, Number(process.env.DEMO_ACCOUNTS ?? 0) - listed.length);
const discovered = Array.from({ length: extra }, (_, i) => [String(900000000000 + i), `team-${String(i).padStart(2, "0")}`]);
const accounts = [...listed, ...discovered.map(([id]) => id)];

// Let the app create the schema on first start if needed; here we create the tables we touch.
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`
CREATE TABLE IF NOT EXISTS resources (account_id TEXT, region TEXT, type TEXT, resource_id TEXT, name TEXT, state TEXT, size TEXT, details TEXT, last_seen TEXT, PRIMARY KEY (account_id, region, type, resource_id));
CREATE TABLE IF NOT EXISTS metrics (account_id TEXT, region TEXT, type TEXT, resource_id TEXT, metric TEXT, ts TEXT, value REAL, PRIMARY KEY (account_id, region, type, resource_id, metric, ts));
CREATE TABLE IF NOT EXISTS costs (account_id TEXT, service TEXT, day TEXT, amount REAL, PRIMARY KEY (account_id, service, day));
CREATE TABLE IF NOT EXISTS accounts (account_id TEXT PRIMARY KEY, name TEXT, email TEXT, discovered_at TEXT);
DELETE FROM resources; DELETE FROM metrics; DELETE FROM costs; DELETE FROM accounts;
`);

let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const now = Date.now();
const region = cfg.regions?.[0] ?? "us-east-1";
const services = [
  ["Amazon Elastic Compute Cloud - Compute", 40],
  ["Amazon Relational Database Service", 25],
  ["Amazon Simple Storage Service", 6],
  ["AWS Lambda", 3],
  ["Amazon Elastic Load Balancing", 5],
  ["Amazon DynamoDB", 4],
  ["Amazon ElastiCache", 7],
  ["Amazon CloudWatch", 1.5],
  ["EC2 - Other", 8],
];

const insRes = db.prepare("INSERT INTO resources VALUES (?,?,?,?,?,?,?,?,?)");
const insMet = db.prepare("INSERT OR REPLACE INTO metrics VALUES (?,?,?,?,?,?,?)");
const insCost = db.prepare("INSERT OR REPLACE INTO costs VALUES (?,?,?,?)");
const insAcct = db.prepare("INSERT INTO accounts VALUES (?,?,?,?)");

db.exec("BEGIN");
accounts.forEach((acct, ai) => {
  const scale = [1, 0.35, 0.25, 0.6, 0.3, 0.15, 0.1][ai % 7];
  const seen = new Date().toISOString();
  const res = [];
  for (let i = 0; i < Math.ceil(6 * scale) + 1; i++)
    res.push(["ec2", `i-0${(ai * 100 + i).toString(16).padStart(16, "a")}`, `app-server-${i + 1}`, i === 3 ? "stopped" : "running", ["t3.medium", "m5.large", "c5.xlarge"][i % 3]]);
  res.push(["rds", `db-${ai}-main`, `db-${ai}-main`, "available", "db.r6g.large"]);
  for (let i = 0; i < 4; i++) res.push(["lambda", `fn-${ai}-${i}`, `fn-${ai}-${i}`, "Active", "512 MB"]);
  res.push(["ecs", `cluster-${ai}/api`, "api", "ACTIVE", "3/3 tasks"]);
  res.push(["alb", `app/alb-${ai}/50dc6c495c0c91${ai}8`, `alb-${ai}`, "active", "internet-facing"]);
  res.push(["dynamodb", `sessions-${ai}`, `sessions-${ai}`, "ACTIVE", "on-demand"]);
  res.push(["elasticache", `redis-${ai}-001`, `redis-${ai}-001`, "available", "cache.t4g.medium"]);
  for (const [type, id, name, state, size] of res) insRes.run(acct, region, type, id, name, state, size, "{}", seen);
  for (let i = 0; i < 3; i++) insRes.run(acct, "global", "s3", `bloom-${ai}-bucket-${i}`, `bloom-${ai}-bucket-${i}`, "available", null, "{}", seen);

  // 24h of 5-minute metrics; the first account's first server and DB run hot to trigger alerts.
  for (let k = 288; k >= 0; k--) {
    const ts = new Date(Math.floor((now - k * 300_000) / 300_000) * 300_000).toISOString();
    const wave = Math.sin((k / 288) * Math.PI * 2) * 15;
    for (const [type, id] of res) {
      const hot = ai === 0 && (id.endsWith("a0") || type === "rds") && k < 6;
      const m = (metric, v) => insMet.run(acct, region, type, id, metric, ts, Math.max(0, v));
      if (type === "ec2") { m("CPUUtilization", hot ? 92 + rand() * 5 : 30 + wave + rand() * 10); m("NetworkInMB", 50 + rand() * 30); m("NetworkOutMB", 20 + rand() * 20); m("StatusCheckFailed", 0); }
      if (type === "rds") { m("CPUUtilization", hot ? 88 + rand() * 6 : 25 + wave + rand() * 8); m("DatabaseConnections", 40 + rand() * 20); m("FreeStorageSpaceGB", 60 - k * 0.01); m("FreeableMemoryMB", 2048 + rand() * 300); }
      if (type === "lambda") { m("Invocations", 100 + rand() * 200); m("Errors", rand() * 2); m("Throttles", 0); m("Duration", 120 + rand() * 80); }
      if (type === "ecs") { m("CPUUtilization", 40 + wave + rand() * 10); m("MemoryUtilization", 55 + rand() * 10); }
      if (type === "alb") { m("RequestCount", 3000 + wave * 100 + rand() * 500); m("TargetResponseTime", 0.2 + rand() * 0.2); m("HTTPCode_Target_5XX_Count", rand() * 3); m("HTTPCode_ELB_5XX_Count", 0); }
      if (type === "dynamodb") { m("ConsumedReadCapacityUnits", 800 + rand() * 400); m("ConsumedWriteCapacityUnits", 200 + rand() * 100); m("ReadThrottleEvents", 0); }
      if (type === "elasticache") { m("CPUUtilization", 15 + rand() * 10); m("DatabaseMemoryUsagePercentage", 45 + rand() * 5); m("CurrConnections", 30 + rand() * 10); }
    }
  }

  // Daily costs from the start of last month; account 1 gets a spike yesterday.
  const d0 = new Date(); const start = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() - 1, 1);
  for (let t = start; t <= now; t += 86400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    const yesterday = new Date(now - 86400_000).toISOString().slice(0, 10);
    for (const [svc, base] of services) {
      const spike = ai === 1 && day === yesterday && svc.startsWith("Amazon Elastic Compute") ? 4 : 1;
      insCost.run(acct, svc, day, base * scale * (0.85 + rand() * 0.3) * spike);
    }
  }
});
for (const [id, name] of discovered) insAcct.run(id, name, null, new Date().toISOString());
for (const [i, id] of listed.entries()) insAcct.run(id, cfg.accounts[i].name ?? id, null, new Date().toISOString());
db.exec("COMMIT");
console.log(`Seeded demo data for ${accounts.length} accounts into ${dbPath}`);
