import { connection } from "next/server";
import { Suspense } from "react";
import { A, Badge, Card, Empty, money, PageTitle, Skeleton, Table, timeAgo } from "@/components/ui";
import { budgetFor, listAllAccounts, type AccountSource } from "@/lib/accounts";
import { hubIdentity } from "@/lib/aws";
import { loadConfig, SCHEDULE_CHOICES } from "@/lib/config";
import { all } from "@/lib/db";
import { getAppCost } from "@/lib/queries";
import { AccountActions, AddAccountForm, CopyValue, OrganizationForm, ScheduleForm } from "./forms";

const SOURCE: Record<AccountSource, string> = {
  organization: "Organization",
  config: "config.yaml",
  ui: "Added here",
};

export default function AccountsSettingsPage() {
  return (
    <>
      <PageTitle title="Accounts" sub="Add the AWS accounts BloomMonitor should watch" />
      <Suspense fallback={<Skeleton />}>
        <AccountsSettings />
      </Suspense>
    </>
  );
}

async function AccountsSettings() {
  await connection();
  const cfg = loadConfig();
  const accounts = listAllAccounts();
  const appCost = await getAppCost();
  const hub = await hubIdentity();
  const hubAccount = "error" in hub ? "<hub account ID>" : hub.accountId;

  const runs = all<{ account_id: string; ok: number; error: string | null; finished_at: string }>(
    "SELECT account_id, ok, error, finished_at FROM collector_runs",
  );
  const counts = new Map(
    all<{ account_id: string; n: number }>("SELECT account_id, COUNT(*) n FROM resources GROUP BY account_id").map((r) => [
      r.account_id,
      r.n,
    ]),
  );
  const status = (id: string) => {
    const mine = runs.filter((r) => r.account_id === id);
    const failed = mine.find((r) => !r.ok);
    const last = mine.map((r) => r.finished_at).sort().at(-1);
    return { failed, last };
  };

  const deployCommand = [
    "aws cloudformation deploy",
    "--template-file member-role.cloudformation.yaml",
    "--stack-name BloomMonitorReadOnly",
    "--capabilities CAPABILITY_NAMED_IAM",
    `--parameter-overrides HubAccountId=${hubAccount} ExternalId=${cfg.external_id}`,
  ].join(" ");
  const operatorCommand = [
    "aws cloudformation deploy",
    "--template-file member-operator-role.cloudformation.yaml",
    "--stack-name BloomMonitorOperator",
    "--capabilities CAPABILITY_NAMED_IAM",
    `--parameter-overrides HubAccountId=${hubAccount} ExternalId=${cfg.external_id}`,
  ].join(" ");

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <Card title="Add an account">
          <AddAccountForm />
        </Card>

        <Card title="Before adding: create the read-only role in that account">
          <ol className="list-decimal space-y-3 pl-5 text-[13px]">
            <li>
              Sign in to the account you want to add, open <b>CloudFormation</b>, choose <b>Create stack</b>, then{" "}
              <b>Upload a template file</b> and pick the{" "}
              <a href="/api/iam-template" className="text-accent hover:underline">
                BloomMonitor role template
              </a>
              .
            </li>
            <li>
              Fill in the two parameters:
              <div className="mt-1 space-y-1">
                <div>
                  HubAccountId: <CopyValue value={hubAccount} />
                </div>
                <div>
                  ExternalId: <CopyValue value={cfg.external_id ?? ""} />
                </div>
              </div>
            </li>
            <li>Tick the IAM acknowledgement and create the stack. It creates one read-only role.</li>
            <li>
              Enter the account ID on the left and press <b>Test connection</b>.
            </li>
          </ol>
          <details className="mt-3 text-[13px]">
            <summary className="cursor-pointer text-muted">Using the AWS CLI instead</summary>
            <div className="mt-2">
              <CopyValue value={deployCommand} />
            </div>
          </details>
          <p className="mt-3 border-t border-line pt-2 text-xs text-muted">
            {"error" in hub ? (
              <span className="text-bad">
                BloomMonitor has no working AWS credentials of its own: {hub.error}. Give the server an IAM role or access keys with the
                permission in <code>iam/hub-policy.json</code>.
              </span>
            ) : (
              <>
                BloomMonitor runs as <span className="num">{hub.arn}</span>. That identity needs <code>sts:AssumeRole</code> on the
                role (see <code>iam/hub-policy.json</code>).
              </>
            )}
          </p>
        </Card>
      </div>

      <Card title={`All accounts (${accounts.length})`}>
        {accounts.length ? (
          <Table head={["Account", "Source", "Budget / month", "Resources", "Status", ""]} numeric={[2, 3]}>
            {accounts.map((a) => {
              const s = status(a.id);
              const monitored = a.enabled && !a.excludedInConfig;
              return (
                <tr key={a.id} className={monitored ? "" : "text-muted"}>
                  <td>
                    {monitored ? <A href={`/accounts/${a.id}`}>{a.name}</A> : a.name}
                    <span className="num ml-2 text-xs text-muted">{a.id}</span>
                  </td>
                  <td className="text-muted">{SOURCE[a.source]}</td>
                  <td className="num text-right">{money(budgetFor(a.id), 0)}</td>
                  <td className="num text-right">{counts.get(a.id) ?? 0}</td>
                  <td className="max-w-80 text-xs">
                    {a.excludedInConfig ? (
                      <Badge tone="muted">Excluded in config.yaml</Badge>
                    ) : !a.enabled ? (
                      <Badge tone="muted">Paused</Badge>
                    ) : s.failed ? (
                      <span className="block truncate text-bad" title={s.failed.error ?? ""}>
                        Error: {s.failed.error}
                      </span>
                    ) : s.last ? (
                      <Badge tone="good">{`OK, synced ${timeAgo(s.last)}`}</Badge>
                    ) : (
                      <Badge tone="warn">Waiting for first sync</Badge>
                    )}
                  </td>
                  <td>
                    <AccountActions
                      id={a.id}
                      name={a.name}
                      budget={a.budget}
                      enabled={a.enabled}
                      removable={a.source === "ui"}
                    />
                  </td>
                </tr>
              );
            })}
          </Table>
        ) : (
          <Empty>No accounts yet. Add one above, or turn on Organization discovery below.</Empty>
        )}
      </Card>

      <Card title="BloomMonitor's own AWS cost">
        <div className="space-y-3 text-[13px]">
          <p>
            Reading inventory, prices and account lists is free. Two things are paid: reading CloudWatch metrics ($0.01 per 1,000
            metrics) and Cost Explorer ($0.01 per request). Fewer checks cost less; alerts for quiet resources then arrive a little
            later.
          </p>
          <div className="rounded-sm border border-line p-3">
          <Table head={["", "This month", "Cost so far", "Projected month"]} numeric={[1, 2, 3]}>
            {appCost.apis.map((a) => (
              <tr key={a.api}>
                <td>{a.api === "cloudwatch_metrics" ? "CloudWatch metrics read" : "Cost Explorer requests"}</td>
                <td className="num text-right">{a.units.toLocaleString()}</td>
                <td className="num text-right">{money(a.mtd)}</td>
                <td className="num text-right">{money(a.projected)}</td>
              </tr>
            ))}
            <tr className="font-medium">
              <td>Total</td>
              <td />
              <td className="num text-right">{money(appCost.mtd)}</td>
              <td className="num text-right">{money(appCost.projected)}</td>
            </tr>
          </Table>
          </div>
          <div className="border-t border-line pt-3">
            <p className="mb-2 font-medium">How often to check</p>
            <ScheduleForm values={{ ...cfg.schedule }} choices={SCHEDULE_CHOICES} />
            {cfg.billing.mode !== "organization" && accounts.length > 2 && (
              <p className="mt-2 text-xs text-muted">
                Tip: with AWS Organizations, turn on consolidated billing below. Costs for all accounts are then read with 2 requests instead
                of one per account.
              </p>
            )}
          </div>
        </div>
      </Card>

      <Card title="One-click fixes (optional)">
        <div className="space-y-2 text-[13px]">
          <p>
            The Resources page can resize EC2 instances and RDS databases, add RDS storage, add ECS tasks, raise Lambda concurrency and switch
            DynamoDB tables to on-demand, after you confirm each change. This uses a second role, so the monitoring role stays read-only.
          </p>
          <p>
            In each account where you want fixes, create a stack named <span className="num">BloomMonitorOperator</span> from the{" "}
            <a href="/api/iam-template?role=operator" className="text-accent hover:underline">
              operator role template
            </a>{" "}
            with the same HubAccountId and ExternalId as above. Accounts without it are still monitored; their fix pages explain what is
            missing.
          </p>
          <details>
            <summary className="cursor-pointer text-muted">Using the AWS CLI instead</summary>
            <div className="mt-2">
              <CopyValue value={operatorCommand} />
            </div>
          </details>
        </div>
      </Card>

      <Card title="AWS Organizations">
        <OrganizationForm
          autoDiscover={cfg.organization.auto_discover}
          managementAccountId={cfg.organization.management_account_id ?? ""}
          consolidatedBilling={cfg.billing.mode === "organization"}
        />
        <p className="mt-3 border-t border-line pt-2 text-xs text-muted">
          Discovery needs the role in the management account too. To give every account the role at once, deploy the template as a
          CloudFormation StackSet from the management account, targeting the Organization root with automatic deployment on.
        </p>
      </Card>
    </div>
  );
}
