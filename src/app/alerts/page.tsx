import { Suspense } from "react";
import { ResolveButton, RunButton } from "@/components/buttons";
import { A, Badge, Card, Empty, PageTitle, resourceHref, Skeleton, Table, timeAgo } from "@/components/ui";
import { accountName } from "@/lib/accounts";
import { getAlerts, type AlertRow } from "@/lib/queries";

export default function AlertsPage() {
  return (
    <>
      <PageTitle
        title="Alerts"
        sub="Load and cost alerts. Notifications go to the channels in config.yaml."
        actions={
          <div className="flex gap-2">
            <RunButton job="metrics" label="Check load now" />
            <RunButton job="costs" label="Check costs now" />
          </div>
        }
      />
      <Suspense fallback={<Skeleton />}>
        <Alerts />
      </Suspense>
    </>
  );
}

function Target({ a }: { a: AlertRow }) {
  if (!a.resource_id) return <span className="text-muted">account</span>;
  return <A href={resourceHref(a.account_id, a.region!, a.type!, a.resource_id)}>{a.resource_id}</A>;
}

async function Alerts() {
  const { open, recent } = await getAlerts();
  return (
    <div className="space-y-4">
      <Card title={`Open (${open.length})`}>
        {open.length ? (
          <Table head={["Severity", "Rule", "Account", "Resource", "Details", "Suggested action", "Opened", ""]}>
            {open.map((a) => (
              <tr key={a.id}>
                <td>
                  <Badge>{a.severity}</Badge>
                </td>
                <td className="font-medium">{a.rule}</td>
                <td>
                  <A href={`/accounts/${a.account_id}`}>{accountName(a.account_id)}</A>
                </td>
                <td>
                  <Target a={a} />
                </td>
                <td className="max-w-96 whitespace-normal">{a.message}</td>
                <td className="max-w-72 whitespace-normal text-muted">{a.advice ?? "-"}</td>
                <td className="text-xs text-muted">{timeAgo(a.opened_at)}</td>
                <td>
                  <ResolveButton id={a.id} />
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No open alerts.</Empty>
        )}
      </Card>

      <Card title="Recently resolved">
        {recent.length ? (
          <Table head={["Rule", "Account", "Resource", "Details", "Opened", "Resolved"]}>
            {recent.map((a) => (
              <tr key={a.id} className="text-muted">
                <td>{a.rule}</td>
                <td>{accountName(a.account_id)}</td>
                <td>
                  <Target a={a} />
                </td>
                <td className="max-w-96 whitespace-normal">{a.message}</td>
                <td className="text-xs">{timeAgo(a.opened_at)}</td>
                <td className="text-xs">{timeAgo(a.resolved_at)}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>Nothing resolved yet.</Empty>
        )}
      </Card>
    </div>
  );
}
