"use server";
// Language: TypeScript — Subscription & Renewal Manager Server Actions. Inputs are validated with
// zod; amounts become integer minor units of the chosen currency here. Every database function
// re-checks subscriptions.manage (with MFA), the feature, a writable workspace and the record.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { callRpc, UUID_RE, type ActionState } from "@/lib/actions";
import { createClient } from "@/lib/supabase/server";
import { friendlyError } from "@/lib/errors";
import { parseMoneyToMinor } from "@/lib/money";
import { parseDateInput } from "@/lib/dates";

const uuidOrEmpty = z.union([z.literal(""), z.string().regex(UUID_RE, "Invalid selection")]);
const dateOrEmpty = z.string().max(10).refine((v) => v === "" || parseDateInput(v) !== null, "Enter valid dates");
// Card numbers (13+ digits, with optional spaces or dashes) and security codes are never stored.
const CARD_RE = /\d([ -]?\d){11,}/;

const schema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(160, "The name can be up to 160 characters"),
  supplier_name: z.string().trim().min(1, "Enter the supplier").max(200, "The supplier name can be up to 200 characters"),
  description: z.string().trim().max(2000, "The description can be up to 2,000 characters"),
  category_id: uuidOrEmpty,
  currency: z.string().regex(/^[A-Z]{3}$/, "Choose a currency"),
  amount: z.string().min(1, "Enter the amount").max(24),
  billing_frequency: z.enum(["weekly", "monthly", "quarterly", "semi_annual", "annual", "custom"]),
  interval_unit: z.enum(["day", "week", "month", "year"]),
  interval_count: z.coerce.number().int().min(1, "Every 1 or more").max(60, "Up to 60"),
  start_date: dateOrEmpty,
  next_payment_date: z.string().refine((v) => parseDateInput(v) !== null, "Enter the next payment date"),
  renewal_date: dateOrEmpty,
  renewal_term_months: z.union([z.literal(""), z.coerce.number().int().min(1).max(120)]),
  contract_end_date: dateOrEmpty,
  notice_period_days: z.coerce.number().int().min(0, "Notice must be 0 or more days").max(730, "Notice can be up to 730 days"),
  auto_renew: z.boolean(),
  owner_user_id: uuidOrEmpty,
  department_id: uuidOrEmpty,
  cost_centre_id: uuidOrEmpty,
  budget_id: uuidOrEmpty,
  payment_method_note: z.string().trim().max(120, "Keep the payment note short (120 characters)")
    .refine((v) => !CARD_RE.test(v) && !/(cvv|cvc|security code|expiry)/i.test(v), "Never enter card numbers, expiry dates or security codes"),
  notes: z.string().trim().max(4000, "Notes can be up to 4,000 characters"),
  status: z.enum(["active", "trial"]),
  trial_ends_on: dateOrEmpty,
  reminder_days: z.string().max(60).refine((v) => v.trim() === "" || /^\s*\d{1,3}(\s*,\s*\d{1,3}){0,9}\s*$/.test(v), "Reminder days: up to 10 numbers, e.g. 60, 30, 7"),
  price_change_reason: z.string().trim().max(500),
});
export type SubscriptionInput = z.input<typeof schema>;

export async function saveSubscription(id: string | null, input: SubscriptionInput): Promise<ActionState<{ id: string }>> {
  if (id && !UUID_RE.test(id)) return { ok: false, error: "Invalid subscription", at: Date.now() };
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  const v = parsed.data;
  let amount: number | null;
  try { amount = parseMoneyToMinor(v.amount, v.currency); } catch (e) { return { ok: false, error: (e as Error).message, at: Date.now() }; }
  if (!amount || amount <= 0) return { ok: false, error: "The amount must be more than zero", at: Date.now() };
  const days = v.reminder_days.trim() ? v.reminder_days.split(",").map((x) => Number(x.trim())) : [];
  if (days.some((d) => d > 365)) return { ok: false, error: "Reminder days must be between 0 and 365", at: Date.now() };
  const d = (x: string) => (x ? parseDateInput(x) : null);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("upsert_vendor_subscription", {
    p_id: id,
    p: {
      name: v.name, supplier_name: v.supplier_name, description: v.description, category_id: v.category_id || null,
      currency: v.currency, amount_minor: amount, billing_frequency: v.billing_frequency, interval_unit: v.interval_unit,
      interval_count: v.interval_count, start_date: d(v.start_date), next_payment_date: d(v.next_payment_date),
      renewal_date: d(v.renewal_date), renewal_term_months: v.renewal_term_months === "" ? null : v.renewal_term_months,
      contract_end_date: d(v.contract_end_date), notice_period_days: v.notice_period_days, auto_renew: v.auto_renew,
      owner_user_id: v.owner_user_id || null, department_id: v.department_id || null, cost_centre_id: v.cost_centre_id || null,
      budget_id: v.budget_id || null, payment_method_note: v.payment_method_note, notes: v.notes, status: v.status,
      trial_ends_on: d(v.trial_ends_on), reminder_days: days, price_change_reason: v.price_change_reason || null,
    },
  });
  if (error) return { ok: false, error: friendlyError(error), at: Date.now() };
  revalidatePath("/subscriptions", "layout");
  redirect(`/subscriptions/${data as string}?saved=1`);
}

const statusSchema = z.object({
  id: z.string().regex(UUID_RE),
  status: z.enum(["active", "trial", "pending_cancellation", "cancelled", "paused"]),
  effective_date: dateOrEmpty,
  notice_date: dateOrEmpty,
  supplier_confirmed: z.boolean(),
  supplier_reference: z.string().trim().max(120),
  reason: z.string().trim().max(500),
});

export async function changeSubscriptionStatus(input: z.input<typeof statusSchema>): Promise<ActionState> {
  const p = statusSchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Please check the details" };
  const v = p.data;
  return callRpc("set_vendor_subscription_status", {
    p_id: v.id, p_status: v.status,
    p: { effective_date: v.effective_date ? parseDateInput(v.effective_date) : null, notice_date: v.notice_date ? parseDateInput(v.notice_date) : null,
         supplier_confirmed: v.supplier_confirmed, supplier_reference: v.supplier_reference, reason: v.reason },
  }, { revalidate: [`/subscriptions/${v.id}`, "/subscriptions"], success: "Status updated" });
}

export async function recordPriceChange(id: string, input: { amount: string; currency: string; effective_date: string; reason: string }): Promise<ActionState> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid subscription" };
  if (!/^[A-Z]{3}$/.test(input.currency)) return { ok: false, error: "Choose a currency" };
  let amount: number | null;
  try { amount = parseMoneyToMinor(input.amount, input.currency); } catch (e) { return { ok: false, error: (e as Error).message }; }
  if (!amount || amount <= 0) return { ok: false, error: "Enter the new amount" };
  const eff = input.effective_date ? parseDateInput(input.effective_date) : null;
  if (input.effective_date && !eff) return { ok: false, error: "Enter a valid date" };
  return callRpc("record_vendor_price_change", { p_id: id, p_amount_minor: amount, p_currency: input.currency, p_effective_date: eff,
    p_reason: input.reason.slice(0, 500) }, { revalidate: [`/subscriptions/${id}`, "/subscriptions"], success: "Price change recorded" });
}

export async function linkExpenseToSubscription(expenseId: string, subscriptionId: string | null): Promise<ActionState> {
  if (!UUID_RE.test(expenseId) || (subscriptionId && !UUID_RE.test(subscriptionId))) return { ok: false, error: "Invalid selection" };
  return callRpc("link_expense_to_subscription", { p_expense_id: expenseId, p_subscription_id: subscriptionId },
    { revalidate: [`/expenses/${expenseId}`, "/subscriptions"], success: subscriptionId ? "Recorded as a subscription payment" : "Link removed" });
}

export async function linkExpenseByReference(subscriptionId: string, reference: string): Promise<ActionState> {
  if (!UUID_RE.test(subscriptionId)) return { ok: false, error: "Invalid subscription" };
  const ref = reference.trim().toUpperCase().slice(0, 40);
  if (!/^[A-Z0-9-]{3,40}$/.test(ref)) return { ok: false, error: "Enter an expense reference such as EXP-000123" };
  const supabase = await createClient();
  const { data: e } = await supabase.from("expenses").select("id").eq("reference", ref).maybeSingle();
  if (!e) return { ok: false, error: "No expense with that reference that you can see" };
  return callRpc("link_expense_to_subscription", { p_expense_id: (e as { id: string }).id, p_subscription_id: subscriptionId },
    { revalidate: [`/subscriptions/${subscriptionId}`], success: "Payment recorded against this subscription" });
}

export async function dismissDuplicate(a: string, b: string, note: string): Promise<ActionState> {
  if (!UUID_RE.test(a) || !UUID_RE.test(b)) return { ok: false, error: "Invalid selection" };
  return callRpc("review_subscription_duplicate", { p_a: a, p_b: b, p_note: note.slice(0, 500) },
    { revalidate: ["/subscriptions/insights", "/subscriptions"], success: "Marked as not a duplicate" });
}
