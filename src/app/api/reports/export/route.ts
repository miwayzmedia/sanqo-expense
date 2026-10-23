// Language: TypeScript — expense report export (CSV core; Excel/PDF with Advanced reports).
// Rows come from the security-invoker expense_register view (RLS applies) restricted to
// filtered_expense_ids(filters), so the file matches the Reports page. Original amounts keep their
// own currency's decimals; the totals row is in the base currency only. Every export is audited.
import { authenticate, jsonError, tooMany } from "@/lib/api";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { sumMinor } from "@/lib/money";
import { formatDate, formatDateTime, recentFinancialYears, todayIn } from "@/lib/dates";
import { toCsv } from "@/lib/exports/csv";
import { toXlsx } from "@/lib/exports/xlsx";
import { toPdf } from "@/lib/exports/pdf";
import type { Cell, ReportTable } from "@/lib/exports/table";
import type { ExpenseRow } from "@/lib/types";
import { parseReportFilters, REPORT_STATUSES, toRpcFilters } from "@/app/(app)/reports/filters";

const MAX_ROWS = 10_000;
const ID_PAGE = 1_000;   // PostgREST max-rows per response
const IN_CHUNK = 150;    // ids per `in.(...)` filter, keeps request URLs short

const FORMATS = {
  csv: { type: "text/csv; charset=utf-8", ext: "csv" },
  xlsx: { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" },
  pdf: { type: "application/pdf", ext: "pdf" },
} as const;
type Format = keyof typeof FORMATS;

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft", submitted: "Awaiting approval", changes_requested: "Changes requested", approved: "Approved",
  rejected: "Rejected", archived: "Discarded",
};
const REIMB_LABELS: Record<string, string> = {
  not_applicable: "Company paid", unpaid: "To reimburse", scheduled: "In payment batch", paid: "Reimbursed",
};

type RegisterRow = Pick<ExpenseRow, "id" | "reference" | "employee_name" | "expense_date" | "merchant_name" | "description" |
  "category_name" | "cost_centre_code" | "cost_centre_name" | "project_code" | "project_name" | "status" | "reimbursement_status" |
  "currency" | "amount_minor" | "fx_rate" | "fx_source" | "base_currency" | "base_amount_minor">;

const COLUMNS = "id, reference, employee_name, expense_date, merchant_name, description, category_name, cost_centre_code, cost_centre_name, " +
  "project_code, project_name, status, reimbursement_status, currency, amount_minor, fx_rate, fx_source, base_currency, base_amount_minor";

/** filtered_expense_ids returns a scalar set; accept either PostgREST shape (value or {fn: value}). */
function idOf(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") {
    const first = Object.values(v as Record<string, unknown>)[0];
    return typeof first === "string" ? first : null;
  }
  return null;
}

const FILTER_LABELS: Array<["category_id" | "employee_id" | "department_id" | "cost_centre_id" | "project_id", string]> = [
  ["employee_id", "employee"], ["category_id", "category"], ["department_id", "department"], ["cost_centre_id", "cost centre"], ["project_id", "project"],
];

const joinCode = (code: string | null, name: string | null) => (code && name ? `${code} · ${name}` : name ?? code ?? "");

export async function GET(req: Request) {
  const auth = await authenticate(req, { mutation: false });
  if (auth instanceof Response) return auth;
  if (req.headers.get("sec-fetch-site") === "cross-site") return jsonError("Cross-site request blocked", 403);
  const { supabase, userId } = auth;
  const rl = await rateLimit(`export:${userId}`, LIMITS.export.limit, LIMITS.export.window);
  if (!rl.allowed) return tooMany(rl.retryAfterSeconds);

  const url = new URL(req.url);
  const format = (url.searchParams.get("format") ?? "csv") as Format;
  if (!(format in FORMATS)) return jsonError("Choose CSV, Excel or PDF", 400);

  // Permission and module checks run in the database as the caller
  const [viewAll, viewTeam, advanced, settings, profile] = await Promise.all([
    supabase.rpc("i_have_permission", { p_code: "reports.view_all" }),
    supabase.rpc("i_have_permission", { p_code: "reports.view_team" }),
    format === "csv" ? Promise.resolve({ data: true }) : supabase.rpc("feature_is_enabled", { p_feature: "advanced_reports" }),
    supabase.from("organisation_settings").select("base_currency, timezone, financial_year_start_month, financial_year_start_day").maybeSingle(),
    supabase.from("profiles").select("full_name, email").eq("id", userId).maybeSingle(),
  ]);
  const canViewAll = viewAll.data === true;
  if (!canViewAll && viewTeam.data !== true) return jsonError("You do not have permission to export reports", 403);
  if (advanced.data !== true) return jsonError("Excel and PDF exports are available with the Advanced reports feature. CSV export is always available.", 403);
  const org = settings.data as { base_currency: string; timezone: string; financial_year_start_month: number; financial_year_start_day: number } | null;
  if (!org) return jsonError("Please sign in again", 401);

  // Same parsing and defaults as the Reports page (team scope forced without reports.view_all)
  const fy = recentFinancialYears(1, org.financial_year_start_month, org.financial_year_start_day, todayIn(org.timezone))[0];
  const filters = parseReportFilters((k) => url.searchParams.get(k), { canViewAll, defaultRange: { from: fy.start, to: fy.end } });
  const rpcFilters = toRpcFilters(filters);

  // 1) Matching ids, paged (PostgREST caps each response), with an exact count for the row limit
  const ids = new Set<string>();
  let total = 0;
  for (let offset = 0; offset < MAX_ROWS; offset += ID_PAGE) {
    const { data, count, error } = await supabase.rpc("filtered_expense_ids", { p_filters: rpcFilters }, { count: "exact" })
      .range(offset, offset + ID_PAGE - 1);
    if (error) return jsonError("Could not build the report. Please check the filters.", 400);
    total = count ?? total;
    if (total > MAX_ROWS) return jsonError(`This report has ${total.toLocaleString("en-GB")} expenses. Narrow the filters to ${MAX_ROWS.toLocaleString("en-GB")} or fewer.`, 413);
    const page = (data ?? []) as unknown[];
    for (const v of page) { const id = idOf(v); if (id) ids.add(id); }
    if (page.length < ID_PAGE) break;
  }
  if (countMismatch(ids.size, total)) return jsonError("The data changed while exporting. Please try again.", 409);

  // 2) Register rows in chunks (RLS applies again on the view)
  const idList = [...ids];
  const chunks: string[][] = [];
  for (let i = 0; i < idList.length; i += IN_CHUNK) chunks.push(idList.slice(i, i + IN_CHUNK));
  const rows: RegisterRow[] = [];
  for (let i = 0; i < chunks.length; i += 5) {
    const results = await Promise.all(chunks.slice(i, i + 5).map((c) => supabase.from("expense_register").select(COLUMNS).in("id", c)));
    for (const r of results) {
      if (r.error) return jsonError("Could not build the report", 500);
      rows.push(...((r.data ?? []) as unknown as RegisterRow[]));
    }
  }
  rows.sort((a, b) => (a.expense_date ?? "").localeCompare(b.expense_date ?? "") || a.reference.localeCompare(b.reference));

  // 3) Table: original amounts use each row's currency; base amounts and totals use the base currency
  const base = org.base_currency;
  const inBase = rows.filter((r) => r.base_currency === base && r.base_amount_minor !== null);
  const table: ReportTable = {
    title: "Expense report",
    subtitle: [
      filters.scope === "all" ? "Whole company" : "Direct reports",
      filters.from || filters.to ? `${filters.from ? formatDate(filters.from) : "start"} to ${filters.to ? formatDate(filters.to) : "today"}` : "All dates",
      `${rows.length} expense${rows.length === 1 ? "" : "s"}`,
    ].join(" · "),
    columns: [
      { key: "reference", label: "Reference", kind: "text" },
      { key: "employee", label: "Employee", kind: "text" },
      { key: "date", label: "Date", kind: "date" },
      { key: "merchant", label: "Merchant", kind: "text" },
      { key: "description", label: "Description", kind: "text" },
      { key: "category", label: "Category", kind: "text" },
      { key: "cost_centre", label: "Cost centre", kind: "text" },
      { key: "project", label: "Project", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
      { key: "reimbursement", label: "Reimbursement status", kind: "text" },
      { key: "currency", label: "Original currency", kind: "text" },
      { key: "amount", label: "Original amount", kind: "money", currencyKey: "currency" },
      { key: "fx_rate", label: "FX rate", kind: "number" },
      { key: "fx_source", label: "FX source", kind: "text" },
      { key: "base_currency", label: "Base currency", kind: "text" },
      { key: "base_amount", label: `Base amount (${base})`, kind: "money", currencyKey: "base_currency", currency: base },
    ],
    rows: rows.map((r): Record<string, Cell> => ({
      reference: r.reference, employee: r.employee_name, date: r.expense_date, merchant: r.merchant_name, description: r.description,
      category: r.category_name, cost_centre: joinCode(r.cost_centre_code, r.cost_centre_name), project: joinCode(r.project_code, r.project_name),
      status: STATUS_LABELS[r.status] ?? r.status, reimbursement: REIMB_LABELS[r.reimbursement_status] ?? r.reimbursement_status,
      currency: r.currency, amount: r.amount_minor, fx_rate: r.fx_rate, fx_source: r.fx_source,
      base_currency: r.base_currency, base_amount: r.base_amount_minor,
    })),
    totals: { reference: `Total (${base})`, base_currency: base, base_amount: sumMinor(inBase.map((r) => r.base_amount_minor)) },
    notes: [
      `Totals are in ${base} at the exchange rate fixed when each expense was submitted. Original amounts are not totalled because they may be in different currencies.`,
      "Drafts and discarded expenses are excluded. Rejected expenses are listed but should not be treated as spend.",
      `Filters: status ${REPORT_STATUSES.find(([v]) => v === filters.status)?.[1] ?? "All statuses"}${
        FILTER_LABELS.filter(([k]) => filters[k]).map(([, l]) => `; ${l} filtered`).join("")}.`,
      ...(inBase.length < rows.length ? [`${rows.length - inBase.length} expense(s) recorded in another base currency are excluded from the total.`] : []),
    ],
  };

  // 4) Render
  const p = profile.data as { full_name: string; email: string } | null;
  const meta = { generatedBy: p?.full_name || p?.email || "Sanqo user", generatedAt: formatDateTime(new Date().toISOString(), org.timezone) };
  let body: string | Buffer;
  try {
    body = format === "csv" ? toCsv(table) : format === "xlsx" ? await toXlsx([table], meta) : await toPdf(table, meta);
  } catch {
    return jsonError("Could not build the report", 500);
  }

  // 5) Audit before releasing the file
  const { error: logError } = await supabase.rpc("log_export", { p_kind: `report_${format}`, p_details: { filters: rpcFilters, rows: rows.length } });
  if (logError) return jsonError("Could not record the export", 500);

  const name = `sanqo-expense-report-${filters.from || "all"}-to-${filters.to || "all"}.${FORMATS[format].ext}`;
  return new Response(typeof body === "string" ? body : new Uint8Array(body), {
    headers: {
      "Content-Type": FORMATS[format].type,
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** True when the paged id list doesn't match the exact count (rows changed between pages). */
function countMismatch(collected: number, expected: number): boolean {
  return expected > 0 && collected !== expected;
}
