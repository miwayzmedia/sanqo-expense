"use server";
// Language: TypeScript — reimbursement batch Server Actions. Each one calls a SECURITY DEFINER
// database function as the signed-in user; PostgreSQL authorises it (reimbursements.manage,
// writable workspace, module state, batch status, and "no batching your own expenses").
// Sanqo never moves money: "paid" only records Finance's confirmation of a payment made elsewhere.
import { redirect } from "next/navigation";
import { callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { parseDateInput } from "@/lib/dates";

const PATHS = (batchId?: string) => ["/reimbursements", ...(batchId ? [`/reimbursements/${batchId}`] : []), "/dashboard"];

/** Create a payment batch from the selected approved, unpaid expenses, then open it. */
export async function createBatch(_p: ActionState, fd: FormData): Promise<ActionState> {
  // Only well-formed, de-duplicated ids are sent; the database re-checks every expense
  const ids = [...new Set(fd.getAll("expense_id").filter((v): v is string => typeof v === "string" && UUID_RE.test(v)))];
  if (ids.length === 0) return { ok: false, error: "Choose at least one expense", at: Date.now() };
  if (ids.length > 500) return { ok: false, error: "A batch can contain up to 500 expenses", at: Date.now() };
  const notes = str(fd, "notes").slice(0, 1000);
  const r = await callRpc<string>("create_reimbursement_batch", { p_expense_ids: ids, p_notes: notes || null }, { revalidate: PATHS() });
  if (!r.ok || typeof r.data !== "string") return r;
  redirect(`/reimbursements/${r.data}?created=1`);
}

/** Take one expense out of an open batch (it returns to the reimbursement queue). */
export async function removeItem(batchId: string, expenseId: string): Promise<ActionState> {
  if (!UUID_RE.test(batchId) || !UUID_RE.test(expenseId)) return { ok: false, error: "Not found", at: Date.now() };
  return callRpc("remove_batch_item", { p_batch_id: batchId, p_expense_id: expenseId },
    { revalidate: PATHS(batchId), success: "Expense removed from the batch" });
}

/** Record that Finance paid the batch from the company bank account outside Sanqo. */
export async function recordPaid(_p: ActionState, fd: FormData): Promise<ActionState> {
  const batchId = str(fd, "batch_id");
  if (!UUID_RE.test(batchId)) return { ok: false, error: "Not found", at: Date.now() };
  if (fd.get("confirm") !== "on") {
    return { ok: false, error: "Tick the box to confirm the payment was made outside Sanqo", at: Date.now() };
  }
  const paidOn = parseDateInput(str(fd, "paid_on"));
  if (!paidOn) return { ok: false, error: "Enter the date the payment was made", at: Date.now() };
  const reference = str(fd, "payment_reference");
  if (reference.length < 2) return { ok: false, error: "Enter the bank or payment reference", at: Date.now() };
  // The database rejects future dates using the organisation's own time zone
  return callRpc("mark_batch_paid", {
    p_batch_id: batchId, p_paid_on: paidOn, p_method: str(fd, "payment_method").slice(0, 60) || null,
    p_reference: reference.slice(0, 120),
  }, { revalidate: PATHS(batchId), success: "Payment recorded. Employees have been notified." });
}

/** Cancel an open batch; its expenses return to the queue. */
export async function cancelBatch(_p: ActionState, fd: FormData): Promise<ActionState> {
  const batchId = str(fd, "batch_id");
  if (!UUID_RE.test(batchId)) return { ok: false, error: "Not found", at: Date.now() };
  const reason = str(fd, "reason");
  if (reason.length < 3) return { ok: false, error: "Please give a reason", at: Date.now() };
  return callRpc("cancel_batch", { p_batch_id: batchId, p_reason: reason.slice(0, 500) },
    { revalidate: PATHS(batchId), success: "Batch cancelled. Its expenses are back in the queue." });
}
