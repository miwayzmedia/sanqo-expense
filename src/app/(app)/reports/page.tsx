// Language: TypeScript (React) — Reports: filterable totals (dashboard_summary) with clear
// definitions, breakdowns by category, month, employee, cost centre and project, and exports.
// CSV is core; Excel and PDF need the Advanced reports module. Amounts are base-currency minor units.
import Link from "next/link";
import { BarChart3, Download, FileSpreadsheet, FileText, Lock } from "lucide-react";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadFormOptions } from "@/lib/queries/options";
import { formatMoney } from "@/lib/money";
import { formatDate, recentFinancialYears, todayIn } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { EmptyState, Stat } from "@/components/ui/misc";
import { Breakdown, type BreakdownRow } from "./breakdown";
import { parseReportFilters, REPORT_STATUSES, toQuery, toRpcFilters, type ReportFilters } from "./filters";

export const metadata = { title: "Reports" };

interface Summary {
  currency: string;
  totals: {
    count: number; pending_count: number; pending_minor: number; approved_count: number; approved_minor: number;
    awaiting_reimbursement_count: number; awaiting_reimbursement_minor: number; reimbursed_minor: number;
    rejected_count: number; changes_requested_count: number; flagged_count: number;
  };
  by_category: Array<{ label: string | null; count: number; total_minor: number }>;
  by_month: Array<{ month: string; count: number; total_minor: number }>;
  by_employee: Array<{ label: string | null; count: number; total_minor: number }>;
  by_cost_centre: Array<{ label: string; count: number; total_minor: number }>;
  by_project: Array<{ label: string; count: number; total_minor: number }>;
}

/** "2026-04" → "Apr 2026" (calendar month, no time zone shifting). */
function monthLabel(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) return ym;
  return new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)));
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("reports.view_all", "reports.view_team");
  const sp = await searchParams;
  const get = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : Array.isArray(sp[k]) ? sp[k]![0] : undefined);
  const canViewAll = has(session, "reports.view_all");
  const fs = session.org.settings;
  const today = todayIn(fs.timezone);
  const years = recentFinancialYears(4, fs.financial_year_start_month, fs.financial_year_start_day, today);
  const filters = parseReportFilters(get, { canViewAll, defaultRange: { from: years[0].start, to: years[0].end } });
  const advanced = featureOn(session, "advanced_reports");
  const showProjects = featureOn(session, "projects");

  const supabase = await createClient();
  const [{ data: summaryData, error: summaryError }, options, { data: reportsData }] = await Promise.all([
    supabase.rpc("dashboard_summary", { p_filters: toRpcFilters(filters) }),
    loadFormOptions({ people: canViewAll, inactive: true }),
    // Team scope: the employee picker lists direct reports only
    canViewAll ? Promise.resolve({ data: null })
      : supabase.from("memberships").select("user_id, profiles!memberships_user_id_fkey(full_name, email)").eq("manager_user_id", session.userId),
  ]);
  type P = { user_id: string; profiles: { full_name: string; email: string } | Array<{ full_name: string; email: string }> | null };
  const people = canViewAll ? options.people : ((reportsData ?? []) as P[]).map((m) => {
    const p = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles;
    return { id: m.user_id, name: p?.full_name || p?.email || "Unknown" };
  }).sort((a, b) => a.name.localeCompare(b.name));

  const s = summaryData as Summary | null;
  const cur = s?.currency ?? fs.base_currency;
  const t = s?.totals;
  const spendCount = (t?.pending_count ?? 0) + (t?.approved_count ?? 0);
  const spendMinor = (t?.pending_minor ?? 0) + (t?.approved_minor ?? 0);

  const rangeLabel = filters.from || filters.to
    ? `${filters.from ? formatDate(filters.from) : "the start"} to ${filters.to ? formatDate(filters.to) : "today"}`
    : "all dates";
  const quick = (f: Partial<ReportFilters>) => `/reports?${toQuery({ ...filters, ...f })}`;
  const exportHref = (format: string) => `/api/reports/export?${toQuery(filters, { format })}`;

  const sel = (name: keyof ReportFilters, label: string, items: Array<{ id: string; name: string; code?: string | null }>) => (
    <div className="space-y-1">
      <Label htmlFor={`r-${name}`} className="text-xs">{label}</Label>
      <NativeSelect id={`r-${name}`} name={name} defaultValue={filters[name]} className="h-9">
        <option value="">All</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.code ? `${i.code} · ${i.name}` : i.name}</option>)}
      </NativeSelect>
    </div>
  );

  return (
    <>
      <PageHeader title="Reports"
        description={`${filters.scope === "all" ? "Company-wide" : "Your direct reports'"} expenses, ${rangeLabel}. Totals in ${cur}.`}
        actions={
          <>
            <Button asChild variant="outline"><a href={exportHref("csv")} download><Download /> CSV</a></Button>
            {advanced ? (
              <>
                <Button asChild variant="outline"><a href={exportHref("xlsx")} download><FileSpreadsheet /> Excel</a></Button>
                <Button asChild variant="outline"><a href={exportHref("pdf")} download><FileText /> PDF</a></Button>
              </>
            ) : (
              <span className="inline-flex items-center gap-1.5 self-center rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
                <Lock className="h-3.5 w-3.5" aria-hidden /> Excel and PDF: available with Advanced reports
              </span>
            )}
          </>
        } />

      {/* Financial year quick-picks keep the other filters */}
      <nav aria-label="Period" className="-mx-1 mb-3 flex gap-1 overflow-x-auto px-1 pb-1">
        {years.map((fy) => {
          const active = filters.from === fy.start && filters.to === fy.end;
          return (
            <Link key={fy.start} href={quick({ from: fy.start, to: fy.end })} aria-current={active ? "page" : undefined}
              className={active ? "whitespace-nowrap rounded-full bg-brand px-3 py-1.5 text-sm font-medium text-white"
                : "whitespace-nowrap rounded-full border bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"}>
              {fy.label}
            </Link>
          );
        })}
        <Link href={quick({ from: "", to: "" })} aria-current={!filters.from && !filters.to ? "page" : undefined}
          className={!filters.from && !filters.to ? "whitespace-nowrap rounded-full bg-brand px-3 py-1.5 text-sm font-medium text-white"
            : "whitespace-nowrap rounded-full border bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"}>
          All dates
        </Link>
      </nav>

      <form action="/reports" className="mb-6 grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4" role="search" aria-label="Report filters">
        <div className="space-y-1"><Label htmlFor="r-from" className="text-xs">From</Label><Input id="r-from" type="date" name="from" defaultValue={filters.from} className="h-9" /></div>
        <div className="space-y-1"><Label htmlFor="r-to" className="text-xs">To</Label><Input id="r-to" type="date" name="to" defaultValue={filters.to} className="h-9" /></div>
        <div className="space-y-1">
          <Label htmlFor="r-status" className="text-xs">Status</Label>
          <NativeSelect id="r-status" name="status" defaultValue={filters.status} className="h-9">
            {REPORT_STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </NativeSelect>
        </div>
        {canViewAll ? (
          <div className="space-y-1">
            <Label htmlFor="r-scope" className="text-xs">Scope</Label>
            <NativeSelect id="r-scope" name="scope" defaultValue={filters.scope} className="h-9">
              <option value="all">Whole company</option><option value="team">My direct reports</option>
            </NativeSelect>
          </div>
        ) : (
          <p className="self-end pb-2 text-xs text-muted-foreground">Scope: your direct reports</p>
        )}
        {sel("employee_id", "Employee", people)}
        {sel("category_id", "Category", options.categories)}
        {options.departments.length > 0 && sel("department_id", "Department", options.departments)}
        {sel("cost_centre_id", "Cost centre", options.costCentres)}
        {(showProjects || options.projects.length > 0) && sel("project_id", "Project", options.projects)}
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4">
          <Button type="submit" size="sm">Apply filters</Button>
          <Button asChild type="button" size="sm" variant="ghost"><Link href="/reports">Reset</Link></Button>
        </div>
      </form>

      {summaryError || !s || !t ? (
        <Alert variant="destructive">We couldn&apos;t load this report. Please check the filters and try again.</Alert>
      ) : t.count === 0 ? (
        <EmptyState icon={BarChart3} title="No expenses match these filters">Try a different period or remove some filters.</EmptyState>
      ) : (
        <div className="space-y-6">
          <section aria-labelledby="totals-h" className="space-y-3">
            <h2 id="totals-h" className="sr-only">Totals</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Spend" value={formatMoney(spendMinor, cur)} hint={`${spendCount} submitted or approved`} tone="mint" />
              <Stat label="Awaiting approval" value={formatMoney(t.pending_minor, cur)} hint={`${t.pending_count} expenses · ${t.flagged_count} with checks`} />
              <Stat label="Approved" value={formatMoney(t.approved_minor, cur)} hint={`${t.approved_count} expenses`} />
              <Stat label="Awaiting reimbursement" value={formatMoney(t.awaiting_reimbursement_minor, cur)} hint={`${t.awaiting_reimbursement_count} expenses`} />
              <Stat label="Reimbursed" value={formatMoney(t.reimbursed_minor, cur)} hint="Recorded as paid by Finance" />
              <Stat label="Changes requested" value={t.changes_requested_count} hint="Returned to employees" />
              <Stat label="Rejected" value={t.rejected_count} hint="Not counted in spend" />
              <Stat label="Expenses in report" value={t.count} hint="All statuses except drafts and discarded" />
            </div>
            <details className="rounded-xl border bg-card p-4 text-sm">
              <summary className="cursor-pointer font-medium">What these figures mean</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                <li>All amounts are in {cur}, converted at the exchange rate fixed when each expense was submitted, so totals don&apos;t change when new rates arrive.</li>
                <li><strong>Spend</strong> = awaiting approval + approved. Breakdowns below use the same definition.</li>
                <li><strong>Awaiting reimbursement</strong> = approved, paid personally and not yet recorded as paid (including expenses in an open payment batch).</li>
                <li><strong>Reimbursed</strong> = Finance has recorded the payment with a date and bank reference. Sanqo doesn&apos;t move money itself.</li>
                <li>Drafts and discarded expenses are never included. Dates filter on the expense date.</li>
              </ul>
            </details>
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <Breakdown title="By category" currency={cur} rows={s.by_category.map((x): BreakdownRow => ({ ...x, label: x.label ?? "Uncategorised" }))} />
            <Breakdown title="By month" currency={cur} top={12} rows={s.by_month.map((x): BreakdownRow => ({ label: monthLabel(x.month), count: x.count, total_minor: x.total_minor }))} />
            <Breakdown title="By employee" description="Top 15 by spend" currency={cur} rows={s.by_employee.map((x): BreakdownRow => ({ ...x, label: x.label ?? "Unknown" }))} />
            <Breakdown title="By cost centre" currency={cur} rows={s.by_cost_centre} />
            {(showProjects || s.by_project.some((x) => x.label !== "No project")) && <Breakdown title="By project" currency={cur} rows={s.by_project} />}
          </div>
        </div>
      )}
    </>
  );
}
