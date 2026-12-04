# BloomMonitor

Self-hosted monitoring for any number of AWS accounts, built with Next.js + React.

- **Accounts**: add them on the **Accounts** page (with a built-in connection test), or let it auto-discover every account in your AWS Organization

- **Inventory**: what is deployed in each account: EC2, RDS, Lambda, ECS services, EKS, ALB/NLB, DynamoDB, ElastiCache, S3
- **Billing**: daily cost per account and per service (Cost Explorer), month-to-date, last month, projected month total, budgets
- **Load + alerts**: CPU, memory, connections, storage, errors, throttles, latency from free CloudWatch basic metrics.
  When a threshold is breached you get a Slack / Teams / Telegram / email alert with a suggested scaling action.

It runs as one small Node.js process (a `t4g.small` EC2 instance or any Docker host is enough) with a local SQLite file. No CloudWatch alarms, dashboards or third-party SaaS are used.

## How it works

```
                 ┌───────────── Hub (where BloomMonitor runs) ─────────────┐
                 │  Next.js server                                          │
                 │   ├─ scheduler (src/instrumentation.ts)                  │
                 │   │    inventory  every 60 min (+ Organization discovery)│
                 │   │    metrics    5/15/60 min by load → alerts → notify  │
                 │   │    costs      every 12 h   → budget/spike rules      │
                 │   ├─ SQLite  data/bloommonitor.db                        │
                 │   └─ dashboard  /, /accounts/[id], /resource, /costs,    │
                 │                 /alerts                                  │
                 └──────────────┬───────────────────────────────────────────┘
                                │ sts:AssumeRole (ExternalId)
        ┌───────────┬───────────┼───────────┬───────────┬── … N accounts
   BloomMonitorReadOnly role in every account (read-only: Describe/List,
   cloudwatch:GetMetricData, ce:GetCostAndUsage)
```

## What it costs to run

| Item | Cost |
|---|---|
| CloudWatch basic metrics (EC2/RDS/Lambda/ECS/ALB/…) | free |
| `GetMetricData` | $0.01 per 1,000 metrics requested, not in the free tier. Only the 2–3 metrics per resource used by alerts and the Resources page are read in the background, and quiet resources are read less often (near a limit: 5 min, normal: 15 min, idle: 60 min). ~200 resources ≈ **$10–15/month**, against ~$86 for 5 metrics every 5 minutes. A resource page reads its full charts only when opened |
| Cost Explorer API | $0.01 per request, read every 12 hours and not again on restart. With an Organization, 2 requests cover all accounts ≈ **$1.20/month** at any account count. In `per_account` mode it is one request per account per run ≈ $0.60/account/month |
| Month projection | computed locally from the last 7 days, free (AWS's forecast API would cost $0.01 per account per call) |
| Describe/List API calls | free |
| Hub host | an existing server, or a `t4g.micro` ≈ $6/month |

The app's own spend is tracked and shown on the Accounts page, where the check intervals can be changed. Metric cost grows with the number of **resources**, not accounts. To cut it further, choose longer intervals or narrow `regions` in `config.yaml`.

## Setup

### 1. Create the read-only role in every account

Pick the **hub** account (where BloomMonitor will run). The Accounts page shows the hub account ID and External ID to use.

**Easiest (if your accounts are in AWS Organizations):** in the management account, open CloudFormation → StackSets →
create a StackSet from `iam/member-role.cloudformation.yaml` with **service-managed permissions**, set `HubAccountId` and `ExternalId`,
target the Organization root, and turn **automatic deployment on**. Accounts created later then get the role automatically, and
auto-discovery starts monitoring them. Also deploy it as a normal stack in the management account, because StackSets skip that account.

**Otherwise:** deploy `iam/member-role.cloudformation.yaml` as a stack in each account (CloudFormation → Create stack → Upload template).

### 2. Give the hub permission to assume those roles

- **On EC2 (recommended):** attach an instance role with `iam/hub-policy.json`. No keys needed.
- **Elsewhere:** create an IAM user in the hub account with `iam/hub-policy.json` and set `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`.

### 3. Add your accounts

Open the dashboard and go to **Accounts**:

- **Add an account**: enter the 12-digit ID, a name and an optional budget, press **Test connection**, then **Add account**.
  The page shows the exact `HubAccountId` and `ExternalId` values to use when creating the role, with copy buttons and a template download.
- **AWS Organizations**: tick auto-discovery and enter the management account ID to monitor every account automatically.
- Every account can be renamed, given a budget, tested, paused or removed from the table.

The External ID is generated on first start and shown on that page. Set `external_id` in `config.yaml` or `BLOOM_EXTERNAL_ID` to choose your own.

### 4. Optional: config.yaml

`config.yaml` is optional. Use it for alert thresholds, notification channels, regions and schedules.

```bash
cp config.example.yaml config.yaml
```

Settings you can put in `config.yaml`:

- `external_id`: your own External ID instead of the generated one
- `organization.auto_discover: true` + `management_account_id`: monitor every active account in the Organization. Use `organization.exclude` to skip some
- `accounts`: account names to show (overrides Organization names), or the full list if you don't use auto-discovery
- `max_parallel_accounts`: how many accounts are scanned at once (default 5)
- `regions`: the regions you use (fewer regions = faster and cheaper)
- `billing.mode`: `organization` if the accounts share an Organization (one Cost Explorer query from the payer account covers all), otherwise `per_account`
- `billing.monthly_budgets`: optional USD budget per account, plus `default` for all others
- `alert_rules`: thresholds; each rule fires when `for_points` consecutive 5-minute values breach it
- `notifications`: Slack/Teams webhook, Telegram bot, and/or SMTP email

Changes to `config.yaml` are picked up automatically, except `schedule`, which needs a restart.
Settings saved on the Accounts page take precedence over the file.

### 5. Run

**Docker (recommended):**

```bash
echo "BLOOM_PASSWORD=choose-a-strong-password" > .env
docker compose up -d --build
```

Open http://localhost:3000 on the same machine and log in as `admin` with that password.
The container listens on `127.0.0.1` only; reach it from other devices through a reverse proxy (see [DEPLOYMENT.md](DEPLOYMENT.md)).

**Without Docker:**

```bash
npm ci
npm run build
BLOOM_USER=admin BLOOM_PASSWORD=secret npm start      # port 3000, override with PORT
```

### Try it with demo data first

```bash
cp config.example.yaml config.yaml
DEMO_ACCOUNTS=25 npm run seed:demo      # fake a 25-account Organization
npm run build
BLOOM_DISABLE_SCHEDULER=1 npm start
```

## Environment variables

| Variable | Purpose |
|---|---|
| `BLOOM_USER`, `BLOOM_PASSWORD` | Dashboard login (the /login page; scripts may use basic auth). If not set, the dashboard is open, so always set them in production. Changing the password signs everyone out |
| `BLOOM_CONFIG` | Path to config.yaml (default `./config.yaml`) |
| `BLOOM_DB` | Path to the SQLite file (default `./data/bloommonitor.db`) |
| `BLOOM_SMTP_PASSWORD` | SMTP password, so it doesn't have to live in config.yaml |
| `BLOOM_DISABLE_SCHEDULER=1` | Serve the dashboard without collecting |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Hub credentials (not needed with an EC2 instance role) |

## HTTP API

- `GET /api/run`: scheduler status
- `POST /api/run?job=inventory|metrics|costs`: run a job now (send the same user and password as basic auth)

## Limits

- **EC2 memory and disk usage** are not in free CloudWatch metrics. They need the CloudWatch agent, which publishes paid custom metrics. CPU, network and status checks are covered.
- Cost Explorer data lags by up to about 24 hours. That's AWS behaviour.
- Basic monitoring has 5-minute resolution, so alerts react within roughly 5–15 minutes depending on `for_points`.

## Project layout

```
src/
  instrumentation.ts        starts the scheduler with the server
  proxy.ts                  login check (session cookie or basic auth)
  lib/
    config.ts               config.yaml loader + types
    aws.ts                  cross-account AssumeRole credentials
    catalog.ts              resource types → CloudWatch namespace, dimensions, metrics
    collectors/inventory.ts discover resources per account/region
    collectors/metrics.ts   GetMetricData in batches of 500
    collectors/costs.ts     Cost Explorer daily costs + forecast
    alerts.ts               rule evaluation, dedupe, cooldown, auto-resolve
    notify.ts               Slack / Teams / Telegram / email
    scheduler.ts            job intervals, no overlapping runs
    queries.ts              read models for the pages
  app/                      pages: overview, accounts/[id], resource, costs, alerts
iam/                        CloudFormation role for member accounts + hub policy
scripts/                    demo seeder, standalone launcher
```

### Adding another service

Add a lister in `collectors/inventory.ts` and an entry in `catalog.ts` with its CloudWatch namespace, dimensions and metrics. Then add the needed `Describe`/`List` permission to `iam/member-role.cloudformation.yaml`.
