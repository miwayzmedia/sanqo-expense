// Language: TypeScript (React) — spending request: details, budget commitment and usage,
// approval timeline, linked expenses, quotes, comments and the actions open to the viewer.
import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2, Circle, CircleDot, Pencil, XCircle } from "lucide-react";
import { featureOn, has, requireOrgSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadSpendRequest } from "@/lib/queries/spend-request";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { KeyValue } from "@/components/ui/misc";
import { FlagList, RequestStatusBadge, StatusBadge } from "@/components/status";
import { AttachmentsPanel } from "@/components/attachments";
import {
  ClaimButton, EndRequestPanel, RequestCommentBox, RequestDecisionPanel, WithdrawRequestButton,
} from "@/components/spend-requests/request-actions";
import { cn } from "@/lib/utils";

export const metadata = { title: "Spending request" };

const PRIORITY = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" } as const;
const EVENT_LABEL: Record<string, string> = {
  created: "Draft created", submitted: "Submitted for approval", approval_recorded: "Approval recorded", step_approved: "Step approved",
  approved: "Approved — money reserved", rejected: "Rejected", changes_requested: "Changes requested", withdrawn: "Withdrawn",
  expired: "Approval period ended", ended_early: "Approval ended early", usage_changed: "Usage updated", expense_started: "Expense started from this request",
};

export default async function SpendingRequestPage({ params, searchParams }: PageProps<"/spending-requests/[id]">) {
  const session = await requireOrgSession();
  const { id } = await params;
  const sp = await searchParams;
  const data = await loadSpendRequest(id);
  if (!data) notFound();
  const { row: r, steps, decisions, comments, events, files, expenses, names } = data;
  const tz = session.org.settings.timezone;
  const own = r.requester_id === session.userId;
  const writable = session.org.access_state === "full";
  const moduleOn = featureOn(session, "spend_requests");
  const name = (u: string | null) => (u ? names.get(u) ?? "A colleague" : "—");

  let myStep: { name: string; via: boolean } | null = null;
  if (["submitted", "pending_approval"].includes(r.status) && !own && has(session, "expenses.approve") && moduleOn) {
    const supabase = await createClient();
    const { data: q } = await supabase.from("my_spend_request_queue").select("step_name, via_delegation").eq("id", id).maybeSingle();
    if (q) myStep = { name: q.step_name as string, via: q.via_delegation as boolean };
  }
  const open = ["approved", "partially_used", "fully_used"].includes(r.status);
  const claimable = own && moduleOn && writable && ["approved", "partially_used"].includes(r.status)
    && (r.limit_minor ?? 0) - (r.consumed_minor ?? 0) > 0;
  const canEdit = own && ["draft", "changes_requested"].includes(r.status) && writable;
  const canWithdraw = own && writable && (["draft", "submitted", "pending_approval", "changes_requested"].includes(r.status)
    || (r.status === "approved" && (r.consumed_minor ?? 0) === 0));
  const canEnd = writable && open && (own || has(session, "spend_requests.manage"));
  const rounds = [...new Set(steps.map((s) => s.round))].sort((a, b) => b - a);
  const byStep = new Map<string, typeof decisions>();
  decisions.forEach((d) => byStep.set(d.step_id, [...(byStep.get(d.step_id) ?? []), d]));
  const usedPct = r.approved_amount_minor ? Math.min(100, Math.round(((r.consumed_minor ?? 0) / r.approved_amount_minor) * 100)) : 0;
  const foreign = r.currency !== r.base_currency;

  return (
    <div className="space-y-6">
      <PageHeader title={r.title || "Untitled draft"} description={`${r.reference} · ${own ? "Your request" : `Requested by ${r.requester_name ?? "a colleague"}`}`}
        actions={<>
          {canEdit && <Button asChild><Link href={`/spending-requests/${id}/edit`}><Pencil /> {r.status === "draft" ? "Continue editing" : "Make changes"}</Link></Button>}
          {claimable && <ClaimButton requestId={id} />}
          {canWithdraw && <WithdrawRequestButton requestId={id} approved={r.status === "approved"} />}
        </>} />
      {sp.submitted === "1" && <Alert variant="success">Submitted. We&apos;ll tell you when it has been reviewed.</Alert>}
      {r.status === "expired" && r.ended_reason && <Alert variant="info">{r.ended_reason}</Alert>}

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center gap-2">
              <RequestStatusBadge status={r.status} />
              {(r.priority === "high" || r.priority === "urgent") && <Badge variant="orange">{PRIORITY[r.priority]} priority</Badge>}
              <span className="tabular ml-auto text-2xl font-semibold text-brand-dark">{formatMoney(r.amount_minor, r.currency)}</span>
            </CardHeader>
            <CardContent className="space-y-5">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Business justification</p>
                <p className="mt-1 whitespace-pre-wrap">{r.justification || <span className="text-muted-foreground">Not written yet</span>}</p>
              </div>
              <KeyValue items={[
                ["Expected spending date", formatDate(r.expected_date)],
                ["Category", r.category_name],
                ["Supplier", r.merchant_name],
                ["Priority", PRIORITY[r.priority]],
                ["Department", r.department_name],
                ["Cost centre", r.cost_centre_code ? `${r.cost_centre_code} · ${r.cost_centre_name}` : null],
                ...(r.project_code ? [["Project", `${r.project_code} · ${r.project_name}`]] as Array<[string, React.ReactNode]> : []),
                ...(r.notes ? [["Notes", <span key="n" className="whitespace-pre-wrap">{r.notes}</span>]] as Array<[string, React.ReactNode]> : []),
              ]} />
              {(foreign && r.base_amount_minor !== null) && (
                <div className="rounded-lg bg-cream p-3 text-sm">
                  <p className="font-medium">In {r.base_currency}: <span className="tabular">{formatMoney(r.base_amount_minor, r.base_currency)}</span></p>
                  <p className="mt-1 text-xs text-muted-foreground">Rate {Number(r.fx_rate).toPrecision(8)} {r.base_currency} per {r.currency}, dated {formatDate(r.fx_rate_date)},
                    source: {r.fx_source}. Fixed at submission.</p>
                </div>
              )}
            </CardContent>
          </Card>

          {(open || r.status === "expired") && r.approved_amount_minor !== null && (
            <Card>
              <CardHeader><CardTitle>Approved amount and usage</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <div className="h-3 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPct}
                    aria-label="Share of the approved amount claimed">
                    <div className={cn("h-full rounded-full", usedPct >= 100 ? "bg-brand-dark" : "bg-brand")} style={{ width: `${usedPct}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{usedPct}% claimed</p>
                </div>
                <KeyValue items={[
                  ["Approved", <span key="a" className="tabular font-semibold">{formatMoney(r.approved_amount_minor, r.currency)}</span>],
                  ["Claimed so far", <span key="c" className="tabular">{formatMoney(r.consumed_minor ?? 0, r.currency)}</span>],
                  ["Remaining", <span key="r" className="tabular font-semibold">{formatMoney(Math.max(0, r.remaining_minor ?? 0), r.currency)}</span>],
                  ["Claim limit", r.limit_minor !== r.approved_amount_minor
                    ? <span key="l" className="tabular">{formatMoney(r.limit_minor, r.currency)} (includes the company tolerance)</span> : "The approved amount"],
                  ["Reserved in budgets", <span key="o" className="tabular">{r.commitment_status === "released" ? "Released" : formatMoney(r.outstanding_base_minor ?? 0, r.base_currency)}</span>],
                  ["Approval ends", formatDate(r.valid_until)],
                ]} />
                {claimable && <p className="text-sm text-muted-foreground">Bought it? Use <strong>Create expense from request</strong>: the details are filled in, you add the receipt and submit as usual.</p>}
                {canEnd && <EndRequestPanel requestId={id} byFinance={!own} />}
              </CardContent>
            </Card>
          )}

          {expenses.length > 0 && (
            <Card>
              <CardHeader><CardTitle>Expenses claimed against this request</CardTitle></CardHeader>
              <CardContent>
                <ul className="divide-y">
                  {expenses.map((e) => (
                    <li key={e.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                      <Link href={`/expenses/${e.id}`} className="font-medium text-brand hover:underline">{e.reference}</Link>
                      <span className="min-w-0 flex-1 truncate">{e.description || e.merchant_name}</span>
                      <StatusBadge status={e.status} />
                      <span className="tabular font-medium">{formatMoney(e.amount_minor, e.currency)}</span>
                    </li>
                  ))}
                </ul>
                {(r.linked_count ?? 0) > expenses.length && <p className="mt-2 text-xs text-muted-foreground">Some linked expenses are not visible to you.</p>}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader><CardTitle>Quotation and supporting documents</CardTitle></CardHeader>
            <CardContent>
              <AttachmentsPanel recordType="spend_request" recordId={id} initial={files} canUpload={canEdit && moduleOn}
                canRemove={canEdit && moduleOn && r.status === "draft" && r.current_round === 0}
                maxUploadMb={session.org.settings.max_upload_mb} kind="quote" emptyText="No documents attached." />
            </CardContent>
          </Card>

          {r.flags.length > 0 && (
            <Card>
              <CardHeader><CardTitle>Checks for approvers</CardTitle></CardHeader>
              <CardContent><FlagList flags={r.flags} /></CardContent>
            </Card>
          )}
        </div>

        <aside className="space-y-6">
          {myStep && writable && (
            <Card className="border-brand">
              <CardHeader><CardTitle>Your decision</CardTitle></CardHeader>
              <CardContent><RequestDecisionPanel requestId={id} stepName={myStep.name} viaDelegation={myStep.via} /></CardContent>
            </Card>
          )}

          <Card>
            <CardHeader><CardTitle>Approval timeline</CardTitle></CardHeader>
            <CardContent className="space-y-5">
              {rounds.length === 0 && <p className="text-sm text-muted-foreground">Not submitted yet.</p>}
              {rounds.map((round) => (
                <div key={round}>
                  {rounds.length > 1 && <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Submission {round}</p>}
                  <ol className="space-y-3">
                    {steps.filter((s) => s.round === round).map((s) => {
                      const Icon = s.status === "approved" ? CheckCircle2 : s.status === "rejected" ? XCircle : s.status === "open" ? CircleDot : Circle;
                      return (
                        <li key={s.id} className="flex gap-3 text-sm">
                          <Icon className={s.status === "approved" ? "mt-0.5 h-4 w-4 text-success" : s.status === "rejected" ? "mt-0.5 h-4 w-4 text-destructive" : "mt-0.5 h-4 w-4 text-muted-foreground"} aria-hidden />
                          <div className="min-w-0 flex-1">
                            <p className="font-medium">{s.name} <span className="font-normal text-muted-foreground">· {s.status.replace(/_/g, " ")}</span></p>
                            {s.status === "open" && <p className="text-xs text-muted-foreground">Waiting for {s.eligible_user_ids.map(name).join(", ")}
                              {s.required_approvals > 1 ? ` (${s.required_approvals} approvals needed)` : ""}{s.escalated ? " (escalated: no line approver)" : ""}</p>}
                            {(byStep.get(s.id) ?? []).map((d) => (
                              <p key={d.id} className="mt-1 text-xs"><strong>{name(d.decided_by)}</strong>{d.on_behalf_of ? ` for ${name(d.on_behalf_of)}` : ""} {d.decision.replace(/_/g, " ")} · {formatDateTime(d.decided_at, tz)}
                                {d.comment && <span className="block whitespace-pre-wrap text-muted-foreground">“{d.comment}”</span>}</p>
                            ))}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              ))}
              <details className="border-t pt-3 text-xs">
                <summary className="cursor-pointer font-medium text-muted-foreground">Full history ({events.length})</summary>
                <ol className="mt-2 space-y-1.5">
                  {events.map((e) => (
                    <li key={e.id}><span className="text-muted-foreground">{formatDateTime(e.created_at, tz)}</span> · {EVENT_LABEL[e.event] ?? e.event.replace(/_/g, " ")}
                      {e.actor_id ? ` by ${name(e.actor_id)}` : ""}</li>
                  ))}
                </ol>
              </details>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Comments</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              {comments.length === 0 && <p className="text-sm text-muted-foreground">No comments yet.</p>}
              <ul className="space-y-3">
                {comments.map((c) => (
                  <li key={c.id} className="rounded-lg bg-cream p-3 text-sm">
                    <p className="text-xs text-muted-foreground"><strong className="text-foreground">{name(c.author_id)}</strong> · {formatDateTime(c.created_at, tz)}</p>
                    <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
                  </li>
                ))}
              </ul>
              {(r.status !== "draft" || r.current_round > 0) && writable && moduleOn && <RequestCommentBox requestId={id} />}
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
