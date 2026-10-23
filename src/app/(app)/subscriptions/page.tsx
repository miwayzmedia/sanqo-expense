// Language: TypeScript (React) — Subscription dashboard: recurring cost in the reporting (base)
// currency, upcoming renewals and notice deadlines, spend by supplier and category, recent price
// rises, cancellations and possible duplicates. Unconverted currencies are listed, never added in.
import Link from "next/link";
import { CalendarClock, Copy, TrendingUp } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import { formatDate, relativeDays } from "@/lib/dates";
import type { VendorSubscriptionRow } from "@/lib/types";
import { Alert, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState, Stat } from "@/components/ui/misc";
import { BarList } from "@/components/charts";
import { RiskBadge } from "@/components/status";
import { SubscriptionsShell, canManageSubscriptions } from "./shell";

export const metadata = { title: "Subscriptions & renewals" };

interface Summary {
  currency: string; today: string; active_count: number; trial_count: number; paused_count: number;
  annual_base_minor: number; monthly_base_minor: number; unconverted: Array<{ currency: string; annual_minor: number; count: number }>;
  renewals_30: number; renewals_90: number; deadlines_30: number; cancelled_12m: number; cancelled_annual_base_minor: number;
  increases_90: number; forecast_12m_base_minor: number; actual_12m_base_minor: number;
  by_category: Array<{ label: string; annual_base_minor: number }>; by_supplier: Array<{ label: string; annual_base_minor: number }>;
}

export default async function SubscriptionsDashboard() {
  const session = await requirePermission("subscriptions.view", "subscriptions.manage");
  const supabase = await createClient();
  const [{ data: summary, error }, { data: soon }, { data: increases }, { data: dupes }] = await Promise.all([
    supabase.rpc("vendor_subscription_summary"),
    supabase.from("vendor_subscription_register").select("*").in("status", ["active", "trial", "pending_cancellation", "paused"])
      .not("risk_code", "is", null).order("renewal_date", { ascending: true, nullsFirst: false }).limit(8),
    supabase.from("vendor_subscription_price_changes").select("id, subscription_id, previous_amount_minor, new_amount_minor, new_currency, change_minor, change_pct, effective_date, created_at")
      .gt("change_minor", 0).order("created_at", { ascending: false }).limit(5),
    supabase.rpc("vendor_subscription_duplicates"),
  ]);
  const s = summary as Summary | null;
  const riskRows = (soon ?? []) as VendorSubscriptionRow[];
  const incRows = (increases ?? []) as Array<{ id: string; subscription_id: string; previous_amount_minor: number; new_amount_minor: number;
    new_currency: string; change_minor: number; change_pct: string; effective_date: string }>;
  const { data: incNames } = incRows.length
    ? await supabase.from("vendor_subscriptions").select("id, name").in("id", incRows.map((r) => r.subscription_id)) : { data: [] };
  const nameOf = new Map(((incNames ?? []) as Array<{ id: string; name: string }>).map((x) => [x.id, x.name]));
  const dupCount = ((dupes ?? []) as unknown[]).length;

  if (error || !s) {
    return <SubscriptionsShell session={session} title="Subscriptions & renewals" description="Recurring supplier costs, renewals and notice deadlines.">
      <Alert variant="destructive">We could not load the subscription summary. Please refresh.</Alert></SubscriptionsShell>;
  }
  const cur = s.currency;
  return (
    <SubscriptionsShell session={session} title="Subscriptions & renewals"
      description={`Your company's recurring supplier costs. Totals are in ${cur}, your reporting currency.`}>
      {s.active_count === 0 ? (
        <EmptyState icon={CalendarClock} title="No subscriptions yet"
          action={canManageSubscriptions(session) ? <Button asChild><Link href="/subscriptions/new">Add your first subscription</Link></Button> : undefined}>
          Add software, contracts, memberships and insurance to see what renews when, and to get reminders before notice deadlines.
        </EmptyState>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Active subscriptions" value={s.active_count}
              hint={[s.trial_count && `${s.trial_count} on trial`, s.paused_count && `${s.paused_count} paused`].filter(Boolean).join(" · ") || undefined}
              href="/subscriptions/list" />
            <Stat label="Monthly equivalent" value={formatMoney(Number(s.monthly_base_minor), cur)} hint="All live subscriptions" tone="mint" />
            <Stat label="Annual equivalent" value={formatMoney(Number(s.annual_base_minor), cur)} hint={`Forecast next 12 months: ${formatMoney(Number(s.forecast_12m_base_minor), cur)}`} />
            <Stat label="Notice deadlines in 30 days" value={s.deadlines_30} hint={`${s.renewals_30} renewals in 30 days · ${s.renewals_90} in 90`}
              href="/subscriptions/upcoming" tone={s.deadlines_30 > 0 ? "warn" : "default"} />
          </div>
          {s.unconverted.length > 0 && (
            <Alert variant="warning">
              Not included in the totals because no exchange rate to {cur} is available yet:{" "}
              {s.unconverted.map((u) => `${u.count} in ${u.currency} (${formatMoney(Number(u.annual_minor), u.currency)} a year)`).join(", ")}.
              {" "}Finance can add a rate under Currency &amp; exchange rates.
            </Alert>
          )}
          <p className="text-xs text-muted-foreground">Actual payments recorded as expenses in the last 12 months: <strong>{formatMoney(Number(s.actual_12m_base_minor), cur)}</strong>.
            Expected payments are a schedule only: nothing is recorded as paid until an expense is claimed and linked.</p>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="flex-row items-center justify-between"><CardTitle>Needs attention</CardTitle>
                <Link href="/subscriptions/upcoming" className="text-sm font-medium text-brand hover:underline">All upcoming</Link></CardHeader>
              <CardContent>
                {riskRows.length === 0 ? <p className="text-sm text-muted-foreground">Nothing renews or needs notice in the next 30 days.</p> : (
                  <ul className="divide-y">
                    {riskRows.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
                        <Link href={`/subscriptions/${r.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{r.name}
                          <span className="block text-xs font-normal text-muted-foreground">{r.supplier_name}
                            {r.notice_deadline && r.risk_code?.startsWith("notice") ? ` · notice by ${formatDate(r.notice_deadline)}` : r.renewal_date ? ` · renews ${formatDate(r.renewal_date)}` : ""}
                            {r.renewal_date ? ` (${relativeDays(r.renewal_date, s.today)} days)` : ""}</span></Link>
                        <RiskBadge code={r.risk_code} />
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex-row items-center justify-between"><CardTitle className="flex items-center gap-2"><TrendingUp className="h-4 w-4" aria-hidden /> Recent price rises</CardTitle>
                <Link href="/subscriptions/insights" className="text-sm font-medium text-brand hover:underline">Insights</Link></CardHeader>
              <CardContent>
                {incRows.length === 0 ? <p className="text-sm text-muted-foreground">No price rises recorded.</p> : (
                  <ul className="divide-y">
                    {incRows.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                        <Link href={`/subscriptions/${r.subscription_id}`} className="min-w-0 truncate font-medium hover:underline">{nameOf.get(r.subscription_id) ?? "Subscription"}</Link>
                        <span className="tabular shrink-0 text-right">{formatMoney(r.previous_amount_minor, r.new_currency)} → {formatMoney(r.new_amount_minor, r.new_currency)}
                          <span className="block text-xs text-destructive">+{formatMoney(r.change_minor, r.new_currency)} ({Number(r.change_pct).toFixed(1)}%)</span></span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Annual cost by supplier</CardTitle></CardHeader>
              <CardContent><BarList currency={cur} items={s.by_supplier.map((x) => ({ label: x.label, value: Number(x.annual_base_minor) }))} /></CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Annual cost by category</CardTitle></CardHeader>
              <CardContent><BarList currency={cur} items={s.by_category.map((x) => ({ label: x.label, value: Number(x.annual_base_minor) }))} /></CardContent>
            </Card>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Stat label="Cancelled in the last 12 months" value={s.cancelled_12m}
              hint={`Was ${formatMoney(Number(s.cancelled_annual_base_minor), cur)} a year`} href="/subscriptions/list?status=cancelled" />
            <Stat label="Possible duplicate services" value={dupCount} hint={dupCount ? "Review on the Insights tab" : "None found"}
              href="/subscriptions/insights" tone={dupCount ? "warn" : "default"} />
          </div>
          {dupCount > 0 && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Copy className="h-3.5 w-3.5" aria-hidden />
            Possible duplicates are only flagged. Nothing is cancelled or changed automatically.</p>}
        </div>
      )}
    </SubscriptionsShell>
  );
}
