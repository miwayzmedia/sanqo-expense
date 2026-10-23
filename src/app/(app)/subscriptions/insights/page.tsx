// Language: TypeScript (React) — rule-based cost insights (no AI service needed): possible
// duplicate services, price changes and renewal risk. Nothing is changed automatically.
import Link from "next/link";
import { Copy, ShieldAlert, TrendingUp } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import type { VendorSubscriptionRow } from "@/lib/types";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RISK, RiskBadge } from "@/components/status";
import { DismissDuplicate } from "@/components/subscriptions/dismiss-duplicate";
import { SubscriptionsShell, canManageSubscriptions } from "../shell";

export const metadata = { title: "Subscription insights" };

interface DupRow { subscription_a: string; name_a: string; subscription_b: string; name_b: string; supplier_name: string; reasons: string[]; score: number }
interface ChangeRow { id: string; subscription_id: string; previous_amount_minor: number; previous_currency: string; new_amount_minor: number;
  new_currency: string; change_minor: number | null; change_pct: string | null; effective_date: string; reason: string | null }

export default async function InsightsPage() {
  const session = await requirePermission("subscriptions.view", "subscriptions.manage");
  const supabase = await createClient();
  const [{ data: dup, error: dupErr }, { data: changes }, { data: risky }] = await Promise.all([
    supabase.rpc("vendor_subscription_duplicates"),
    supabase.from("vendor_subscription_price_changes").select("*").order("created_at", { ascending: false }).limit(30),
    supabase.from("vendor_subscription_register").select("*").not("risk_code", "is", null).in("status", ["active", "trial", "pending_cancellation", "paused"]),
  ]);
  const dups = (dup ?? []) as DupRow[];
  const changeRows = (changes ?? []) as ChangeRow[];
  const riskRows = ((risky ?? []) as VendorSubscriptionRow[]).sort((a, b) =>
    ["high", "medium", "low"].indexOf(RISK[a.risk_code!].level) - ["high", "medium", "low"].indexOf(RISK[b.risk_code!].level));
  const { data: names } = changeRows.length
    ? await supabase.from("vendor_subscriptions").select("id, name").in("id", [...new Set(changeRows.map((c) => c.subscription_id))]) : { data: [] };
  const nameOf = new Map(((names ?? []) as Array<{ id: string; name: string }>).map((n) => [n.id, n.name]));
  const manage = canManageSubscriptions(session);

  return (
    <SubscriptionsShell session={session} title="Insights" description="Rule-based checks to find savings and avoid unwanted renewals.">
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Copy className="h-4 w-4" aria-hidden /> Possible duplicate services</CardTitle>
            <CardDescription>Same supplier with a similar name, category or cost, or very similar names and costs from different suppliers. Review and decide; nothing is cancelled for you.</CardDescription>
          </CardHeader>
          <CardContent>
            {dupErr ? <Alert variant="destructive">Could not check for duplicates.</Alert> : dups.length === 0 ? <p className="text-sm text-muted-foreground">No likely duplicates found.</p> : (
              <ul className="divide-y">
                {dups.map((d) => (
                  <li key={`${d.subscription_a}-${d.subscription_b}`} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium"><Link href={`/subscriptions/${d.subscription_a}`} className="hover:underline">{d.name_a}</Link> and{" "}
                        <Link href={`/subscriptions/${d.subscription_b}`} className="hover:underline">{d.name_b}</Link></p>
                      <p className="mt-1 flex flex-wrap gap-1">{d.reasons.map((x) => <Badge key={x} variant="secondary">{x}</Badge>)}</p>
                    </div>
                    {manage && <DismissDuplicate a={d.subscription_a} b={d.subscription_b} />}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><ShieldAlert className="h-4 w-4" aria-hidden /> Renewal risk</CardTitle>
            <CardDescription>Contracts close to a renewal or cancellation deadline, or without a responsible person.</CardDescription>
          </CardHeader>
          <CardContent>
            {riskRows.length === 0 ? <p className="text-sm text-muted-foreground">No renewal risks right now.</p> : (
              <ul className="divide-y">
                {riskRows.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                    <Link href={`/subscriptions/${r.id}`} className="min-w-0 flex-1 font-medium hover:underline">{r.name}
                      <span className="block text-xs font-normal text-muted-foreground">{r.supplier_name}
                        {r.risk_code === "notice_passed" && ` · notice deadline was ${formatDate(r.notice_deadline)}; renews ${formatDate(r.renewal_date)}`}
                        {r.risk_code === "notice_soon" && ` · give notice by ${formatDate(r.notice_deadline)} to avoid renewing on ${formatDate(r.renewal_date)}`}
                        {r.risk_code === "renewal_soon" && ` · renews ${formatDate(r.renewal_date)}`}
                        {r.risk_code === "ending_soon" && ` · contract ends ${formatDate(r.contract_end_date)}`}
                        {r.risk_code === "no_owner" && " · assign someone to receive reminders"}</span></Link>
                    <RiskBadge code={r.risk_code} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><TrendingUp className="h-4 w-4" aria-hidden /> Price changes</CardTitle>
            <CardDescription>Every recorded change with the previous price, the difference and the percentage.</CardDescription>
          </CardHeader>
          <CardContent>
            {changeRows.length === 0 ? <p className="text-sm text-muted-foreground">No price changes recorded yet.</p> : (
              <ul className="divide-y">
                {changeRows.map((c) => {
                  const up = (c.change_minor ?? 0) > 0;
                  return (
                    <li key={c.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                      <Link href={`/subscriptions/${c.subscription_id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{nameOf.get(c.subscription_id) ?? "Subscription"}</Link>
                      <span className="tabular">{formatMoney(c.previous_amount_minor, c.previous_currency)} → {formatMoney(c.new_amount_minor, c.new_currency)}</span>
                      {c.change_minor !== null
                        ? <Badge variant={up ? "danger" : "success"}>{up ? "+" : "−"}{formatMoney(Math.abs(c.change_minor), c.new_currency)} ({up ? "+" : ""}{Number(c.change_pct).toFixed(1)}%)</Badge>
                        : <Badge variant="secondary">Currency changed</Badge>}
                      <span className="w-full text-xs text-muted-foreground sm:w-auto">from {formatDate(c.effective_date)}{c.reason ? ` · ${c.reason}` : ""}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </SubscriptionsShell>
  );
}
