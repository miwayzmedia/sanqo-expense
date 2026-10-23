// Language: TypeScript
// Full company data export (ZIP of CSV files) for Company Admins with org.export_data.
// Every table is read as the requesting user under RLS, so only this company's data can appear.
import JSZip from "jszip";
import { authenticate, jsonError, tooMany } from "@/lib/api";
import { rateLimit } from "@/lib/security/rate-limit";
import { neutraliseFormula } from "@/lib/exports/csv";

export const maxDuration = 120;

const TABLES: Array<[string, string]> = [
  ["organisations", "*"], ["organisation_settings", "*"], ["memberships", "*, profiles!memberships_user_id_fkey(full_name, email)"],
  ["member_roles", "*"], ["roles", "*"], ["departments", "*"], ["cost_centres", "*"], ["projects", "*"],
  ["expense_categories", "*"], ["expense_policies", "*"], ["approval_workflows", "*"], ["approval_workflow_steps", "*"],
  ["expense_register", "*"], ["mileage_details", "*"], ["documents", "*"], ["approval_steps", "*"], ["approval_decisions", "*"],
  ["expense_comments", "*"], ["duplicate_flags", "*"], ["reimbursement_batches", "*"], ["reimbursement_items", "*"],
  ["budgets", "*"], ["mileage_rates", "*"], ["exchange_rates", "*"], ["audit_logs", "*"],
  ["spend_request_register", "*"], ["spend_request_steps", "*"], ["spend_request_decisions", "*"], ["spend_request_comments", "*"],
  ["spend_request_events", "*"], ["spend_commitments", "*"], ["vendor_subscription_register", "*"], ["vendor_subscription_price_changes", "*"],
  ["vendor_subscription_events", "*"], ["vendor_subscription_reminders", "*"], ["record_attachments", "*"],
];

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    const safe = neutraliseFormula(s);
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return "﻿" + [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}

export async function GET(req: Request) {
  const auth = await authenticate(req, { mutation: false });
  if (auth instanceof Response) return auth;
  const rl = await rateLimit(`org-export:${auth.userId}`, 5, 3600);
  if (!rl.allowed) return tooMany(rl.retryAfterSeconds);
  const { data: allowed } = await auth.supabase.rpc("i_have_permission", { p_code: "org.export_data" });
  if (!allowed) return jsonError("You do not have permission to export company data", 403);

  // RLS already limits rows to organisations the user belongs to; a person in several
  // companies must still only export the one they are working in.
  const { data: ctx } = await auth.supabase.rpc("my_context");
  const orgId = (ctx as { current_org_id?: string } | null)?.current_org_id;
  if (!orgId) return jsonError("Choose a company first", 400);
  const SHARED_REFERENCE = new Set(["roles", "mileage_rates", "exchange_rates"]); // system rows have no organisation

  const zip = new JSZip();
  const counts: Record<string, number> = {};
  for (const [table, select] of TABLES) {
    const rows: Array<Record<string, unknown>> = [];
    for (let from = 0; from < 200_000; from += 1000) {
      let q = auth.supabase.from(table).select(select);
      q = table === "organisations" ? q.eq("id", orgId)
        : SHARED_REFERENCE.has(table) ? q.or(`organisation_id.eq.${orgId},organisation_id.is.null`)
        : q.eq("organisation_id", orgId);
      const { data, error } = await q.range(from, from + 999);
      if (error || !data?.length) break;
      rows.push(...(data as unknown as Array<Record<string, unknown>>));
      if (data.length < 1000) break;
    }
    counts[table] = rows.length;
    zip.file(`${table}.csv`, toCsv(rows));
  }
  zip.file("README.txt", [
    "Sanqo Expense — company data export", `Generated ${new Date().toISOString()}`, "",
    "Amounts are integer minor units of the stated currency (e.g. pence). Dates are YYYY-MM-DD; timestamps are UTC.",
    "Receipt files are not included; download them from each expense or ask Sanqo support for a bulk archive.",
  ].join("\n"));
  await auth.supabase.rpc("log_export", { p_kind: "organisation_data", p_details: counts });
  const buf = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return new Response(new Blob([buf as BlobPart]), { headers: {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="sanqo-expense-export-${new Date().toISOString().slice(0, 10)}.zip"`,
    "Cache-Control": "private, no-store",
  } });
}
