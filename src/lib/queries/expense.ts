// Language: TypeScript
// Loaders for a single expense (all under RLS: a record the viewer may not see is "not found").
import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { ApprovalStepRow, DecisionRow, DocumentRow, ExpenseRecord, ExpenseRow, MileageDetails } from "@/lib/types";

export async function loadExpense(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const supabase = await createClient();
  const [{ data: row }, { data: rec }, { data: docs }, { data: steps }, { data: decisions }, { data: comments },
         { data: mileage }, { data: dupes }, { data: extraction }] = await Promise.all([
    supabase.from("expense_register").select("*").eq("id", id).maybeSingle(),
    supabase.from("expenses").select("*").eq("id", id).maybeSingle(),
    supabase.from("documents").select("*").eq("expense_id", id).order("created_at"),
    supabase.from("approval_steps").select("*").eq("expense_id", id).order("round").order("step_order"),
    supabase.from("approval_decisions").select("*").eq("expense_id", id).order("decided_at"),
    supabase.from("expense_comments").select("id, author_id, body, created_at").eq("expense_id", id).order("created_at"),
    supabase.from("mileage_details").select("*").eq("expense_id", id).maybeSingle(),
    supabase.from("duplicate_flags").select("id, matched_expense_id, reason, status, review_note").eq("expense_id", id),
    supabase.from("document_extractions").select("id, status, result, created_at").eq("expense_id", id).eq("status", "succeeded")
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (!row || !rec) return null;
  // Names of everyone referenced (RLS limits profiles to the current organisation).
  const ids = new Set<string>();
  (decisions ?? []).forEach((d: DecisionRow) => { ids.add(d.decided_by); if (d.on_behalf_of) ids.add(d.on_behalf_of); });
  (comments ?? []).forEach((c: { author_id: string }) => ids.add(c.author_id));
  (steps ?? []).forEach((s: ApprovalStepRow) => s.eligible_user_ids.forEach((u) => ids.add(u)));
  const { data: people } = ids.size
    ? await supabase.from("profiles").select("id, full_name, email").in("id", [...ids])
    : { data: [] };
  const names = new Map<string, string>((people ?? []).map((p: { id: string; full_name: string; email: string }) => [p.id, p.full_name || p.email]));
  const { data: matched } = (dupes ?? []).length
    ? await supabase.from("expenses").select("id, reference").in("id", (dupes ?? []).map((d: { matched_expense_id: string }) => d.matched_expense_id))
    : { data: [] };
  return {
    row: row as ExpenseRow,
    record: rec as ExpenseRecord,
    documents: (docs ?? []) as DocumentRow[],
    steps: (steps ?? []) as ApprovalStepRow[],
    decisions: (decisions ?? []) as DecisionRow[],
    comments: (comments ?? []) as Array<{ id: string; author_id: string; body: string; created_at: string }>,
    mileage: (mileage ?? null) as MileageDetails | null,
    duplicates: (dupes ?? []) as Array<{ id: string; matched_expense_id: string; reason: string; status: string; review_note: string | null }>,
    matchedRefs: new Map<string, string>((matched ?? []).map((m: { id: string; reference: string }) => [m.id, m.reference])),
    extraction: extraction as { id: string; result: Record<string, unknown> } | null,
    names,
  };
}
