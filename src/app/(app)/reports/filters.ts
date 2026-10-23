// Language: TypeScript — report filter parsing shared by the Reports page and /api/reports/export,
// so the export always matches what is on screen. Input is untrusted: dates and ids are validated,
// statuses are whitelisted and scope is clamped to what the caller may see.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Status filter values understood by public.filtered_expense_ids (drafts/archived are always excluded). */
export const REPORT_STATUSES: Array<[value: string, label: string]> = [
  ["", "All statuses"],
  ["submitted", "Awaiting approval"],
  ["changes_requested", "Changes requested"],
  ["approved", "Approved"],
  ["awaiting_reimbursement", "Awaiting reimbursement"],
  ["reimbursed", "Reimbursed"],
  ["rejected", "Rejected"],
];

export const ID_FILTERS = ["category_id", "employee_id", "department_id", "cost_centre_id", "project_id"] as const;
type IdFilter = (typeof ID_FILTERS)[number];

export interface ReportFilters extends Record<IdFilter, string> {
  from: string;
  to: string;
  status: string;
  scope: "all" | "team";
}

/**
 * Parse filters from query parameters. When neither `from` nor `to` is present the default range
 * (current financial year) applies; an explicitly empty range means "all dates".
 */
export function parseReportFilters(get: (key: string) => string | null | undefined, opts: {
  canViewAll: boolean; defaultRange?: { from: string; to: string };
}): ReportFilters {
  const raw = (k: string) => (get(k) ?? "").trim();
  const present = (k: string) => { const v = get(k); return v !== null && v !== undefined; };
  const explicitRange = present("from") || present("to");
  let from = DATE_RE.test(raw("from")) ? raw("from") : "";
  let to = DATE_RE.test(raw("to")) ? raw("to") : "";
  if (!explicitRange && opts.defaultRange) ({ from, to } = opts.defaultRange);
  if (from && to && to < from) [from, to] = [to, from];
  const status = REPORT_STATUSES.some(([v]) => v === raw("status")) ? raw("status") : "";
  // Company-wide scope needs reports.view_all; everyone else is limited to direct reports
  const scope: ReportFilters["scope"] = opts.canViewAll && raw("scope") !== "team" ? "all" : "team";
  const ids = Object.fromEntries(ID_FILTERS.map((k) => [k, UUID_RE.test(raw(k)) ? raw(k) : ""])) as Record<IdFilter, string>;
  return { from, to, status, scope, ...ids };
}

/** Filters for dashboard_summary / filtered_expense_ids (empty values omitted). */
export function toRpcFilters(f: ReportFilters): Record<string, string> {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ""));
}

/** Query string that reproduces these filters (from/to always included so an empty range stays explicit). */
export function toQuery(f: ReportFilters, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  q.set("from", f.from);
  q.set("to", f.to);
  for (const [k, v] of Object.entries(f)) if (k !== "from" && k !== "to" && v) q.set(k, v);
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return q.toString();
}
