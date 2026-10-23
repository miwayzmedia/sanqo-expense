// Language: TypeScript (React) — Budgets: budget vs actual (budget_status), progress against the
// alert threshold, recent threshold alerts and, for budget managers with the module on, create/edit.
// All amounts are integer minor units of the base currency.
import Link from "next/link";
import { BellRing, PiggyBank } from "lucide-react";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadFormOptions } from "@/lib/queries/options";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime, recentFinancialYears, todayIn } from "@/lib/dates";
import type { BudgetAction, BudgetScope } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, SectionTitle } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import { BudgetFormDialog, type BudgetFormOptions } from "./budget-form";

export const metadata = { title: "Budgets" };

/** Row returned by public.budget_status() */
interface BudgetStatusRow {
  budget_id: string;
  name: string;
  scope_type: BudgetScope;
  scope_id: string | null;
  scope_name: string | null;
  period_start: string;
  period_end: string;
  currency: string;
  amount_minor: number;
  committed_minor: number;
  approved_minor: number;
  reimbursed_minor: number;
  remaining_minor: number;
  used_pct: number | string | null;
  alert_threshold_pct: number;
  over_budget_action: BudgetAction;
  owner_user_id: string | null;
  is_active: boolean;
  request_committed_minor: number;
}

interface CommitmentRow { request_id: string; reference: string; title: string; requester_name: string | null; expected_date: string; valid_until: string | null; outstanding_minor: number }
interface ForecastRow { budget_id: string; forecast_minor: number; subscriptions: number; unconverted: number }

interface AlertRow { id: string; budget_id: string; threshold_pct: number; committed_minor: number; created_at: string }

const SCOPE_LABELS: Record<BudgetScope, string> = {
  organisation: "Company", department: "Department", cost_centre: "Cost centre", project: "Project", category: "Category",
};
const ACTION_LABELS: Record<BudgetAction, string> = { warn: "Warns when exceeded", block: "Blocks when exceeded", extra_approval: "Extra approval when exceeded" };

/** Percentage for display only (not money): 0–∞, one decimal place. */
function pct(row: BudgetStatusRow): number {
  const v = Number(row.used_pct);
  return Number.isFinite(v) ? v : 0;
}

function BudgetProgress({ row }: { row: BudgetStatusRow }) {
  const used = pct(row);
  const over = row.remaining_minor < 0;
  const warn = !over && used >= row.alert_threshold_pct;
  // Actual spend drawn darker inside the bar; pre-approved commitments lighter (both capped at the track).
  const approvedPct = row.amount_minor > 0 ? Math.min(100, (row.committed_minor / row.amount_minor) * 100) : 0;
  const committedPct = Math.min(100, used);
  return (
    <div>
      <div className="relative h-3 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(committedPct)} aria-valuetext={`${used}% of the budget spent or committed${over ? ", over budget" : ""}`}
        aria-label={`${row.name} usage`}>
        <div className={cn("absolute inset-y-0 left-0 rounded-full", over ? "bg-destructive/40" : warn ? "bg-amber-300" : "bg-mint")} style={{ width: `${committedPct}%` }} />
        <div className={cn("absolute inset-y-0 left-0 rounded-full", over ? "bg-destructive" : warn ? "bg-warning" : "bg-brand")} style={{ width: `${approvedPct}%` }} />
        {/* Alert threshold marker */}
        <div className="absolute inset-y-0 w-0.5 bg-brand-deep" style={{ left: `${Math.min(99.5, row.alert_threshold_pct)}%` }} aria-hidden />
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted-foreground">
        <span className={cn("tabular font-medium", over ? "text-destructive" : warn ? "text-warning" : "text-foreground")}>{used}% used</span>
        <span>Alert at {row.alert_threshold_pct}%</span>
      </div>
    </div>
  );
}

export default async function BudgetsPage() {
  const session = await requirePermission("budgets.view", "budgets.manage");
  const supabase = await createClient();
  const base = session.org.settings.base_currency;
  const tz = session.org.settings.timezone;
  const moduleOn = featureOn(session, "budgets");
  const writable = session.org.access_state === "full";
  const canManage = has(session, "budgets.manage") && moduleOn && writable;

  const subsOn = featureOn(session, "subscriptions");
  const canSeeCommitments = has(session, "spend_requests.view_all") && featureOn(session, "spend_requests");
  const [{ data: statusData, error: statusError }, { data: alertData }, options, { data: forecastData }] = await Promise.all([
    supabase.rpc("budget_status"),
    supabase.from("budget_alerts").select("id, budget_id, threshold_pct, committed_minor, created_at").order("created_at", { ascending: false }).limit(15),
    canManage ? loadFormOptions({ people: true, inactive: true }) : Promise.resolve(null),
    subsOn ? supabase.rpc("subscription_budget_forecast") : Promise.resolve({ data: [] }),
  ]);
  const forecast = new Map(((forecastData ?? []) as ForecastRow[]).map((f) => [f.budget_id, f]));
  const rows = (statusData ?? []) as BudgetStatusRow[];
  const active = rows.filter((r) => r.is_active);
  const inactive = rows.filter((r) => !r.is_active);
  const byId = new Map(rows.map((r) => [r.budget_id, r]));
  const alerts = ((alertData ?? []) as AlertRow[]).filter((a) => byId.has(a.budget_id));
  // Which pre-approved requests make up each budget's commitment (Finance only).
  const commitments = new Map<string, CommitmentRow[]>();
  if (canSeeCommitments) {
    const withCommitments = active.filter((r) => Number(r.request_committed_minor) > 0);
    const lists = await Promise.all(withCommitments.map((r) => supabase.rpc("budget_commitments", { p_budget_id: r.budget_id })));
    withCommitments.forEach((r, i) => commitments.set(r.budget_id, (lists[i].data ?? []) as CommitmentRow[]));
  }

  const fs = session.org.settings;
  // Inactive items stay selectable so existing budgets can be edited; they are labelled as such
  const opt = (o: { id: string; name: string; code?: string | null; is_active?: boolean }) =>
    ({ id: o.id, name: `${o.code ? `${o.code} · ` : ""}${o.name}${o.is_active === false ? " (inactive)" : ""}` });
  const formOptions: BudgetFormOptions | null = options && {
    department: options.departments.map(opt),
    cost_centre: options.costCentres.map(opt),
    project: featureOn(session, "projects") || rows.some((r) => r.scope_type === "project") ? options.projects.map(opt) : [],
    category: options.categories.map(opt),
    people: options.people,
    periods: recentFinancialYears(2, fs.financial_year_start_month, fs.financial_year_start_day, todayIn(tz)),
  };

  const card = (r: BudgetStatusRow) => {
    const over = r.remaining_minor < 0;
    const f = forecast.get(r.budget_id);
    const list = commitments.get(r.budget_id) ?? [];
    return (
      <li key={r.budget_id}>
        <Card className={cn("h-full", over && "border-red-300")}>
          <CardHeader className="pb-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <CardTitle className="truncate">{r.name}</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">
                  {SCOPE_LABELS[r.scope_type]}{r.scope_type !== "organisation" ? `: ${r.scope_name ?? "Unknown"}` : ""} · {formatDate(r.period_start)} – {formatDate(r.period_end)}
                </p>
              </div>
              {canManage && formOptions && <BudgetFormDialog currency={base} options={formOptions} budget={{
                id: r.budget_id, name: r.name, scope_type: r.scope_type, scope_id: r.scope_id, period_start: r.period_start, period_end: r.period_end,
                amount_minor: r.amount_minor, alert_threshold_pct: r.alert_threshold_pct, over_budget_action: r.over_budget_action,
                owner_user_id: r.owner_user_id, is_active: r.is_active,
              }} />}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {over && <Badge variant="danger">Over budget</Badge>}
              {!over && pct(r) >= r.alert_threshold_pct && <Badge variant="warning">Past alert threshold</Badge>}
              <Badge variant="secondary">{ACTION_LABELS[r.over_budget_action]}</Badge>
              {!r.is_active && <Badge variant="outline">Inactive</Badge>}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <BudgetProgress row={r} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <div><dt className="text-xs text-muted-foreground">Budget</dt><dd className="tabular font-semibold">{formatMoney(r.amount_minor, r.currency)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">{over ? "Over by" : "Available"}</dt>
                <dd className={cn("tabular font-semibold", over && "text-destructive")}>{formatMoney(Math.abs(r.remaining_minor), r.currency)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Actual spend</dt><dd className="tabular">{formatMoney(r.committed_minor, r.currency)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Pre-approved (committed)</dt><dd className="tabular">{formatMoney(Number(r.request_committed_minor ?? 0), r.currency)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Of which approved</dt><dd className="tabular">{formatMoney(r.approved_minor, r.currency)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Reimbursed</dt><dd className="tabular">{formatMoney(r.reimbursed_minor, r.currency)}</dd></div>
            </dl>
            {f && Number(f.forecast_minor) > 0 && (
              <p className="rounded-md bg-cream px-3 py-2 text-xs">
                <strong>Forecast:</strong> {formatMoney(Number(f.forecast_minor), r.currency)} of expected subscription payments before {formatDate(r.period_end)}
                {" "}({f.subscriptions} subscription{f.subscriptions === 1 ? "" : "s"}). If paid, about {formatMoney(r.remaining_minor - Number(f.forecast_minor), r.currency)} would be left.
                {f.unconverted > 0 && ` ${f.unconverted} in another currency without a rate are not included.`}
              </p>
            )}
            {list.length > 0 && (
              <details className="text-xs">
                <summary className="cursor-pointer font-medium text-brand">Pre-approved requests ({list.length})</summary>
                <ul className="mt-2 space-y-1">
                  {list.map((c) => (
                    <li key={c.request_id} className="flex justify-between gap-2">
                      <Link href={`/spending-requests/${c.request_id}`} className="truncate underline">{c.reference} · {c.title}{c.requester_name ? ` (${c.requester_name})` : ""}</Link>
                      <span className="tabular shrink-0">{formatMoney(Number(c.outstanding_minor), r.currency)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </CardContent>
        </Card>
      </li>
    );
  };

  return (
    <>
      <PageHeader title="Budgets" description={`Budget vs actual spend in ${base}.`}
        actions={canManage && formOptions ? <BudgetFormDialog currency={base} options={formOptions} /> : undefined} />

      <div className="space-y-6">
        {!moduleOn && (
          <Alert variant="info">The Budgets module is off: new expenses aren&apos;t checked against budgets and no alerts are sent. Existing budgets are shown read-only.</Alert>
        )}
        {moduleOn && !writable && has(session, "budgets.manage") && <Alert variant="warning">This workspace is read-only, so budgets can&apos;t be changed.</Alert>}

        <details className="rounded-xl border bg-card p-4 text-sm">
          <summary className="cursor-pointer font-medium">How budget figures are calculated</summary>
          <dl className="mt-3 grid gap-2 sm:grid-cols-2">
            <div><dt className="font-medium">Actual spend</dt><dd className="text-muted-foreground">Submitted (awaiting approval) plus approved expenses, in {base} at the rate fixed on submission, within the budget&apos;s scope and dated within its period (the darker bar).</dd></div>
            <div><dt className="font-medium">Pre-approved (committed)</dt><dd className="text-muted-foreground">Approved spending requests not yet claimed. When an expense is claimed against a request, it moves from here into actual spend, so it is never counted twice (the lighter bar).</dd></div>
            <div><dt className="font-medium">Available</dt><dd className="text-muted-foreground">Budget minus actual spend minus pre-approved commitments. Drafts, rejected and discarded expenses never count.</dd></div>
            <div><dt className="font-medium">Forecast</dt><dd className="text-muted-foreground">Expected subscription payments allocated to the budget before it ends. Shown for planning only; not deducted until paid and claimed.</dd></div>
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">The vertical line on each bar marks the alert threshold. Alerts fire once per budget and threshold.</p>
        </details>

        {statusError ? (
          <Alert variant="destructive">We couldn&apos;t load budgets. Please refresh the page.</Alert>
        ) : rows.length === 0 ? (
          <EmptyState icon={PiggyBank} title="No budgets yet">
            {canManage ? "Create a budget for the whole company, a department, cost centre, project or category." : "Budgets you can see will appear here."}
          </EmptyState>
        ) : (
          <>
            {active.length > 0 && (
              <section aria-labelledby="active-h">
                <SectionTitle><span id="active-h">Active budgets</span></SectionTitle>
                <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{active.map(card)}</ul>
              </section>
            )}
            {inactive.length > 0 && (
              <details className="group">
                <summary className="mb-3 cursor-pointer text-sm font-semibold uppercase tracking-wide text-muted-foreground">Inactive budgets ({inactive.length})</summary>
                <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{inactive.map(card)}</ul>
              </details>
            )}
          </>
        )}

        <section aria-labelledby="alerts-h">
          <SectionTitle><span id="alerts-h">Recent alerts</span></SectionTitle>
          {alerts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No budget has reached its alert threshold yet.</p>
          ) : (
            <ul className="divide-y rounded-xl border bg-card">
              {alerts.map((a) => {
                const b = byId.get(a.budget_id)!;
                return (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <BellRing className="h-4 w-4 shrink-0 text-warning" aria-hidden />
                      <span><strong>{b.name}</strong> reached {a.threshold_pct}% (committed {formatMoney(a.committed_minor, b.currency)})</span>
                    </span>
                    <span className="text-xs text-muted-foreground">{formatDateTime(a.created_at, tz)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
