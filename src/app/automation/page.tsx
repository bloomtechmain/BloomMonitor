import { connection } from "next/server";
import { Suspense } from "react";
import { A, Badge, Card, Empty, PageTitle, resourceHref, Skeleton, Table, timeAgo } from "@/components/ui";
import { accountName } from "@/lib/accounts";
import { CATALOG } from "@/lib/catalog";
import type { ResourceType } from "@/lib/config";
import { all } from "@/lib/db";
import { FIX_LABEL, type ChangeRow } from "@/lib/fixes";
import { autoFixPaused, listPolicies, MAX_AUTO_PER_DAY } from "@/lib/fixes/auto";
import { PauseAllButton, PolicyActions } from "./forms";

export default function AutomationPage() {
  return (
    <>
      <PageTitle title="Automation" sub="Resources BloomMonitor scales up by itself when they are overloaded, within the limits you set." />
      <Suspense fallback={<Skeleton />}>
        <Automation />
      </Suspense>
    </>
  );
}

async function Automation() {
  await connection();
  const paused = autoFixPaused();
  const policies = listPolicies();
  const auto = all<ChangeRow>("SELECT * FROM changes WHERE requested_by LIKE 'auto%' ORDER BY id DESC LIMIT 50");

  return (
    <div className="space-y-4">
      <Card
        title={paused ? "Automatic fixes are paused" : "Automatic fixes are on"}
        actions={<PauseAllButton paused={paused} />}
      >
        <ul className="list-disc space-y-1 pl-5 text-[13px]">
          <li>
            A fix runs only when the resource&apos;s alert rule has fired (for example CPU above 80% for 3 checks in a row), so one short
            spike does not trigger it.
          </li>
          <li>It goes up one step at a time, never above your limit, waits for the cooldown before another step, and stops after {MAX_AUTO_PER_DAY} steps in 24 hours.</li>
          <li>Nothing is ever scaled down automatically. Every change is listed on the Changes page and sent to your notification channels.</li>
          <li>Resources with an automatic fix are checked every 5 minutes. To add one, open the resource and use &quot;Automatic fix&quot;.</li>
        </ul>
      </Card>

      <Card title={`Automatic fixes (${policies.length})`}>
        {policies.length ? (
          <Table head={["Status", "Resource", "Account", "Fix", "Limit", "Downtime", "Cooldown", "Last check", ""]}>
            {policies.map((p) => (
              <tr key={p.id} className="align-top">
                <td>
                  <Badge tone={!p.enabled || paused ? "muted" : "good"}>{!p.enabled ? "Paused" : paused ? "Paused (all)" : "On"}</Badge>
                </td>
                <td>
                  <A href={resourceHref(p.account_id, p.region, p.type, p.resource_id)}>{p.resource_id}</A>
                  <div className="text-xs text-muted">
                    {CATALOG[p.type as ResourceType]?.label ?? p.type}, {p.region}
                  </div>
                </td>
                <td>{accountName(p.account_id)}</td>
                <td>{FIX_LABEL[p.kind]}</td>
                <td className="num">{p.max_value ?? "-"}</td>
                <td>{p.allow_downtime ? "allowed" : "-"}</td>
                <td className="num">{p.cooldown_minutes} min</td>
                <td className="max-w-80 whitespace-normal text-xs">
                  {p.last_result ?? "Not checked yet"}
                  {p.last_checked && <div className="text-muted">{timeAgo(p.last_checked)}</div>}
                </td>
                <td>
                  <PolicyActions id={p.id} enabled={!!p.enabled} />
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>
            No automatic fixes yet. Open a resource from the <A href="/resources">Resources</A> page and turn one on.
          </Empty>
        )}
      </Card>

      <Card title="Recent automatic changes">
        {auto.length ? (
          <Table head={["Status", "When", "Resource", "Change", "Result"]}>
            {auto.map((c) => (
              <tr key={c.id} className="align-top">
                <td>
                  <Badge tone={c.status === "done" ? "good" : c.status === "failed" ? "bad" : "warn"}>{c.status}</Badge>
                </td>
                <td className="text-muted">{timeAgo(c.created_at)}</td>
                <td>{c.resource_id}</td>
                <td className="num">
                  {c.from_value ?? "-"} → {c.to_value}
                </td>
                <td className="max-w-96 whitespace-normal">{c.message}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No automatic changes yet.</Empty>
        )}
      </Card>
    </div>
  );
}
