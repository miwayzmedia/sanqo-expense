// Language: TypeScript (React) — expense record: details, evidence, checks, approval trail, comments
import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2, Circle, CircleDot, FileText, Pencil, XCircle } from "lucide-react";
import { requireOrgSession, has } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadExpense } from "@/lib/queries/expense";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { KeyValue } from "@/components/ui/misc";
import { FlagList, ReimbursementBadge, StatusBadge } from "@/components/status";
import { CommentBox, DecisionPanel, DuplicateReview, ReopenPanel, WithdrawButton } from "@/components/expenses/expense-actions";
import { ExpenseSubscriptionLink } from "@/components/subscriptions/link-controls";
import { featureOn } from "@/lib/auth/session";

export const metadata = { title: "Expense" };

const PAID_WITH = { personal_funds: "Own money (to be reimbursed)", company_card: "Company card", company_account: "Company account / invoice" };
const DUP_REASON: Record<string, string> = {
  same_document_hash: "The same file was uploaded on another expense",
  same_merchant_receipt_number: "Same merchant and receipt number",
  same_merchant_date_amount: "Same merchant, date and amount",
};

export default async function ExpensePage({ params, searchParams }: PageProps<"/expenses/[id]">) {
  const session = await requireOrgSession();
  const { id } = await params;
  const sp = await searchParams;
  const data = await loadExpense(id);
  if (!data) notFound();
  const { row: e, record, steps, decisions, comments, documents, mileage, duplicates, names } = data;
  const tz = session.org.settings.timezone;
  const own = e.employee_id === session.userId;
  const name = (u: string | null) => (u ? names.get(u) ?? "A colleague" : "—");

  // Is this expense waiting for me (directly or via delegation)?
  let myStep: { name: string; via: boolean } | null = null;
  if (e.status === "submitted" && !own && has(session, "expenses.approve")) {
    const supabase = await createClient();
    const { data: q } = await supabase.from("my_approval_queue").select("step_name, via_delegation").eq("id", id).maybeSingle();
    if (q) myStep = { name: q.step_name as string, via: q.via_delegation as boolean };
  }
  const rounds = [...new Set(steps.map((s) => s.round))].sort((a, b) => b - a);
  const decisionsByStep = new Map<string, typeof decisions>();
  decisions.forEach((d) => decisionsByStep.set(d.step_id, [...(decisionsByStep.get(d.step_id) ?? []), d]));
  const canEdit = own && ["draft", "changes_requested"].includes(e.status) && session.org.access_state === "full";
  const canWithdraw = own && e.status === "submitted" && !decisions.some((d) => d.round === e.current_round);
  const canReopen = !own && has(session, "expenses.reopen") && e.status === "approved" && ["unpaid", "not_applicable"].includes(e.reimbursement_status);
  const foreign = e.currency !== e.base_currency;

  // Linked records: the pre-approval it draws on, and the subscription it paid for (each only if visible).
  const supabase = await createClient();
  const [{ data: req }, { data: sub }] = await Promise.all([
    record.spend_request_id
      ? supabase.from("spend_requests").select("id, reference, title").eq("id", record.spend_request_id).maybeSingle()
      : Promise.resolve({ data: null }),
    record.vendor_subscription_id
      ? supabase.from("vendor_subscriptions").select("id, name, supplier_name").eq("id", record.vendor_subscription_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const linkedRequest = req as { id: string; reference: string; title: string } | null;
  const linkedSub = sub as { id: string; name: string; supplier_name: string } | null;
  const canLinkSub = has(session, "subscriptions.manage") && featureOn(session, "subscriptions") && e.status === "approved"
    && session.org.access_state === "full";
  const { data: subOptions } = canLinkSub
    ? await supabase.from("vendor_subscriptions").select("id, name, supplier_name").in("status", ["active", "trial", "pending_cancellation", "paused"]).order("name")
    : { data: [] };

  return (
    <div className="space-y-6">
      <PageHeader title={e.reference} description={own ? "Your expense" : `Submitted by ${e.employee_name ?? "a colleague"}`}
        actions={<>
          {canEdit && <Button asChild><Link href={`/expenses/${id}/edit`}><Pencil /> {e.status === "draft" ? "Continue editing" : "Make changes"}</Link></Button>}
          {canWithdraw && <WithdrawButton expenseId={id} />}
        </>} />
      {sp.submitted === "1" && <Alert variant="success">Submitted. We&apos;ll notify you when it has been reviewed.</Alert>}

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center gap-2">
              <StatusBadge status={e.status} />
              <ReimbursementBadge status={e.reimbursement_status} approved={e.status === "approved"} />
              {e.expense_type === "mileage" && <Badge variant="secondary">Mileage</Badge>}
              {e.has_open_duplicate_flag && <Badge variant="warning">Possible duplicate</Badge>}
              <span className="tabular ml-auto text-2xl font-semibold text-brand-dark">{formatMoney(e.amount_minor, e.currency)}</span>
            </CardHeader>
            <CardContent className="space-y-5">
              <p className="whitespace-pre-wrap text-base">{e.description || <span className="text-muted-foreground">No description yet</span>}</p>
              <KeyValue items={[
                ["Date", formatDate(e.expense_date)],
                ["Category", e.category_name],
                ...(e.expense_type === "standard" ? [["Merchant", e.merchant_name], ["Receipt number", e.receipt_number]] as Array<[string, React.ReactNode]> : []),
                ["Paid with", PAID_WITH[e.paid_with]],
                ...(e.tax_minor ? [["Tax / VAT", formatMoney(e.tax_minor, e.currency)]] as Array<[string, React.ReactNode]> : []),
                ["Cost centre", e.cost_centre_code ? `${e.cost_centre_code} · ${e.cost_centre_name}` : null],
                ["Department", e.department_name],
                ...(e.project_code ? [["Project", `${e.project_code} · ${e.project_name}${e.is_billable ? " (rechargeable)" : ""}`]] as Array<[string, React.ReactNode]> : []),
              ]} />
              {(foreign || e.base_amount_minor !== null) && (
                <div className="rounded-lg bg-cream p-3 text-sm">
                  <p className="font-medium">In {e.base_currency}: <span className="tabular">{formatMoney(e.base_amount_minor, e.base_currency)}</span></p>
                  {foreign && <p className="mt-1 text-xs text-muted-foreground">Rate {e.fx_rate ? Number(e.fx_rate).toPrecision(8) : "—"} {e.base_currency} per {e.currency},
                    dated {formatDate(e.fx_rate_date)}, source: {e.fx_source ?? "not yet set"}. {e.status === "draft" ? "Fixed when submitted." : "Fixed at submission."}</p>}
                </div>
              )}
              {record.justification && <div><p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Justification</p><p className="mt-1 whitespace-pre-wrap text-sm">{record.justification}</p></div>}
            </CardContent>
          </Card>

          {mileage && (
            <Card>
              <CardHeader><CardTitle>Journey</CardTitle></CardHeader>
              <CardContent className="space-y-3 text-sm">
                <p className="text-base font-medium">{mileage.from_place} → {mileage.via ? `${mileage.via} → ` : ""}{mileage.to_place}{mileage.is_round_trip ? " → return" : ""}</p>
                <KeyValue items={[
                  ["Distance claimed", `${Number(mileage.distance).toLocaleString()} ${mileage.unit}s`],
                  ["Rate", mileage.calculation.rate_name],
                  ["Year-to-date before this claim", `${Number(mileage.calculation.year_to_date_before).toLocaleString()} ${mileage.unit}s`],
                  ["Calculation", mileage.calculation.tiers.filter((t) => Number(t.units) > 0).map((t) => `${Number(t.units)} × ${Number(t.rate_minor)}`).join(" + ") + ` = ${formatMoney(mileage.calculation.amount_minor, mileage.calculation.currency)}`],
                  ...(mileage.odometer_start ? [["Odometer", `${mileage.odometer_start} → ${mileage.odometer_end ?? "?"}`]] as Array<[string, React.ReactNode]> : []),
                ]} />
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader><CardTitle>Evidence</CardTitle></CardHeader>
            <CardContent>
              {documents.length === 0 ? <p className="text-sm text-muted-foreground">{e.expense_type === "mileage" ? "No evidence attached (optional for mileage)." : "No receipt attached yet."}</p> : (
                <ul className="space-y-2">
                  {documents.map((d) => (
                    <li key={d.id} className="flex items-center gap-3 rounded-lg border bg-cream px-3 py-2 text-sm">
                      <FileText className="h-4 w-4 text-brand" aria-hidden />
                      <a href={`/api/documents/${d.id}`} target="_blank" rel="noopener" className="min-w-0 flex-1 truncate font-medium hover:underline">{d.original_filename}</a>
                      <span className="text-xs text-muted-foreground">{Math.ceil(d.size_bytes / 1024)} KB</span>
                      <a href={`/api/documents/${d.id}?download=1`} className="text-xs font-medium text-brand hover:underline">Download</a>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {(e.flags.length > 0 || duplicates.length > 0) && (
            <Card>
              <CardHeader><CardTitle>Checks for approvers</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <FlagList flags={e.flags} />
                {duplicates.map((d) => (
                  <div key={d.id} className="rounded-lg border p-3 text-sm">
                    <p><strong>{DUP_REASON[d.reason] ?? d.reason}</strong>{data.matchedRefs.get(d.matched_expense_id) &&
                      <> — <Link className="text-brand underline" href={`/expenses/${d.matched_expense_id}`}>{data.matchedRefs.get(d.matched_expense_id)}</Link></>}</p>
                    <p className="text-xs text-muted-foreground">Review: {d.status.replace(/_/g, " ")}{d.review_note ? ` — ${d.review_note}` : ""}</p>
                    {d.status === "open" && has(session, "duplicates.review") && !own && <DuplicateReview flagId={d.id} expenseId={id} />}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>

        <aside className="space-y-6">
          {myStep && session.org.access_state === "full" && (
            <Card className="border-brand">
              <CardHeader><CardTitle>Your decision</CardTitle></CardHeader>
              <CardContent><DecisionPanel expenseId={id} stepName={myStep.name} viaDelegation={myStep.via} /></CardContent>
            </Card>
          )}
          {canReopen && <Card><CardContent className="pt-5"><ReopenPanel expenseId={id} /></CardContent></Card>}

          {(record.spend_request_id || linkedSub || canLinkSub) && (
            <Card>
              <CardHeader><CardTitle>Linked records</CardTitle></CardHeader>
              <CardContent className="space-y-4 text-sm">
                {record.spend_request_id && (
                  <p>Pre-approved under{" "}
                    {linkedRequest ? <Link className="font-medium text-brand underline" href={`/spending-requests/${linkedRequest.id}`}>{linkedRequest.reference} “{linkedRequest.title}”</Link>
                      : "a spending request you cannot open"}.</p>
                )}
                {linkedSub && !canLinkSub && (
                  <p>Payment for <Link className="font-medium text-brand underline" href={`/subscriptions/${linkedSub.id}`}>{linkedSub.name}</Link> ({linkedSub.supplier_name}).</p>
                )}
                {canLinkSub && (
                  <ExpenseSubscriptionLink expenseId={id} current={record.vendor_subscription_id}
                    options={((subOptions ?? []) as Array<{ id: string; name: string; supplier_name: string }>).map((o) => ({ id: o.id, name: `${o.name} · ${o.supplier_name}` }))
                      .concat(linkedSub && !(subOptions ?? []).some((o: { id: string }) => o.id === linkedSub.id) ? [{ id: linkedSub.id, name: `${linkedSub.name} · ${linkedSub.supplier_name}` }] : [])} />
                )}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader><CardTitle>Approval trail</CardTitle></CardHeader>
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
                            {s.status === "open" && <p className="text-xs text-muted-foreground">Waiting for {s.eligible_user_ids.map(name).join(", ")}{s.escalated ? " (escalated: no line approver)" : ""}</p>}
                            {(decisionsByStep.get(s.id) ?? []).map((d) => (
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
              <p className="border-t pt-3 text-xs text-muted-foreground">Created {formatDateTime(e.created_at, tz)}{e.submitted_at ? ` · submitted ${formatDateTime(e.submitted_at, tz)}` : ""}{e.reimbursed_at ? ` · reimbursed ${formatDateTime(e.reimbursed_at, tz)}` : ""}</p>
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
              {(e.status !== "draft" || e.current_round > 0) && session.org.access_state === "full" && <CommentBox expenseId={id} />}
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
