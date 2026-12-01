import { Suspense } from "react";
import { A, Card, Empty, money, PageTitle, SetupNotice, Skeleton, Table } from "@/components/ui";
import { getCostMatrix } from "@/lib/queries";

export default function CostsPage() {
  return (
    <>
      <PageTitle title="Costs" sub="Month-to-date spend per service and account, from Cost Explorer (updates every few hours)" />
      <Suspense fallback={<Skeleton />}>
        <Costs />
      </Suspense>
    </>
  );
}

async function Costs() {
  const data = await getCostMatrix();
  if (!data) return <SetupNotice />;
  const { accounts, matrix } = data;
  const totals = Object.fromEntries(accounts.map((a) => [a.id, matrix.reduce((s, m) => s + (m.byAccount[a.id] ?? 0), 0)]));

  return (
    <Card>
      {matrix.length ? (
        <Table
          head={["Service", ...accounts.map((a) => <A key={a.id} href={`/accounts/${a.id}`}>{a.name}</A>), "Total"]}
        >
          {matrix.map((m) => (
            <tr key={m.service}>
              <td className="sticky left-0 max-w-64 truncate bg-panel" title={m.service}>
                {m.service}
              </td>
              {accounts.map((a) => (
                <td key={a.id} className={`num text-right ${m.byAccount[a.id] ? "" : "text-muted"}`}>
                  {m.byAccount[a.id] ? money(m.byAccount[a.id]) : "-"}
                </td>
              ))}
              <td className="num text-right font-medium">{money(m.total)}</td>
            </tr>
          ))}
          <tr className="bg-sub font-medium">
            <td className="sticky left-0 bg-sub">Total</td>
            {accounts.map((a) => (
              <td key={a.id} className="num text-right">
                {money(totals[a.id])}
              </td>
            ))}
            <td className="num text-right">{money(Object.values(totals).reduce((s, v) => s + v, 0))}</td>
          </tr>
        </Table>
      ) : (
        <Empty>No cost data yet. The first Cost Explorer pull runs at startup.</Empty>
      )}
    </Card>
  );
}
