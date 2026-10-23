// Language: TypeScript (React) — the approver's queue (direct and delegated)
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { requirePermission, featureOn } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import type { QueueRow, SpendRequestQueueRow } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";
import { FlagList, RequestStatusBadge } from "@/components/status";

export const metadata = { title: "Approvals" };

export default async function ApprovalsPage() {
  const session = await requirePermission("expenses.approve");
  const supabase = await createClient();
  const requestsOn = featureOn(session, "spend_requests");
  const [{ data }, { data: reqData }] = await Promise.all([
    supabase.from("my_approval_queue").select("*").order("opened_at", { ascending: true }).limit(200),
    // With the module switched off, requests are read-only, so none are shown for a decision.
    requestsOn ? supabase.from("my_spend_request_queue").select("*").order("opened_at", { ascending: true }).limit(200)
      : Promise.resolve({ data: [] }),
  ]);
  const rows = (data ?? []) as QueueRow[];
  const requests = (reqData ?? []) as SpendRequestQueueRow[];
  const tz = session.org.settings.timezone;
  return (
    <>
      <PageHeader title="Approvals" description={requestsOn || requests.length ? "Spending requests and expenses waiting for your decision, oldest first." : "Expenses waiting for your decision, oldest first."}
        actions={featureOn(session, "advanced_approvals") ? <Button asChild variant="outline"><Link href="/profile#delegation">Delegate while away</Link></Button> : undefined} />
      {requests.length > 0 && (
        <section aria-labelledby="req-h" className="mb-8">
          <h2 id="req-h" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">Spending requests ({requests.length})</h2>
          <ul className="space-y-3">
            {requests.map((r) => (
              <li key={`${r.id}-${r.step_id}`}>
                <Link href={`/spending-requests/${r.id}`} className="block rounded-xl border bg-card p-4 shadow-sm transition hover:border-brand">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-brand-dark">{r.requester_name} · {r.title}</p>
                      <p className="text-sm text-muted-foreground">{r.reference} · needed {formatDate(r.expected_date)} · {r.category_name} · step: {r.step_name}
                        {r.via_delegation && <Badge variant="secondary" className="ml-2">Delegated</Badge>}
                        {r.escalated && <Badge variant="warning" className="ml-2">Escalated</Badge>}
                        {(r.priority === "high" || r.priority === "urgent") && <Badge variant="orange" className="ml-2">{r.priority === "urgent" ? "Urgent" : "High priority"}</Badge>}</p>
                    </div>
                    <div className="text-right">
                      <p className="tabular text-lg font-semibold">{formatMoney(r.amount_minor, r.currency)}</p>
                      {r.currency !== r.base_currency && <p className="tabular text-xs text-muted-foreground">{formatMoney(r.base_amount_minor, r.base_currency)}</p>}
                      <RequestStatusBadge status={r.status} />
                    </div>
                  </div>
                  {r.flags.length > 0 && <div className="mt-3 border-t pt-3"><FlagList flags={r.flags} compact /></div>}
                  <p className="mt-2 text-xs text-muted-foreground">Waiting since {formatDateTime(r.opened_at, tz)}</p>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(requests.length > 0 && rows.length > 0) && <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">Expenses ({rows.length})</h2>}
      {rows.length === 0 && requests.length === 0 ? (
        <EmptyState icon={CheckCircle2} title="You're all caught up">Nothing is waiting for your approval.</EmptyState>
      ) : rows.length === 0 ? null : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={`${r.id}-${r.step_id}`}>
              <Link href={`/expenses/${r.id}`} className="block rounded-xl border bg-card p-4 shadow-sm transition hover:border-brand">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-brand-dark">{r.employee_name} · {r.description || r.merchant_name}</p>
                    <p className="text-sm text-muted-foreground">{r.reference} · {formatDate(r.expense_date)} · {r.category_name} · step: {r.step_name}
                      {r.via_delegation && <Badge variant="secondary" className="ml-2">Delegated</Badge>}
                      {r.escalated && <Badge variant="warning" className="ml-2">Escalated</Badge>}</p>
                  </div>
                  <div className="text-right">
                    <p className="tabular text-lg font-semibold">{formatMoney(r.amount_minor, r.currency)}</p>
                    {r.currency !== r.base_currency && <p className="tabular text-xs text-muted-foreground">{formatMoney(r.base_amount_minor, r.base_currency)}</p>}
                  </div>
                </div>
                {r.flags.length > 0 && <div className="mt-3 border-t pt-3"><FlagList flags={r.flags} compact /></div>}
                <p className="mt-2 text-xs text-muted-foreground">Waiting since {formatDateTime(r.opened_at, tz)}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
