// Language: TypeScript (React) — Features: the module catalogue with core (always on), plan
// entitlement (plan_features + per-company overrides), platform availability and the company's
// own on/off switch. Effective state = core OR (platform enabled AND entitled AND switched on).
import Link from "next/link";
import { Lock } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { FeatureToggle } from "./toggle";

export const metadata = { title: "Features" };

interface FeatureRow {
  code: string; name: string; description: string; is_core: boolean; platform_enabled: boolean; default_enabled: boolean; sort_order: number;
}
interface EntitlementRow { feature_code: string; mode: "grant" | "deny"; reason: string; expires_at: string | null }

// What switching a module off does (docs/PLAN.md §8 "Disabled-module behaviour").
const OFF_EFFECT: Record<string, string> = {
  ai_receipt_scanning: "Receipt upload still works, but “Read receipt” is hidden and AI reading is refused.",
  advanced_approvals: "New submissions use the single-step default approval. Expenses already in a multi-step route finish that route. Delegations stop being honoured.",
  expense_policies: "Policy rules are not checked for new saves. Existing policy flags remain visible.",
  mileage: "New mileage claims are refused. Existing claims remain and continue through approval and reimbursement.",
  multi_currency: "New expenses must be in the base currency. Existing foreign-currency expenses keep their recorded exchange rate.",
  reimbursements: "No new payment batches can be created. Existing batches can still be viewed and exported, and paid status is preserved.",
  budgets: "Budgets are no longer checked and no new alerts are sent. Budgets remain viewable.",
  projects: "The project picker is hidden and refused for new saves. Historical project tags remain.",
  advanced_reports: "Excel, PDF and evidence-pack exports are refused. CSV export (always included) remains.",
  email_notifications: "No new emails are queued. In-app notifications continue. Invitation emails are always sent.",
  custom_roles: "Custom roles cannot be created or edited. Existing assignments keep working, so nobody silently loses access.",
};

/** Whether an override is currently in force (kept outside the component so render stays pure). */
function overrideActive(e: EntitlementRow | undefined): boolean {
  return Boolean(e && (!e.expires_at || new Date(e.expires_at).getTime() > Date.now()));
}

export default async function FeaturesPage() {
  const session = await requirePermission("org.manage_features");
  const supabase = await createClient();
  const sub = session.org.subscription;
  const tz = session.org.settings.timezone;

  const [{ data: featuresData, error }, { data: planData }, { data: entData }, { data: prefData }] = await Promise.all([
    supabase.from("features").select("code, name, description, is_core, platform_enabled, default_enabled, sort_order").order("sort_order"),
    sub ? supabase.from("plan_features").select("feature_code").eq("plan_code", sub.plan_code) : Promise.resolve({ data: [] }),
    // Readable with org.manage_features (RLS); platform-set grants/denials for this company.
    supabase.from("organisation_entitlements").select("feature_code, mode, reason, expires_at"),
    supabase.from("organisation_feature_settings").select("feature_code, enabled"),
  ]);
  const features = (featuresData ?? []) as FeatureRow[];
  const inPlan = new Set(((planData ?? []) as Array<{ feature_code: string }>).map((p) => p.feature_code));
  const overrides = new Map(((entData ?? []) as EntitlementRow[]).map((e) => [e.feature_code, e]));
  const prefs = new Map(((prefData ?? []) as Array<{ feature_code: string; enabled: boolean }>).map((p) => [p.feature_code, p.enabled]));
  const readOnly = session.org.access_state !== "full";

  const core = features.filter((f) => f.is_core);
  const optional = features.filter((f) => !f.is_core);

  return (
    <div className="space-y-6">
      <PageHeader title="Features" description={`Switch optional modules on or off for ${session.org.organisation.name}.`} />
      {readOnly && (
        <Alert variant="warning">
          Your company is in read-only mode because the subscription is not active, so modules cannot be switched on or off.
        </Alert>
      )}
      {error && <Alert variant="destructive">We could not load the feature list. Please refresh the page.</Alert>}
      <Alert variant="info">
        Switching a module off never deletes data: historical records stay visible (read-only), and switching it back on restores
        it. Your plan{sub ? <> (<strong>{sub.plan_name}</strong>)</> : null} decides which modules are available.
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>Optional modules</CardTitle>
        </CardHeader>
        <CardContent className="p-0 sm:p-0">
          <ul className="divide-y">
            {optional.map((f) => {
              const ov = overrides.get(f.code);
              const active = overrideActive(ov);
              const entitled = active ? ov!.mode === "grant" : inPlan.has(f.code);
              const effective = Boolean(session.features[f.code]);
              // Mirrors app.feature_enabled: platform switch, entitlement and the company's choice.
              const companyOn = prefs.get(f.code) ?? f.default_enabled;
              const canTurnOn = f.platform_enabled && entitled;
              const descId = `feat-${f.code}-desc`;
              let entitlement: React.ReactNode;
              if (active && ov!.mode === "grant") entitlement = <Badge variant="success">Granted by Sanqo{ov!.expires_at ? ` until ${formatDateTime(ov!.expires_at, tz)}` : ""}</Badge>;
              else if (active && ov!.mode === "deny") entitlement = <Badge variant="danger">Not available for your company</Badge>;
              else entitlement = entitled ? <Badge variant="default">Included in your plan</Badge> : <Badge variant="secondary">Not in your plan</Badge>;
              return (
                <li key={f.code} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:p-5">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      {f.name}
                      <Badge variant={effective ? "success" : "secondary"}>{effective ? "On" : "Off"}</Badge>
                      {entitlement}
                      {!f.platform_enabled && <Badge variant="warning">Temporarily unavailable</Badge>}
                    </p>
                    <p id={descId} className="text-sm text-muted-foreground">{f.description}</p>
                    {OFF_EFFECT[f.code] && <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground">When off:</span> {OFF_EFFECT[f.code]}</p>}
                    {!entitled && (
                      <p className="text-xs">
                        {session.permissions.has("org.manage_billing")
                          ? <Button asChild variant="link" size="sm" className="h-auto p-0 text-xs"><Link href="/settings/billing">Upgrade under Plan &amp; billing</Link></Button>
                          : "Ask a billing admin to upgrade under Plan & billing."}
                      </p>
                    )}
                    {!f.platform_enabled && <p className="text-xs text-muted-foreground">Sanqo has paused this module for all companies. It will return automatically.</p>}
                    {entitled && f.platform_enabled && !companyOn && !effective && (
                      <p className="text-xs text-muted-foreground">Switched off by your company.</p>
                    )}
                  </div>
                  <FeatureToggle code={f.code} name={f.name} on={effective} describedBy={descId}
                    offEffect={OFF_EFFECT[f.code] ?? "New actions in this module will be refused."}
                    // Switching on needs entitlement and platform availability; switching off is always possible.
                    disabled={readOnly || (!effective && !canTurnOn)} />
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Always included</CardTitle>
          <CardDescription>Core features are part of every plan and cannot be switched off.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-3 sm:grid-cols-2">
            {core.map((f) => (
              <li key={f.code} className="flex gap-3 rounded-lg border bg-cream p-3 text-sm">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                <span><span className="font-medium">{f.name}</span> <Badge variant="success" className="ml-1">Always on</Badge>
                  <span className="block text-xs text-muted-foreground">{f.description}</span></span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
