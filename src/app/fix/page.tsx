import { Suspense } from "react";
import { A, Card, Empty, money, PageTitle, resourceHref, Skeleton } from "@/components/ui";
import { accountName, getAccounts } from "@/lib/accounts";
import { CATALOG } from "@/lib/catalog";
import type { ResourceType } from "@/lib/config";
import { FIX_LABEL, previewFix, type FixKind } from "@/lib/fixes";
import { FixForm } from "./form";

export default function FixPage({ searchParams }: PageProps<"/fix">) {
  return (
    <Suspense fallback={<Skeleton />}>
      <Fix searchParams={searchParams} />
    </Suspense>
  );
}

async function Fix({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const [account, region, type, id, kind, value] = ["account", "region", "type", "id", "kind", "value"].map((k) => String(sp[k] ?? ""));
  const target = { account, region, type, id };
  const label = CATALOG[type as ResourceType]?.label ?? type;

  if (!FIX_LABEL[kind as FixKind] || !getAccounts().some((a) => a.id === account)) {
    return (
      <Card>
        <Empty>Unknown resource or fix.</Empty>
      </Card>
    );
  }
  const preview = await previewFix(target, kind as FixKind);

  return (
    <div className="max-w-3xl space-y-4">
      <PageTitle
        crumbs={
          <>
            <A href="/resources">Resources</A> / <A href={`/accounts/${account}`}>{accountName(account)}</A> / {label}
          </>
        }
        title={preview.title}
        sub={
          <>
            <A href={resourceHref(account, region, type, id)}>{id}</A> in {region}
          </>
        }
      />

      {preview.blocked ? (
        <Card title="Can't apply this fix">
          <p className="text-[13px]">{preview.blocked}</p>
          {preview.setupNeeded && <OperatorSetup />}
        </Card>
      ) : (
        <>
          <Card title="Now">
            <p className="text-[13px]">
              <span className="num font-medium">{preview.current.label}</span>
              {preview.current.detail && <span className="ml-3 text-muted">{preview.current.detail}</span>}
              {preview.current.monthly != null && <span className="num ml-3">{money(preview.current.monthly)}/month</span>}
            </p>
          </Card>
          <Card title="Change">
            <FixForm target={target} kind={kind as FixKind} preview={preview} preset={value} />
          </Card>
          {preview.notes.length > 0 && (
            <Card title="Before you apply">
              <ul className="list-disc space-y-1 pl-5 text-[13px]">
                {preview.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function OperatorSetup() {
  return (
    <div className="mt-3 space-y-2 text-[13px]">
      <p>
        Fixes use a separate role, so the monitoring role stays read-only. To allow fixes in this account, deploy the operator template
        there with the same HubAccountId and ExternalId as the read-only role (shown on the <A href="/settings/accounts">Accounts</A> page):
      </p>
      <p>
        <a className="text-accent hover:underline" href="/api/iam-template?role=operator">
          Download the operator template
        </a>{" "}
        and create a CloudFormation stack named <span className="num">BloomMonitorOperator</span>.
      </p>
    </div>
  );
}
