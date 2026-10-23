"use server";
// Language: TypeScript — spending request Server Actions. Input is validated with zod and
// amounts are converted to integer minor units of the chosen currency here; every database
// function re-authorises the caller (ownership, approver eligibility, delegation, MFA,
// feature, writable workspace) and enforces the state machine.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { callRpc, UUID_RE, type ActionState } from "@/lib/actions";
import { createClient } from "@/lib/supabase/server";
import { friendlyError } from "@/lib/errors";
import { parseMoneyToMinor } from "@/lib/money";
import { parseDateInput } from "@/lib/dates";

const uuidOrEmpty = z.union([z.literal(""), z.string().regex(UUID_RE, "Invalid selection")]);

const requestSchema = z.object({
  title: z.string().trim().max(160, "The title can be up to 160 characters"),
  justification: z.string().trim().max(4000, "The business reason can be up to 4,000 characters"),
  notes: z.string().trim().max(2000, "Notes can be up to 2,000 characters"),
  currency: z.string().regex(/^[A-Z]{3}$/, "Choose a currency"),
  amount: z.string().max(24, "Amount is too large"),
  category_id: uuidOrEmpty,
  department_id: uuidOrEmpty,
  cost_centre_id: uuidOrEmpty,
  project_id: uuidOrEmpty,
  expected_date: z.string().max(10),
  merchant_name: z.string().trim().max(200, "Supplier name can be up to 200 characters"),
  priority: z.enum(["low", "normal", "high", "urgent"]),
});
export type RequestInput = z.input<typeof requestSchema>;

function toPayload(v: z.output<typeof requestSchema>) {
  const amount = parseMoneyToMinor(v.amount, v.currency);
  if (amount !== null && amount <= 0) throw new Error("The amount must be more than zero");
  const date = v.expected_date ? parseDateInput(v.expected_date) : null;
  if (v.expected_date && !date) throw new Error("Enter a valid date");
  return {
    title: v.title, justification: v.justification, notes: v.notes, currency: v.currency, amount_minor: amount,
    category_id: v.category_id || null, department_id: v.department_id || null, cost_centre_id: v.cost_centre_id || null,
    project_id: v.project_id || null, expected_date: date, merchant_name: v.merchant_name, priority: v.priority,
  };
}

export async function saveSpendRequest(id: string | null, input: RequestInput, submit = false): Promise<ActionState<{ id: string }>> {
  if (id && !UUID_RE.test(id)) return { ok: false, error: "Invalid request", at: Date.now() };
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  let payload;
  try { payload = toPayload(parsed.data); } catch (e) { return { ok: false, error: (e as Error).message, at: Date.now() }; }
  const supabase = await createClient();
  const { data: savedId, error } = await supabase.rpc("save_spend_request", { p_id: id, p: payload });
  if (error) return { ok: false, error: friendlyError(error), at: Date.now() };
  const rid = savedId as string;
  revalidatePath("/spending-requests");
  if (submit) {
    const { error: subErr } = await supabase.rpc("submit_spend_request", { p_id: rid });
    if (subErr) return { ok: false, error: friendlyError(subErr), data: { id: rid }, at: Date.now() };
    revalidatePath(`/spending-requests/${rid}`);
    redirect(`/spending-requests/${rid}?submitted=1`);
  }
  return { ok: true, data: { id: rid }, message: "Draft saved", at: Date.now() };
}

export async function withdrawSpendRequest(id: string, reason: string): Promise<ActionState> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid request" };
  return callRpc("withdraw_spend_request", { p_id: id, p_reason: reason.slice(0, 1000) },
    { revalidate: [`/spending-requests/${id}`, "/spending-requests"], success: "Request withdrawn" });
}

export async function endSpendRequest(id: string, reason: string): Promise<ActionState> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid request" };
  return callRpc("end_spend_request", { p_id: id, p_reason: reason.slice(0, 1000) },
    { revalidate: [`/spending-requests/${id}`, "/spending-requests", "/budgets"], success: "Approval ended; the rest is no longer reserved" });
}

const decisionSchema = z.object({
  id: z.string().regex(UUID_RE),
  decision: z.enum(["approved", "rejected", "changes_requested"]),
  comment: z.string().max(2000).optional().default(""),
});

export async function decideSpendRequest(input: { id: string; decision: string; comment?: string }): Promise<ActionState> {
  const p = decisionSchema.safeParse(input);
  if (!p.success) return { ok: false, error: "Invalid decision" };
  const labels = { approved: "Approved", rejected: "Rejected", changes_requested: "Returned to the requester" } as const;
  return callRpc("decide_spend_request", { p_id: p.data.id, p_decision: p.data.decision, p_comment: p.data.comment || null },
    { revalidate: [`/spending-requests/${p.data.id}`, "/spending-requests", "/approvals", "/budgets"], success: labels[p.data.decision] });
}

export async function commentOnSpendRequest(id: string, body: string): Promise<ActionState> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid request" };
  return callRpc("add_spend_request_comment", { p_id: id, p_body: body },
    { revalidate: [`/spending-requests/${id}`], success: "Comment added" });
}

/** Start an expense pre-filled from an approved request and open it in the normal expense editor. */
export async function createExpenseFromRequest(id: string): Promise<ActionState> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid request" };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_expense_from_request", { p_id: id });
  if (error) return { ok: false, error: friendlyError(error) };
  revalidatePath(`/spending-requests/${id}`);
  redirect(`/expenses/${data as string}/edit?from_request=1`);
}

export async function unlinkExpenseFromRequest(expenseId: string): Promise<ActionState> {
  if (!UUID_RE.test(expenseId)) return { ok: false, error: "Invalid expense" };
  return callRpc("link_expense_to_request", { p_expense_id: expenseId, p_request_id: null },
    { revalidate: [`/expenses/${expenseId}/edit`, `/expenses/${expenseId}`], success: "No longer linked; it will go through normal approval" });
}
