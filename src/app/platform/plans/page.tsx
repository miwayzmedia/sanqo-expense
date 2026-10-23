// Language: TypeScript (React) — subscription plans: price (informational), Stripe price ID,
// limits and included optional modules. Platform admins can read inactive plans (RLS).
import { Tags } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney, minorToDecimalString } from "@/lib/money";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { count, limitLabel, type PlanRow, type PlatformOverview } from "../_lib/labels";
import { PlanDialog, type PlanFormValues } from "./plan-form";

export const metadata = { title: "Plans" };

const EMPTY_PLAN: PlanFormValues = {
  code: "", name: "", description: "", is_public: true, is_active: true, display_price: "", display_currency: "GBP",
  billing_interval: "month", stripe_price_id: "", max_members: "", ai_extractions_per_month: "", features: [], sort_order: 100,
};

/** Limit value for a number input: blank when unlimited (null/absent). */
const limitInput = (v: unknown) => (typeof v === "number" ? String(v) : "");

export default async function PlansPage() {
  await requirePlatformAdmin();
  const supabase = await createClient();
  const [{ data: planData, error }, { data: pfData }, { data: featureData }, { data: currencyData }, { data: overview }] = await Promise.all([
    supabase.from("plans").select("code, name, description, is_public, is_active, display_price_minor, display_currency, billing_interval, stripe_price_id, limits, sort_order").order("sort_order"),
    supabase.from("plan_features").select("plan_code, feature_code"),
    supabase.from("features").select("code, name, is_core, sort_order").order("sort_order"),
    supabase.from("currencies").select("code, name").eq("is_active", true).order("code"),
    supabase.rpc("platform_overview"),
  ]);
  const plans = (planData ?? []) as PlanRow[];
  const features = (featureData ?? []) as Array<{ code: string; name: string; is_core: boolean }>;
  const optional = features.filter((f) => !f.is_core).map((f) => ({ code: f.code, name: f.name }));
  const featureName = new Map(features.map((f) => [f.code, f.name]));
  const byPlan = new Map<string, string[]>();
  for (const pf of (pfData ?? []) as Array<{ plan_code: string; feature_code: string }>) {
    byPlan.set(pf.plan_code, [...(byPlan.get(pf.plan_code) ?? []), pf.feature_code]);
  }
  const subscribers = (overview as PlatformOverview | null)?.by_plan ?? {};
  const currencies = (currencyData ?? []) as Array<{ code: string; name: string }>;

  return (
    <div className="space-y-6">
      <PageHeader title="Plans" description="What each plan includes and how it maps to Stripe."
        actions={<PlanDialog mode="create" values={EMPTY_PLAN} features={optional} currencies={currencies} />} />

      <Alert variant="info">
        <strong>Stripe price IDs must match Stripe.</strong> Checkout uses the plan&apos;s Stripe price, and the webhook maps the
        Stripe price back to a plan — a mismatch means a paying company cannot be matched to its plan. Prices shown here are
        informational only; Stripe decides what is charged. Changing limits or modules affects every company on the plan immediately.
      </Alert>

      {error ? (
        <Alert variant="destructive">We could not load plans. Please refresh the page.</Alert>
      ) : plans.length === 0 ? (
        <EmptyState icon={Tags} title="No plans yet">Create the first plan to start offering subscriptions.</EmptyState>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {plans.map((p) => {
            const included = byPlan.get(p.code) ?? [];
            const values: PlanFormValues = {
              code: p.code, name: p.name, description: p.description ?? "", is_public: p.is_public, is_active: p.is_active,
              display_price: p.display_price_minor !== null && p.display_currency ? minorToDecimalString(p.display_price_minor, p.display_currency) : "",
              display_currency: p.display_currency ?? "", billing_interval: p.billing_interval ?? "",
              stripe_price_id: p.stripe_price_id ?? "", max_members: limitInput(p.limits?.max_members),
              ai_extractions_per_month: limitInput(p.limits?.ai_extractions_per_month), features: included, sort_order: p.sort_order,
            };
            return (
              <Card key={p.code} className={p.is_active ? "" : "opacity-80"}>
                <CardHeader className="flex-row items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <CardTitle className="flex flex-wrap items-center gap-2">
                      {p.name}
                      {!p.is_active && <Badge variant="secondary">Inactive</Badge>}
                      {p.is_active && !p.is_public && <Badge variant="outline">Not public</Badge>}
                      {p.is_active && p.is_public && !p.stripe_price_id && <Badge variant="warning">No Stripe price</Badge>}
                    </CardTitle>
                    <CardDescription>{p.code} · {count(subscribers[p.code] ?? 0)} compan{(subscribers[p.code] ?? 0) === 1 ? "y" : "ies"}</CardDescription>
                  </div>
                  <PlanDialog mode="edit" values={values} features={optional} currencies={currencies} />
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {p.description && <p className="text-muted-foreground">{p.description}</p>}
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                    <div><dt className="text-xs uppercase tracking-wide text-muted-foreground">Display price</dt>
                      <dd>{p.display_price_minor !== null && p.display_currency ? `${formatMoney(p.display_price_minor, p.display_currency)}${p.billing_interval ? ` / ${p.billing_interval}` : ""}` : "Not set"}</dd></div>
                    <div><dt className="text-xs uppercase tracking-wide text-muted-foreground">Stripe price</dt>
                      <dd className="break-all font-mono text-xs">{p.stripe_price_id ?? "—"}</dd></div>
                    <div><dt className="text-xs uppercase tracking-wide text-muted-foreground">People</dt><dd>{limitLabel(p.limits?.max_members)}</dd></div>
                    <div><dt className="text-xs uppercase tracking-wide text-muted-foreground">AI readings / month</dt><dd>{limitLabel(p.limits?.ai_extractions_per_month)}</dd></div>
                  </dl>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Optional modules</p>
                    {included.length === 0 ? <p className="text-muted-foreground">Core features only</p> : (
                      <ul className="mt-1 flex flex-wrap gap-1.5">
                        {included.map((c) => <li key={c}><Badge variant="default">{featureName.get(c) ?? c}</Badge></li>)}
                      </ul>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
