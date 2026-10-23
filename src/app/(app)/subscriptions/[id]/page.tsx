// Language: TypeScript (React) — subscription detail: cost and schedule, renewal and notice,
// lifecycle controls, price history, recorded payments, upcoming dates, documents and history.
import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil } from "lucide-react";
import { featureOn, has, requireOrgSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadFormOptions } from "@/lib/queries/options";
import { formatMoney } from "@/lib/money";
import { addDays, formatDate, formatDateTime, relativeDays, todayIn } from "@/lib/dates";
import { EVENT_KIND, HISTORY_LABEL, scheduleLabel } from "@/lib/subscriptions";
import type { AttachmentRow, CalendarEvent, VendorSubscriptionRow } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Alert, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { KeyValue } from "@/components/ui/misc";
import { RiskBadge, StatusBadge, SubscriptionStatusBadge } from "@/components/status";
import { AttachmentsPanel } from "@/components/attachments";
import { PriceChangeDialog, StatusControls } from "@/components/subscriptions/lifecycle";
import { LinkPaymentByReference } from "@/components/subscriptions/link-controls";
import { canManageSubscriptions } from "../shell";

export const metadata = { title: "Subscription" };

interface PriceChange { id: string; previous_amount_minor: number; previous_currency: string; new_amount_minor: number; new_currency: string;
  change_minor: number | null; change_pct: string | null; effective_date: string; reason: string | null; changed_by: string | null; created_at: string }
interface Payment { expense_id: string; reference: string; expense_date: string; currency: string; amount_minor: number; base_amount_minor: number | null;
  status: "draft" | "submitted" | "changes_requested" | "approved" | "rejected" | "archived"; employee_name: string | null }

export default async function SubscriptionPage({ params, searchParams }: PageProps<"/subscriptions/[id]">) {
  const session = await requireOrgSession();
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const supabase = await createClient();
  const { data } = await supabase.from("vendor_subscription_register").select("*").eq("id", id).maybeSingle();
  if (!data) notFound();
  const r = data as VendorSubscriptionRow;
  const tz = session.org.settings.timezone;
  const today = todayIn(tz);
  const canManage = canManageSubscriptions(session);
  const [{ data: prices }, { data: events }, { data: files }, { data: payments }, { data: upcoming }, options] = await Promise.all([
    supabase.from("vendor_subscription_price_changes").select("*").eq("subscription_id", id).order("created_at", { ascending: false }),
    supabase.from("vendor_subscription_events").select("id, event, detail, actor_id, created_at").eq("subscription_id", id).order("created_at", { ascending: false }).limit(100),
    supabase.from("record_attachments").select("*").eq("vendor_subscription_id", id).order("created_at"),
    supabase.rpc("vendor_subscription_payments", { p_id: id }),
    supabase.rpc("vendor_subscription_calendar", { p_from: today, p_to: addDays(today, 365) }),
    canManage ? loadFormOptions() : Promise.resolve(null),
  ]);
  const priceRows = (prices ?? []) as PriceChange[];
  const eventRows = (events ?? []) as Array<{ id: string; event: string; detail: Record<string, unknown>; actor_id: string | null; created_at: string }>;
  const paymentRows = (payments ?? []) as Payment[];
  const next = ((upcoming ?? []) as CalendarEvent[]).filter((e) => e.subscription_id === id).slice(0, 8);
  const actorIds = [...new Set(eventRows.map((e) => e.actor_id).concat(priceRows.map((p) => p.changed_by)).filter((x): x is string => !!x))];
  const { data: people } = actorIds.length ? await supabase.from("profiles").select("id, full_name, email").in("id", actorIds) : { data: [] };
  const names = new Map(((people ?? []) as Array<{ id: string; full_name: string; email: string }>).map((p) => [p.id, p.full_name || p.email]));
  const ended = r.status === "cancelled" || r.status === "expired";

  return (
    <div className="space-y-6">
      <PageHeader title={r.name} description={`${r.supplier_name}${r.category_name ? ` · ${r.category_name}` : ""}`}
        actions={canManage ? <Button asChild variant="outline"><Link href={`/subscriptions/${id}/edit`}><Pencil /> Edit</Link></Button> : undefined} />
      {sp.saved === "1" && <Alert variant="success">Saved.</Alert>}
      {r.status === "cancelled" && (
        <Alert variant="info">Cancelled in Sanqo{r.cancellation_effective_date ? ` from ${formatDate(r.cancellation_effective_date)}` : ""}.{" "}
          {r.supplier_cancellation_confirmed ? `The supplier has confirmed${r.supplier_cancellation_reference ? ` (reference ${r.supplier_cancellation_reference})` : ""}.`
            : "Supplier confirmation has not been recorded — make sure the supplier has actually stopped billing."}</Alert>
      )}
      {r.status === "pending_cancellation" && (
        <Alert variant="warning">Notice given{r.cancellation_notice_date ? ` on ${formatDate(r.cancellation_notice_date)}` : ""}; ends {formatDate(r.cancellation_effective_date)}.
          {r.supplier_cancellation_confirmed ? " The supplier has confirmed." : " Supplier confirmation not yet recorded."}</Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center gap-2">
              <SubscriptionStatusBadge status={r.status} /><RiskBadge code={r.risk_code} />
              <span className="ml-auto text-right"><span className="tabular block text-2xl font-semibold text-brand-dark">{formatMoney(r.amount_minor, r.currency)}</span>
                <span className="text-xs text-muted-foreground">{scheduleLabel(r.billing_frequency, r.interval_unit, r.interval_count)}</span></span>
            </CardHeader>
            <CardContent className="space-y-5">
              {r.description && <p className="whitespace-pre-wrap">{r.description}</p>}
              <KeyValue items={[
                ["Monthly equivalent", `${formatMoney(r.monthly_minor, r.currency)}${r.currency !== r.base_currency ? ` (${r.monthly_base_minor !== null ? `≈ ${formatMoney(r.monthly_base_minor, r.base_currency)}` : `no ${r.base_currency} rate yet`})` : ""}`],
                ["Annual equivalent", `${formatMoney(r.annual_minor, r.currency)}${r.currency !== r.base_currency && r.annual_base_minor !== null ? ` (≈ ${formatMoney(r.annual_base_minor, r.base_currency)})` : ""}`],
                ["Next expected payment", ended || r.status === "paused" ? "—" : `${formatDate(r.next_payment_date)}${r.next_payment_date ? ` (in ${relativeDays(r.next_payment_date, today)} days)` : ""}`],
                ["Started", formatDate(r.start_date)],
                ["Renewal date", r.renewal_date ? `${formatDate(r.renewal_date)}${r.auto_renew ? " · renews automatically" : " · does not auto-renew"}` : "—"],
                ["Notice", r.notice_period_days > 0 ? `${r.notice_period_days} days${r.notice_deadline ? ` · give notice by ${formatDate(r.notice_deadline)}` : ""}` : "No notice period"],
                ["Contract end", formatDate(r.contract_end_date)],
                ["Renewal term", r.renewal_term_months ? `${r.renewal_term_months} months` : r.auto_renew && r.renewal_date ? "12 months (default)" : "—"],
                ["Responsible person", r.owner_name ?? "No owner"],
                ["Budget", r.budget_name],
                ["Department", r.department_name],
                ["Cost centre", r.cost_centre_code ? `${r.cost_centre_code} · ${r.cost_centre_name}` : null],
                ["Payment method", r.payment_method_note],
                ["Reminders", (r.reminder_days ?? session.org.settings.subscription_reminder_days ?? []).map((d) => d === 0 ? "on the day" : `${d}d`).join(", ") + (r.reminder_days ? "" : " (company default)")],
                ...(r.status === "trial" ? [["Trial ends", formatDate(r.trial_ends_on)]] as Array<[string, React.ReactNode]> : []),
              ]} />
              {r.notes && <div><p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Internal notes</p><p className="mt-1 whitespace-pre-wrap text-sm">{r.notes}</p></div>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2"><CardTitle>Price history</CardTitle>
              {canManage && options && <PriceChangeDialog id={id} currency={r.currency} currencies={options.currencies} today={today} />}</CardHeader>
            <CardContent>
              {priceRows.length === 0 ? <p className="text-sm text-muted-foreground">No price changes recorded since it was added.</p> : (
                <ul className="divide-y text-sm">
                  {priceRows.map((p) => {
                    const up = (p.change_minor ?? 0) > 0;
                    return (
                      <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                        <span className="tabular">{formatMoney(p.previous_amount_minor, p.previous_currency)} → <strong>{formatMoney(p.new_amount_minor, p.new_currency)}</strong></span>
                        {p.change_minor !== null ? (
                          <span className={up ? "tabular text-destructive" : "tabular text-success"}>{up ? "+" : "−"}{formatMoney(Math.abs(p.change_minor), p.new_currency)} ({up ? "+" : ""}{Number(p.change_pct).toFixed(2)}%)</span>
                        ) : <span className="text-xs text-muted-foreground">Currency changed</span>}
                        <span className="ml-auto text-xs text-muted-foreground">from {formatDate(p.effective_date)}{p.reason ? ` · ${p.reason}` : ""}{p.changed_by ? ` · ${names.get(p.changed_by) ?? ""}` : ""}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Recorded payments (actual spend)</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              {paymentRows.length === 0 ? <p className="text-sm text-muted-foreground">No expenses have been recorded against this subscription yet. Expected payment dates are not recorded as paid automatically.</p> : (
                <ul className="divide-y text-sm">
                  {paymentRows.map((p) => (
                    <li key={p.expense_id} className="flex flex-wrap items-center gap-3 py-2">
                      <Link href={`/expenses/${p.expense_id}`} className="font-medium text-brand hover:underline">{p.reference}</Link>
                      <span>{formatDate(p.expense_date)}</span><span className="text-muted-foreground">{p.employee_name}</span>
                      <StatusBadge status={p.status} />
                      <span className="tabular ml-auto font-medium">{formatMoney(p.amount_minor, p.currency)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {canManage && <LinkPaymentByReference subscriptionId={id} />}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Contracts and documents</CardTitle></CardHeader>
            <CardContent>
              <AttachmentsPanel recordType="vendor_subscription" recordId={id} initial={(files ?? []) as AttachmentRow[]} canUpload={canManage} canRemove={canManage}
                maxUploadMb={session.org.settings.max_upload_mb} kind="contract" emptyText="No contract or document attached." />
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-6">
          {canManage && (
            <Card>
              <CardHeader><CardTitle>Status</CardTitle></CardHeader>
              <CardContent className="space-y-2"><StatusControls id={id} status={r.status} today={today} />
                <p className="text-xs text-muted-foreground">Changing the status here does not contact the supplier.</p></CardContent>
            </Card>
          )}
          {!canManage && has(session, "subscriptions.manage") && !featureOn(session, "subscriptions") && <Alert variant="info">The module is switched off, so this record is read-only.</Alert>}

          <Card>
            <CardHeader><CardTitle>Coming up</CardTitle></CardHeader>
            <CardContent>
              {next.length === 0 ? <p className="text-sm text-muted-foreground">Nothing in the next 12 months.</p> : (
                <ul className="space-y-2 text-sm">
                  {next.map((e, i) => (
                    <li key={`${e.kind}-${e.event_date}-${i}`} className="flex items-center gap-2">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${EVENT_KIND[e.kind].dot}`} aria-hidden />
                      <span className="flex-1">{EVENT_KIND[e.kind].label}</span>
                      <span className="tabular text-muted-foreground">{formatDate(e.event_date)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>History</CardTitle></CardHeader>
            <CardContent>
              <ol className="space-y-2 text-xs">
                {eventRows.map((e) => (
                  <li key={e.id}><span className="text-muted-foreground">{formatDateTime(e.created_at, tz)}</span> · {HISTORY_LABEL[e.event] ?? e.event.replace(/_/g, " ")}
                    {e.event === "status_changed" && typeof e.detail.status === "string" ? `: ${String(e.detail.status).replace(/_/g, " ")}` : ""}
                    {e.event === "reminder_sent" && typeof e.detail.kind === "string" ? `: ${String(e.detail.kind).replace(/_/g, " ")} ${e.detail.offset_days === 0 ? "today" : `in ${String(e.detail.offset_days)} days`}` : ""}
                    {e.actor_id ? ` by ${names.get(e.actor_id) ?? "a colleague"}` : e.event === "renewed" || e.event === "expired" || e.event === "reminder_sent" ? " (automatic)" : ""}</li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
