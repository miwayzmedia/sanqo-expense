// Language: TypeScript (React) — Plan & billing: current plan and what its status means
// (docs/PLAN.md §4), usage against plan limits, and a plan picker that hands off to Stripe
// Checkout / the Stripe Customer Portal via our route handlers. Stripe is the source of truth for
// paid state: this page never claims a payment succeeded until the webhook has updated the status.
import { CheckCircle2, CreditCard, Info, XCircle } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { stripeConfigured } from "@/lib/server-env";
import { formatMoney } from "@/lib/money";
import { PageHeader } from "@/components/page-header";
import { Alert, AlertTitle, Badge, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, KeyValue } from "@/components/ui/misc";
import { formatDate, todayIn } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { BillingButton } from "./billing-buttons";
import { currentUsagePeriod, explainSubscription, nowIso } from "./status";

export const metadata = { title: "Plan & billing" };

interface PlanRow {
  code: string; name: string; description: string | null; display_price_minor: number | null; display_currency: string | null;
  billing_interval: "month" | "year" | null; stripe_price_id: string | null; limits: Record<string, unknown> | null; sort_order: number;
  is_public: boolean;
}

const NOT_CONFIGURED = "Online billing is not configured yet — contact Sanqo";

/** A plan limit: a number, or null/absent = unlimited. */
const limitOf = (limits: Record<string, unknown> | null | undefined, key: string): number | null => {
  const v = limits?.[key];
  return typeof v === "number" ? v : null;
};
const fmt = (n: number) => new Intl.NumberFormat("en-GB").format(n);

/** Usage bar (accessible: native <meter>-like semantics via role="meter"). */
function UsageBar({ label, used, limit, id }: { label: string; used: number; limit: number | null; id: string }) {
  const pct = limit && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const over = limit !== null && used >= limit;
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span id={id} className="font-medium">{label}</span>
        <span className="tabular">{fmt(used)} {limit === null ? <span className="text-muted-foreground">(unlimited)</span> : <>of {fmt(limit)}</>}</span>
      </div>
      {limit !== null && (
        <div role="meter" aria-labelledby={id} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)}
          className="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div className={cn("h-full rounded-full", over ? "bg-destructive" : pct >= 80 ? "bg-amber-500" : "bg-brand")} style={{ width: `${pct}%` }} />
        </div>
      )}
      {over && <p className="text-xs text-destructive">Limit reached on your current plan.</p>}
    </div>
  );
}

export default async function BillingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("org.manage_billing");
  const sp = await searchParams;
  const checkout = sp.checkout === "success" ? "success" : sp.checkout === "cancelled" ? "cancelled" : null;
  const org = session.org;
  const orgId = org.organisation.id;
  const tz = org.settings.timezone;
  const sub = org.subscription;
  const canInvite = session.permissions.has("members.invite");
  const billingReady = stripeConfigured();

  const supabase = await createClient();
  const [subRow, settingsRow, plansRes, planFeaturesRes, featuresRes, usageRes, seatsRes, invitesRes] = await Promise.all([
    // Readable by billing admins of the current organisation (RLS).
    supabase.from("subscriptions").select("stripe_customer_id, stripe_subscription_id, past_due_since, manual_override")
      .eq("organisation_id", orgId).maybeSingle(),
    supabase.from("platform_settings").select("past_due_grace_days").maybeSingle(),
    // Active plans are readable by everyone; inactive ones only by platform admins.
    supabase.from("plans").select("code, name, description, display_price_minor, display_currency, billing_interval, stripe_price_id, limits, sort_order, is_public")
      .eq("is_active", true).order("sort_order"),
    supabase.from("plan_features").select("plan_code, feature_code"),
    supabase.from("features").select("code, name, is_core, sort_order").order("sort_order"),
    supabase.from("usage_counters").select("used").eq("organisation_id", orgId).eq("metric", "ai_extractions")
      .eq("period_start", currentUsagePeriod()).maybeSingle(),
    // Seats: active and invited memberships, as counted by the database's seat check.
    supabase.from("memberships").select("id", { count: "exact", head: true }).eq("organisation_id", orgId).in("status", ["active", "invited"]),
    // Pending invitations also hold a seat; readable only with members.invite.
    canInvite
      ? supabase.from("invitations").select("id", { count: "exact", head: true }).eq("organisation_id", orgId)
          .is("accepted_at", null).is("revoked_at", null).gt("expires_at", nowIso())
      : Promise.resolve({ count: null }),
  ]);

  const billing = subRow.data as { stripe_customer_id: string | null; stripe_subscription_id: string | null; past_due_since: string | null; manual_override: boolean } | null;
  const graceDays = (settingsRow.data as { past_due_grace_days: number } | null)?.past_due_grace_days ?? null;
  const plans = (plansRes.data ?? []) as PlanRow[];
  const currentPlan = plans.find((p) => p.code === sub?.plan_code) ?? null;
  // Self-serve plans: public, active and mapped to a Stripe price (the webhook maps price → plan).
  const offered = plans.filter((p) => p.is_public && p.stripe_price_id);
  const featureList = (featuresRes.data ?? []) as Array<{ code: string; name: string; is_core: boolean }>;
  const featureName = new Map(featureList.map((f) => [f.code, f.name]));
  const optionalOrder = featureList.filter((f) => !f.is_core).map((f) => f.code);
  const planFeatures = new Map<string, string[]>();
  for (const pf of (planFeaturesRes.data ?? []) as Array<{ plan_code: string; feature_code: string }>) {
    planFeatures.set(pf.plan_code, [...(planFeatures.get(pf.plan_code) ?? []), pf.feature_code]);
  }
  const aiUsed = Number((usageRes.data as { used: number } | null)?.used ?? 0);
  const seatsUsed = (seatsRes.count ?? 0) + (invitesRes.count ?? 0);
  const maxMembers = limitOf(currentPlan?.limits, "max_members");
  const aiLimit = limitOf(currentPlan?.limits, "ai_extractions_per_month");

  const explanation = explainSubscription({
    sub, accessState: org.access_state, manualOverride: Boolean(billing?.manual_override),
    pastDueSince: billing?.past_due_since ?? null, graceDays, tz,
  });
  const hasCustomer = Boolean(billing?.stripe_customer_id);
  // A plan counts as "current" while a Stripe subscription (or Sanqo override) is live on it.
  const liveStatuses = ["active", "past_due", "trialing", "incomplete"];
  const isCurrent = (code: string) => sub?.plan_code === code && liveStatuses.includes(sub.status)
    && (Boolean(billing?.stripe_subscription_id) || Boolean(billing?.manual_override));
  const monthName = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${currentUsagePeriod()}T00:00:00Z`));
  const toneToBadge = { default: "default", success: "success", warning: "warning", danger: "danger", secondary: "secondary" } as const;

  return (
    <div className="space-y-6">
      <PageHeader title="Plan & billing" description={`Subscription, usage and payment details for ${org.organisation.name}.`} />

      {checkout === "success" && (
        <Alert variant="success" className="flex gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div><AlertTitle>Checkout complete</AlertTitle>
            Thanks — your subscription will update within a minute once Stripe confirms the payment. Refresh this page to see the new status.</div>
        </Alert>
      )}
      {checkout === "cancelled" && (
        <Alert variant="default" className="flex gap-3">
          <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          <div><AlertTitle>Checkout cancelled</AlertTitle>No payment was taken and your plan has not changed. You can choose a plan again at any time.</div>
        </Alert>
      )}
      {!billingReady && (
        <Alert variant="warning" className="flex gap-3">
          <Info className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div>{NOT_CONFIGURED}. You can still see your plan and usage here.</div>
        </Alert>
      )}

      <Card>
        <CardHeader className="flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <CardTitle className="flex flex-wrap items-center gap-2">
              {sub ? sub.plan_name : "No plan"}
              <Badge variant={toneToBadge[explanation.tone]}>{explanation.label}</Badge>
            </CardTitle>
            <CardDescription>{explanation.summary}</CardDescription>
          </div>
          {hasCustomer && (
            <BillingButton kind="portal" label="Manage payment details & invoices" variant="outline" disabled={!billingReady}
              describedBy={!billingReady ? "billing-not-configured" : undefined} className="shrink-0" />
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {explanation.action && <Alert variant={explanation.tone === "danger" ? "destructive" : "warning"}>{explanation.action}</Alert>}
          {sub && (
            <KeyValue items={[
              ["Plan", sub.plan_name],
              ["Access", org.access_state === "full" ? "Full access" : "Read-only"],
              ...(sub.status === "trialing" && sub.trial_ends_at ? [["Trial ends", formatDate(todayIn(tz, new Date(sub.trial_ends_at)))] as [string, string]] : []),
              ...(sub.current_period_end ? [[sub.cancel_at_period_end ? "Ends on" : "Current period ends", formatDate(todayIn(tz, new Date(sub.current_period_end)))] as [string, string]] : []),
              ["Cancel at period end", sub.cancel_at_period_end ? "Yes" : "No"],
            ]} />
          )}
          {!hasCustomer && sub && (
            <p className="text-xs text-muted-foreground">Payment details and invoices appear here after your first checkout.</p>
          )}
          {!billingReady && <p id="billing-not-configured" className="text-xs text-muted-foreground">{NOT_CONFIGURED}.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Usage</CardTitle>
          <CardDescription>Measured against your current plan{currentPlan ? ` (${currentPlan.name})` : ""}.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2">
          <div className="space-y-1">
            <UsageBar id="seats-label" label="People" used={seatsUsed} limit={maxMembers} />
            <p className="text-xs text-muted-foreground">
              Active and invited members{canInvite ? ", plus pending invitations" : ""}. Suspended and deactivated people do not use a seat.
            </p>
          </div>
          <div className="space-y-1">
            <UsageBar id="ai-label" label={`AI receipt readings in ${monthName}`} used={aiUsed} limit={aiLimit} />
            <p className="text-xs text-muted-foreground">Resets on the 1st of each month (UTC). Manual entry always works.</p>
          </div>
          {!currentPlan && sub && (
            <p className="text-xs text-muted-foreground md:col-span-2">Plan limits for your current plan are not available; contact Sanqo if this looks wrong.</p>
          )}
        </CardContent>
      </Card>

      <section aria-labelledby="plans-h" className="space-y-3">
        <div>
          <h2 id="plans-h" className="text-lg font-semibold">Plans</h2>
          <p className="text-sm text-muted-foreground">Prices are confirmed at checkout by Stripe. Core features — expenses, receipts, approvals, audit and CSV export — are in every plan.</p>
        </div>
        {offered.length === 0 ? (
          <EmptyState icon={CreditCard} title="No plans available online yet">Contact Sanqo to set up or change your subscription.</EmptyState>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {offered.map((p) => {
              const included = (planFeatures.get(p.code) ?? []).slice().sort((a, b) => optionalOrder.indexOf(a) - optionalOrder.indexOf(b));
              const current = isCurrent(p.code);
              const pMembers = limitOf(p.limits, "max_members");
              const pAi = limitOf(p.limits, "ai_extractions_per_month");
              const hint = `plan-${p.code}-hint`;
              return (
                <li key={p.code}>
                  <Card className={cn("flex h-full flex-col", current && "border-brand ring-1 ring-brand")}>
                    <CardHeader>
                      <CardTitle className="flex flex-wrap items-center gap-2">{p.name}{current && <Badge variant="success">Current plan</Badge>}</CardTitle>
                      <p className="text-2xl font-semibold text-brand-dark">
                        {p.display_price_minor !== null && p.display_currency
                          ? <>{formatMoney(p.display_price_minor, p.display_currency)}{p.billing_interval && <span className="text-sm font-normal text-muted-foreground"> / {p.billing_interval}</span>}</>
                          : <span className="text-base font-medium text-muted-foreground">Price shown at checkout</span>}
                      </p>
                      {p.description && <CardDescription>{p.description}</CardDescription>}
                    </CardHeader>
                    <CardContent className="flex-1 space-y-3 text-sm">
                      <ul className="space-y-1">
                        <li>{pMembers === null ? "Unlimited people" : `Up to ${fmt(pMembers)} people`}</li>
                        <li>{pAi === null ? "Unlimited AI receipt readings" : `${fmt(pAi)} AI receipt readings a month`}</li>
                      </ul>
                      {included.length > 0 ? (
                        <ul className="flex flex-wrap gap-1.5" aria-label={`Modules included in ${p.name}`}>
                          {included.map((c) => <li key={c}><Badge variant="default">{featureName.get(c) ?? c}</Badge></li>)}
                        </ul>
                      ) : <p className="text-muted-foreground">Core features only.</p>}
                    </CardContent>
                    <CardFooter className="flex-col items-stretch gap-1">
                      {current ? (
                        <p className="text-sm text-muted-foreground">You are on this plan.</p>
                      ) : (
                        <>
                          <BillingButton kind="checkout" planCode={p.code} label={`Choose ${p.name}`} disabled={!billingReady}
                            describedBy={!billingReady ? hint : undefined} />
                          {!billingReady && <p id={hint} className="text-xs text-muted-foreground">{NOT_CONFIGURED}</p>}
                        </>
                      )}
                    </CardFooter>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
