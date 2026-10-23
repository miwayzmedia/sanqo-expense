// Language: TypeScript — payment file (CSV) for a reimbursement batch: one row per employee with
// the amount to pay in the base currency. Reads run as the caller under RLS (reimbursement_batches
// is only readable with reimbursements.manage). Every export is audited and the batch is stamped
// as exported. Sanqo never moves money: Finance imports/keys this file into their own bank.
import { authenticate, jsonError, tooMany } from "@/lib/api";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { UUID_RE } from "@/lib/actions";
import { sumMinor } from "@/lib/money";
import { toCsv } from "@/lib/exports/csv";
import type { ReportTable } from "@/lib/exports/table";

interface Batch { id: string; organisation_id: string; reference: string; status: "open" | "paid" | "cancelled"; currency: string }
interface Item { expense_id: string; employee_id: string; amount_minor: number }

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(req, { mutation: false });
  if (auth instanceof Response) return auth;
  // Downloads are plain links; refuse requests initiated by another site (the export stamps the batch)
  if (req.headers.get("sec-fetch-site") === "cross-site") return jsonError("Cross-site request blocked", 403);
  const { supabase, userId } = auth;
  const rl = await rateLimit(`export:${userId}`, LIMITS.export.limit, LIMITS.export.window);
  if (!rl.allowed) return tooMany(rl.retryAfterSeconds);

  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return jsonError("Not found", 404);

  // RLS check: unreadable (wrong organisation or no reimbursements.manage) looks the same as missing
  const { data: batchData } = await supabase.from("reimbursement_batches")
    .select("id, organisation_id, reference, status, currency").eq("id", id).maybeSingle();
  if (!batchData) return jsonError("Not found", 404);
  const batch = batchData as Batch;
  if (batch.status === "cancelled") return jsonError("This batch was cancelled, so there is nothing to pay.", 409);

  const { data: itemData, error: itemError } = await supabase.from("reimbursement_items")
    .select("expense_id, employee_id, amount_minor").eq("batch_id", id).eq("is_active", true);
  if (itemError) return jsonError("Could not build the payment file", 500);
  const items = (itemData ?? []) as Item[];
  if (items.length === 0) return jsonError("This batch is empty.", 409);

  const employeeIds = [...new Set(items.map((i) => i.employee_id))];
  const [{ data: people }, { data: members }, { data: expenses }] = await Promise.all([
    supabase.from("profiles").select("id, full_name, email").in("id", employeeIds),
    supabase.from("memberships").select("user_id, employee_number").eq("organisation_id", batch.organisation_id).in("user_id", employeeIds),
    supabase.from("expense_register").select("id, reference").in("id", items.map((i) => i.expense_id)),
  ]);
  const person = new Map(((people ?? []) as Array<{ id: string; full_name: string; email: string }>).map((p) => [p.id, p]));
  const number = new Map(((members ?? []) as Array<{ user_id: string; employee_number: string | null }>).map((m) => [m.user_id, m.employee_number]));
  const reference = new Map(((expenses ?? []) as Array<{ id: string; reference: string }>).map((e) => [e.id, e.reference]));

  // One payment per employee: integer minor-unit sums in the batch (base) currency
  const rows = employeeIds.map((uid) => {
    const mine = items.filter((i) => i.employee_id === uid);
    return {
      employee_name: person.get(uid)?.full_name || "",
      employee_email: person.get(uid)?.email || "",
      employee_number: number.get(uid) ?? "",
      amount: sumMinor(mine.map((i) => i.amount_minor)),
      currency: batch.currency,
      batch_reference: batch.reference,
      expense_references: mine.map((i) => reference.get(i.expense_id) ?? "").filter(Boolean).sort().join(" "),
      expense_count: mine.length,
    };
  }).sort((a, b) => a.employee_name.localeCompare(b.employee_name));

  const table: ReportTable = {
    title: `Payment file ${batch.reference}`,
    columns: [
      { key: "employee_name", label: "Employee name", kind: "text" },
      { key: "employee_email", label: "Email", kind: "text" },
      { key: "employee_number", label: "Employee number", kind: "text" },
      { key: "amount", label: "Amount", kind: "money", currency: batch.currency },
      { key: "currency", label: "Currency", kind: "text" },
      { key: "batch_reference", label: "Batch reference", kind: "text" },
      { key: "expense_references", label: "Expense references", kind: "text" },
      { key: "expense_count", label: "Expenses", kind: "number" },
    ],
    rows,
  };
  const csv = toCsv(table);

  // Stamp open batches as exported (re-downloading a paid batch keeps its history), then audit
  if (batch.status === "open") {
    const { error } = await supabase.rpc("mark_batch_exported", { p_batch_id: batch.id });
    if (error) return jsonError("Could not record the export", 500);
  }
  const { error: logError } = await supabase.rpc("log_export", {
    p_kind: "reimbursement_batch",
    p_details: { batch_id: batch.id, reference: batch.reference, status: batch.status, employees: rows.length, items: items.length,
                 total_minor: sumMinor(rows.map((r) => r.amount)), currency: batch.currency },
  });
  if (logError) return jsonError("Could not record the export", 500);

  const filename = `sanqo-payment-${batch.reference.replace(/[^A-Za-z0-9_-]/g, "")}.csv`;
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
