// Language: TypeScript (React) — one company as seen by Sanqo support: metadata, subscription,
// usage counters, company admins (support contacts), per-feature entitlement overrides and the
// platform audit for this company. Actions (status, plan, trial, entitlements) each need a reason
// and are mirrored into the company's own audit trail. No expenses, receipts or amounts are shown.
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Mail } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { friendlyError } from "@/lib/errors";
import { UUID_RE } from "@/lib/actions";
import { formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { EmptyState, KeyValue } from "@/components/ui/misc";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ActionDialog } from "../../_components/action-dialog";
import { extendTrial, setEntitlement, setOrganisationPlan, setOrganisationStatus } from "../../actions";
import {
  accessState, count, humanise, limitLabel, orgStatus, subStatus,
  type OrgDetail, type OrgFeature, type PlanRow, type PlatformAdminRow, type PlatformAuditRow,
} from "../../_lib/labels";

export const metadata = { title: "Organisation" };

const METRIC_LABELS: Record<string, { label: string; limitKey?: string }> = {
  ai_extractions: { label: "AI receipt readings", limitKey: "ai_extractions_per_month" },
};

/** Whether an entitlement override is still in force (kept outside render for purity). */
function overrideActive(o: OrgFeature["override"]): boolean {
  return Boolean(o && (!o.expires_at || Date.parse(o.expires_at) > Date.now()));
}

/** "2026-10-01" → "Oct 2026" (usage counters are per calendar month, UTC). */
function monthLabel(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).format(d);
}

/** Tomorrow (UTC) as YYYY-MM-DD: the earliest allowed override expiry date. */
function tomorrowIso(): string {
  return new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
}

export default async function OrganisationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePlatformAdmin();
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const supabase = await createClient();
  const [{ data, error }, { data: planData }, { data: planFeatureData }, { data: featureData }, { data: auditData }, { data: adminData }] = await Promise.all([
    supabase.rpc("platform_get_organisation", { p_org: id }),
    supabase.from("plans").select("code, name, is_active, is_public, limits, sort_order").order("sort_order"),
    supabase.from("plan_features").select("plan_code, feature_code"),
    supabase.from("features").select("code, default_enabled, description"),
    supabase.rpc("platform_list_audit", { p_org: id, p_limit: 25, p_offset: 0 }),
    supabase.rpc("platform_list_admins"),
  ]);

  if (error) {
    if (error.code === "P0002") notFound();
    return (
      <div className="space-y-4">
        <BackLink />
        <Alert variant="destructive">
          We could not load this company: {error.code === "25006"
            ? "the database refused the request because it ran in a read-only transaction. This is a configuration problem — please tell the engineering team (platform_get_organisation must be VOLATILE)."
            : friendlyError(error)}
        </Alert>
      </div>
    );
  }
  const d = data as OrgDetail;
  const org = d.organisation;
  const sub = d.subscription;
  const plans = (planData ?? []) as Array<Pick<PlanRow, "code" | "name" | "is_active" | "is_public" | "limits" | "sort_order">>;
  const currentPlan = plans.find((p) => p.code === sub?.plan_code);
  const planFeatures = new Set(((planFeatureData ?? []) as Array<{ plan_code: string; feature_code: string }>)
    .filter((pf) => pf.plan_code === sub?.plan_code).map((pf) => pf.feature_code));
  const featureDefaults = new Map(((featureData ?? []) as Array<{ code: string; default_enabled: boolean }>).map((f) => [f.code, f.default_enabled]));
  const audit = (auditData ?? []) as PlatformAuditRow[];
  const adminNames = new Map(((adminData ?? []) as PlatformAdminRow[]).map((a) => [a.user_id, a.full_name || a.email]));
  const tz = d.settings.timezone;
  const st = orgStatus(org.status);
  const subS = subStatus(sub?.status);
  const acc = accessState(d.access_state);
  const hasStripeSub = Boolean(sub?.stripe_subscription_id);
  const minExpiry = tomorrowIso();
  const maxMembers = currentPlan?.limits?.max_members;

  // Status changes available from the current status (reactivate / suspend / close).
  const statusActions: Array<{ status: "active" | "suspended" | "closed"; label: string; title: string; description: string; destructive: boolean }> = [];
  if (org.status !== "active") statusActions.push({ status: "active", label: "Reactivate", title: `Reactivate ${org.name}?`, destructive: false,
    description: "Members can sign in again. Access then follows the subscription (full or read-only)." });
  if (org.status === "active") statusActions.push({ status: "suspended", label: "Suspend", title: `Suspend ${org.name}?`, destructive: true,
    description: "Nobody in this company can access its data until it is reactivated. Data is kept. Members see an explanation when they sign in." });
  if (org.status !== "closed") statusActions.push({ status: "closed", label: "Close company", title: `Close ${org.name}?`, destructive: true,
    description: "Closes the workspace: no tenant data access. Data is retained under the retention rules and the company can be reactivated later if needed." });

  return (
    <div className="space-y-6">
      <BackLink />
      <PageHeader title={org.name} description={`${org.slug}${org.industry ? ` · ${org.industry}` : ""}${org.country_code ? ` · ${org.country_code}` : ""}`}
        actions={<div className="flex flex-wrap gap-2"><Badge variant={st.tone}>{st.label}</Badge><Badge variant={acc.tone}>{acc.label}</Badge></div>} />

      {org.status !== "active" && org.status_reason && (
        <Alert variant="warning"><strong>{st.label}:</strong> {org.status_reason}</Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Company</CardTitle></CardHeader>
          <CardContent>
            <KeyValue items={[
              ["Created", formatDateTime(org.created_at, tz)],
              ["Base currency", d.settings.base_currency],
              ["Time zone", d.settings.timezone],
              ["Access", <span key="a">{acc.label}<span className="block text-xs text-muted-foreground">{acc.help}</span></span>],
              ["Active members", count(d.member_count)],
              ["Expenses (count only)", count(d.expense_count)],
            ]} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Subscription</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {!sub ? (
              <p className="text-sm text-muted-foreground">No subscription record. The company is read-only until a plan is assigned.</p>
            ) : (
              <KeyValue items={[
                ["Plan", `${currentPlan?.name ?? sub.plan_code} (${sub.plan_code})`],
                ["Status", <Badge key="s" variant={subS.tone}>{subS.label}</Badge>],
                ["Trial ends", sub.trial_ends_at ? formatDateTime(sub.trial_ends_at, tz) : "—"],
                ["Current period ends", sub.current_period_end ? formatDateTime(sub.current_period_end, tz) : "—"],
                ["Cancels at period end", sub.cancel_at_period_end ? "Yes" : "No"],
                ["Past due since", sub.past_due_since ? formatDateTime(sub.past_due_since, tz) : "—"],
                ["Stripe customer", sub.stripe_customer_id ?? "None"],
                ["Stripe subscription", sub.stripe_subscription_id ?? "None"],
              ]} />
            )}
            {sub?.manual_override && (
              <Alert variant="info"><strong>Manual override:</strong> comped/partner account — full access regardless of Stripe status.{sub.manual_note ? ` Note: ${sub.manual_note}` : ""}</Alert>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Support actions</CardTitle>
          <CardDescription>Each action needs a reason, is recorded in the platform audit and appears in the company&apos;s own audit trail.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-3">
          <div className="space-y-2 rounded-lg border bg-cream p-3">
            <h3 className="text-sm font-semibold">Company status</h3>
            <p className="text-xs text-muted-foreground">Currently <strong>{st.label.toLowerCase()}</strong>.</p>
            <div className="flex flex-wrap gap-2">
              {statusActions.map((a) => (
                <ActionDialog key={a.status} action={setOrganisationStatus} hidden={{ org: org.id, status: a.status }}
                  title={a.title} description={a.description} triggerLabel={a.label} submitLabel={a.label}
                  triggerVariant={a.destructive ? "destructive" : "default"} destructive={a.destructive} />
              ))}
            </div>
          </div>

          <div className="space-y-2 rounded-lg border bg-cream p-3">
            <h3 className="text-sm font-semibold">Plan</h3>
            <p className="text-xs text-muted-foreground">Normally set by Stripe. Change it here for partner or comped accounts, or to correct a mistake.</p>
            {sub ? (
              <ActionDialog action={setOrganisationPlan} hidden={{ org: org.id }} title={`Change plan for ${org.name}`}
                triggerLabel="Change plan" submitLabel="Change plan"
                description={<p>The next Stripe webhook for this company overwrites the plan unless you tick the manual override.</p>}>
                <div className="space-y-1.5">
                  <Label htmlFor="plan_code">Plan</Label>
                  <NativeSelect id="plan_code" name="plan_code" defaultValue={sub.plan_code} required>
                    {plans.map((p) => (
                      <option key={p.code} value={p.code}>{p.name} ({p.code}){!p.is_active ? " — inactive" : !p.is_public ? " — not public" : ""}</option>
                    ))}
                  </NativeSelect>
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="manual_override" defaultChecked={sub.manual_override} className="mt-0.5 h-4 w-4 accent-[var(--primary)]"
                    aria-describedby="manual-help" />
                  <span>
                    <span className="font-medium">Manual override</span>
                    <span id="manual-help" className="block text-xs text-muted-foreground">
                      Comped/partner account, ignores Stripe status: the company keeps full access even without a paid subscription.
                      A later Stripe subscription event clears it.
                    </span>
                  </span>
                </label>
              </ActionDialog>
            ) : <p className="text-xs text-muted-foreground">No subscription record to change.</p>}
          </div>

          <div className="space-y-2 rounded-lg border bg-cream p-3">
            <h3 className="text-sm font-semibold">Trial</h3>
            {hasStripeSub ? (
              <p className="text-xs text-muted-foreground">This company has a Stripe subscription, so its trial cannot be extended here. Manage it in Stripe.</p>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  {sub?.trial_ends_at ? `Trial ends ${formatDateTime(sub.trial_ends_at, tz)}.` : "No trial end date."} Extending also restores full access if the trial has ended.
                </p>
                <ActionDialog action={extendTrial} hidden={{ org: org.id }} title={`Extend the trial for ${org.name}`}
                  triggerLabel="Extend trial" submitLabel="Extend trial"
                  description={<p>Adds days from the later of today or the current trial end. Trial reminder emails are sent again.</p>}>
                  <div className="space-y-1.5">
                    <Label htmlFor="days">Days to add (1–90)</Label>
                    <Input id="days" name="days" type="number" inputMode="numeric" min={1} max={90} step={1} defaultValue={14} required />
                  </div>
                </ActionDialog>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Usage</CardTitle>
            <CardDescription>Counters for the last six months. Plan: {currentPlan?.name ?? sub?.plan_code ?? "—"}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm">
              Members: <strong className="tabular">{count(d.member_count)}</strong> active of {limitLabel(maxMembers)} allowed
              <span className="block text-xs text-muted-foreground">The seat limit also counts invited people and pending invitations.</span>
            </p>
            {d.usage.length === 0 ? (
              <p className="text-sm text-muted-foreground">No metered usage recorded.</p>
            ) : (
              <Table>
                <TableHeader><TableRow><TableHead>Metric</TableHead><TableHead>Month</TableHead><TableHead className="text-right">Used</TableHead><TableHead className="text-right">Monthly limit</TableHead></TableRow></TableHeader>
                <TableBody>
                  {[...d.usage].sort((a, b) => b.period_start.localeCompare(a.period_start)).map((u) => {
                    const m = METRIC_LABELS[u.metric];
                    return (
                      <TableRow key={`${u.metric}-${u.period_start}`}>
                        <TableCell>{m?.label ?? humanise(u.metric)}</TableCell>
                        <TableCell className="whitespace-nowrap">{monthLabel(u.period_start)}</TableCell>
                        <TableCell className="tabular text-right">{count(u.used)}</TableCell>
                        <TableCell className="tabular text-right">{m?.limitKey ? limitLabel(currentPlan?.limits?.[m.limitKey]) : "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Company admins</CardTitle>
            <CardDescription>Support contacts for this company.</CardDescription>
          </CardHeader>
          <CardContent>
            {d.admins.length === 0 ? (
              <p className="text-sm text-muted-foreground">No active Company Admin. Ask the company to contact support from a member account.</p>
            ) : (
              <ul className="divide-y text-sm">
                {d.admins.map((a) => (
                  <li key={a.email} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="font-medium">{a.name || "—"}</span>
                    <a href={`mailto:${a.email}`} className="inline-flex items-center gap-1 break-all text-brand hover:underline">
                      <Mail className="h-3.5 w-3.5" aria-hidden />{a.email}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Features and entitlement overrides</CardTitle>
          <CardDescription>
            Effective = core OR (platform available AND entitled AND company preference on). An override grants or denies a module
            regardless of the plan, optionally until a date. Core features are always on.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0 sm:p-0">
          <Table>
            <caption className="sr-only">Feature entitlement for {org.name}</caption>
            <TableHeader>
              <TableRow>
                <TableHead>Feature</TableHead>
                <TableHead>In plan</TableHead>
                <TableHead>Platform</TableHead>
                <TableHead>Override</TableHead>
                <TableHead>Company preference</TableHead>
                <TableHead>Effective</TableHead>
                <TableHead><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(d.features ?? []).map((f) => {
                const ovActive = overrideActive(f.override);
                const pref = f.tenant_enabled ?? featureDefaults.get(f.code) ?? true;
                return (
                  <TableRow key={f.code}>
                    <TableCell className="min-w-40 font-medium">{f.name}<span className="block text-xs font-normal text-muted-foreground">{f.code}</span></TableCell>
                    {f.is_core ? (
                      <TableCell colSpan={4} className="text-sm text-muted-foreground">Core — always included and on</TableCell>
                    ) : (
                      <>
                        <TableCell>{planFeatures.has(f.code) ? <Badge variant="default">Included</Badge> : <Badge variant="secondary">Not included</Badge>}</TableCell>
                        <TableCell>{f.platform_enabled ? <Badge variant="success">Available</Badge> : <Badge variant="warning">Paused</Badge>}</TableCell>
                        <TableCell className="min-w-36">
                          {f.override ? (
                            <>
                              <Badge variant={!ovActive ? "secondary" : f.override.mode === "grant" ? "success" : "danger"}>
                                {f.override.mode === "grant" ? "Granted" : "Denied"}{!ovActive ? " (expired)" : ""}
                              </Badge>
                              <span className="block text-xs text-muted-foreground">
                                {f.override.expires_at ? `${ovActive ? "Until" : "Expired"} ${formatDateTime(f.override.expires_at, tz)}` : "No expiry"}
                              </span>
                              <span className="block max-w-56 truncate text-xs text-muted-foreground" title={f.override.reason}>{f.override.reason}</span>
                            </>
                          ) : <span className="text-xs text-muted-foreground">None — plan decides</span>}
                        </TableCell>
                        <TableCell>
                          {pref ? "On" : "Off"}
                          <span className="block text-xs text-muted-foreground">{f.tenant_enabled === null ? "Default" : "Set by company"}</span>
                        </TableCell>
                      </>
                    )}
                    <TableCell>{f.effective ? <Badge variant="success">On</Badge> : <Badge variant="secondary">Off</Badge>}</TableCell>
                    <TableCell className="text-right">
                      {!f.is_core && (
                        <ActionDialog action={setEntitlement} hidden={{ org: org.id, feature: f.code }}
                          title={`Override ${f.name} for ${org.name}`} triggerLabel="Override" submitLabel="Save override"
                          triggerAriaLabel={`Override ${f.name}`}
                          description={<p>Grant makes the module available even if the plan excludes it; deny removes it even if the plan includes it.
                            The company can still switch a granted module off. Remove returns control to the plan.</p>}>
                          <div className="space-y-1.5">
                            <Label htmlFor={`mode-${f.code}`}>Override</Label>
                            <NativeSelect id={`mode-${f.code}`} name="mode" defaultValue={f.override?.mode ?? "grant"} required>
                              <option value="grant">Grant — available regardless of plan</option>
                              <option value="deny">Deny — unavailable regardless of plan</option>
                              {f.override && <option value="remove">Remove override — plan decides</option>}
                            </NativeSelect>
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`exp-${f.code}`}>Expires (optional)</Label>
                            <Input id={`exp-${f.code}`} name="expires_at" type="date" min={minExpiry} aria-describedby={`exp-${f.code}-hint`} />
                            <p id={`exp-${f.code}-hint`} className="text-xs text-muted-foreground">Leave blank for no expiry. Ends at 23:59 UTC on that date. Ignored when removing.</p>
                          </div>
                        </ActionDialog>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent platform activity for this company</CardTitle>
          <CardDescription>Latest 25 entries, including views of this page. <Link href="/platform/audit" className="text-brand hover:underline">Full platform audit</Link></CardDescription>
        </CardHeader>
        <CardContent>
          {audit.length === 0 ? (
            <EmptyState title="No platform activity yet" />
          ) : (
            <ul className="divide-y text-sm">
              {audit.map((a) => (
                <li key={a.id} className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-start sm:gap-4">
                  <span className="shrink-0 text-xs text-muted-foreground sm:w-40">{formatDateTime(a.created_at, tz)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium capitalize">{humanise(a.event)}</span>
                    {a.reason && <span className="block text-muted-foreground">“{a.reason}”</span>}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">{a.actor_id ? adminNames.get(a.actor_id) ?? "Former admin" : "System"}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/platform/organisations" className="inline-flex items-center gap-1 text-sm text-brand hover:underline">
      <ArrowLeft className="h-4 w-4" aria-hidden /> All organisations
    </Link>
  );
}
