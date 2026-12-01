import { connection } from "next/server";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/buttons";
import { A, Badge, Card, Empty, PageTitle, resourceHref, Skeleton, Table, timeAgo } from "@/components/ui";
import { accountName } from "@/lib/accounts";
import { all } from "@/lib/db";
import { FIX_LABEL, type ChangeRow } from "@/lib/fixes";

export default function ChangesPage() {
  return (
    <>
      <PageTitle title="Changes" sub="Fixes applied from this dashboard, newest first." />
      <Suspense fallback={<Skeleton />}>
        <Changes />
      </Suspense>
    </>
  );
}

const TONE = { running: "warn", scheduled: "muted", done: "good", failed: "bad" } as const;

function undoHref(c: ChangeRow) {
  if (c.status !== "done" || !c.from_value || (c.kind !== "resize-up" && c.kind !== "resize-down")) return null;
  const q = new URLSearchParams({
    account: c.account_id,
    region: c.region,
    type: c.type,
    id: c.resource_id,
    kind: c.kind === "resize-up" ? "resize-down" : "resize-up",
    value: c.from_value,
  });
  return `/fix?${q}`;
}

async function Changes() {
  await connection();
  const rows = all<ChangeRow>("SELECT * FROM changes ORDER BY id DESC LIMIT 200");
  return (
    <Card title={`History (${rows.length})`}>
      {rows.some((r) => r.status === "running") && <AutoRefresh seconds={5} />}
      {rows.length ? (
        <Table head={["Status", "When", "Account", "Resource", "Change", "Progress", "By", ""]}>
          {rows.map((c) => {
            const undo = undoHref(c);
            return (
              <tr key={c.id} className="align-top">
                <td>
                  <Badge tone={TONE[c.status]}>{c.status}</Badge>
                </td>
                <td className="text-muted" title={c.created_at}>
                  {timeAgo(c.created_at)}
                </td>
                <td>{accountName(c.account_id)}</td>
                <td>
                  <A href={resourceHref(c.account_id, c.region, c.type, c.resource_id)}>{c.resource_id}</A>
                  <div className="text-xs text-muted">{c.region}</div>
                </td>
                <td>
                  {FIX_LABEL[c.kind] ?? c.kind}
                  <div className="num text-xs">
                    {c.from_value || "-"} → {c.to_value}
                    {c.mode === "window" && <span className="text-muted"> (maintenance window)</span>}
                  </div>
                </td>
                <td className="max-w-96 whitespace-normal">{c.message}</td>
                <td className="text-muted">{c.requested_by}</td>
                <td>{undo && <A href={undo}>Undo</A>}</td>
              </tr>
            );
          })}
        </Table>
      ) : (
        <Empty>No changes yet. Fixes are offered on the Resources page next to resources that need attention.</Empty>
      )}
    </Card>
  );
}
