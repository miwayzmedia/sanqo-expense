"use server";
// Language: TypeScript — expense Server Actions. Each calls a database function as the user.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import { friendlyError } from "@/lib/errors";
import { callRpc, type ActionState, UUID_RE } from "@/lib/actions";
import { expensePayloadSchema, toDbPayload } from "@/lib/validation/expense";
import type { ReviewFlag } from "@/lib/types";

export async function createDraft(formData: FormData): Promise<void> {
  const type = formData.get("type") === "mileage" ? "mileage" : "standard";
  const supabase = await createClient();
  if (type === "mileage") redirect("/expenses/new/mileage");
  const { data, error } = await supabase.rpc("save_expense_draft", { p_expense_id: null, p_data: { expense_type: type } });
  if (error) redirect(`/expenses/new?error=${encodeURIComponent(friendlyError(error))}`);
  redirect(`/expenses/${data as string}/edit`);
}

export type SaveResult = ActionState<{ id: string; flags: ReviewFlag[]; base_amount_minor: number | null; fx_rate: string | null; fx_source: string | null; amount_minor: number | null }>;

async function save(id: string | null, payload: unknown, type: "standard" | "mileage"): Promise<SaveResult> {
  const parsed = expensePayloadSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  const supabase = await createClient();
  const data = toDbPayload(parsed.data);
  if (!id) data.expense_type = type;
  const { data: savedId, error } = await supabase.rpc("save_expense_draft", { p_expense_id: id, p_data: data });
  if (error) return { ok: false, error: friendlyError(error), at: Date.now() };
  const { data: row } = await supabase.from("expenses").select("id, flags, base_amount_minor, fx_rate, fx_source, amount_minor")
    .eq("id", savedId as string).single();
  revalidatePath("/expenses");
  return { ok: true, data: row as SaveResult["data"], message: "Draft saved", at: Date.now() };
}

export async function saveExpense(id: string | null, payload: unknown, type: "standard" | "mileage" = "standard"): Promise<SaveResult> {
  if (id && !UUID_RE.test(id)) return { ok: false, error: "Invalid expense" };
  return save(id, payload, type);
}

export async function submitExpense(id: string, payload: unknown, confirmed: boolean): Promise<SaveResult> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid expense" };
  const saved = await save(id, payload, "standard");
  if (!saved.ok) return saved;
  const supabase = await createClient();
  const { error } = await supabase.rpc("submit_expense", { p_expense_id: id, p_confirmed: confirmed });
  if (error) return { ...saved, ok: false, error: friendlyError(error), message: undefined, at: Date.now() };
  revalidatePath("/expenses");
  revalidatePath("/dashboard");
  redirect(`/expenses/${id}?submitted=1`);
}

export async function discardDraft(id: string): Promise<ActionState> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid expense" };
  const r = await callRpc("archive_draft", { p_expense_id: id }, { revalidate: ["/expenses"] });
  if (!r.ok) return r;
  redirect("/expenses?discarded=1");
}

export async function withdrawExpense(id: string): Promise<ActionState> {
  return callRpc("withdraw_expense", { p_expense_id: id }, { revalidate: [`/expenses/${id}`, "/expenses"], success: "Withdrawn. You can edit and resubmit it." });
}

const decisionSchema = z.object({
  id: z.string().uuid(),
  decision: z.enum(["approved", "rejected", "changes_requested"]),
  comment: z.string().max(2000).optional().default(""),
});

export async function decideExpense(input: { id: string; decision: string; comment?: string }): Promise<ActionState> {
  const p = decisionSchema.safeParse(input);
  if (!p.success) return { ok: false, error: "Invalid decision" };
  const labels = { approved: "Approved", rejected: "Rejected", changes_requested: "Returned to the employee" } as const;
  return callRpc("decide_expense", { p_expense_id: p.data.id, p_decision: p.data.decision, p_comment: p.data.comment || null },
    { revalidate: [`/expenses/${p.data.id}`, "/approvals", "/dashboard"], success: labels[p.data.decision] });
}

export async function reopenExpense(id: string, reason: string): Promise<ActionState> {
  return callRpc("reopen_expense", { p_expense_id: id, p_reason: reason }, { revalidate: [`/expenses/${id}`], success: "Reopened for correction" });
}

export async function addComment(id: string, body: string): Promise<ActionState> {
  return callRpc("add_expense_comment", { p_expense_id: id, p_body: body }, { revalidate: [`/expenses/${id}`], success: "Comment added" });
}

export async function reviewDuplicate(flagId: string, expenseId: string, status: "confirmed_duplicate" | "not_duplicate", note: string): Promise<ActionState> {
  return callRpc("review_duplicate", { p_flag_id: flagId, p_status: status, p_note: note }, { revalidate: [`/expenses/${expenseId}`], success: "Review saved" });
}

export async function removeDraftDocument(documentId: string, expenseId: string): Promise<ActionState> {
  if (!UUID_RE.test(documentId)) return { ok: false, error: "Invalid document" };
  const supabase = await createClient();
  const { data: path, error } = await supabase.rpc("delete_draft_document", { p_document_id: documentId });
  if (error) return { ok: false, error: friendlyError(error) };
  // The database has authorised and recorded the removal; now delete the stored object.
  await createAdminClient().storage.from(RECEIPTS_BUCKET).remove([path as string]);
  revalidatePath(`/expenses/${expenseId}/edit`);
  return { ok: true, message: "File removed" };
}

export async function markExtractionApplied(extractionId: string): Promise<void> {
  if (!UUID_RE.test(extractionId)) return;
  const supabase = await createClient();
  await supabase.rpc("mark_extraction_applied", { p_extraction_id: extractionId });
}
