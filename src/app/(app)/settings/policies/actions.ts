"use server";
// Language: TypeScript — Server Actions for expense policies. The form is validated with zod;
// amounts are entered in the company's base currency (major units) and converted to minor
// units here. public.upsert_policy re-checks policies.manage, the expense_policies module and
// the writable state, and enforces that each rule type has the value it needs.
import { z } from "zod";
import { bool, callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { parseMoneyToMinor } from "@/lib/money";

const PATH = "/settings/policies";
const fail = (error: string): ActionState => ({ ok: false, error, at: Date.now() });

const RULE_TYPES = ["max_amount", "receipt_required_over", "max_age_days", "justification_required_over", "category_blocked"] as const;
const AMOUNT_RULES = new Set<string>(["max_amount", "receipt_required_over", "justification_required_over"]);

const schema = z.object({
  id: z.union([z.literal(""), z.string().regex(UUID_RE, "Invalid policy")]),
  name: z.string().min(1, "Enter a policy name").max(120, "Policy name is too long (120 characters)"),
  description: z.string().max(1000, "Description is too long (1000 characters)"),
  rule_type: z.enum(RULE_TYPES, { message: "Choose a rule type" }),
  category_id: z.union([z.literal(""), z.string().regex(UUID_RE, "Choose a category from the list")]),
  expense_type: z.enum(["", "standard", "mileage"], { message: "Choose which expenses the rule applies to" }),
  severity: z.enum(["warn", "block"], { message: "Choose what happens when the rule is broken" }),
  amount: z.string().max(20, "Amount is too large"),
  days: z.string(),
}).superRefine((v, ctx) => {
  // Each rule type needs exactly one kind of value (mirrors the table's check constraint).
  if (v.rule_type === "max_age_days" && !/^\d{1,4}$/.test(v.days)) {
    ctx.addIssue({ code: "custom", message: "Enter the number of days (1–3650)" });
  } else if (v.rule_type === "max_age_days" && (Number(v.days) < 1 || Number(v.days) > 3650)) {
    ctx.addIssue({ code: "custom", message: "Enter the number of days (1–3650)" });
  }
  if (AMOUNT_RULES.has(v.rule_type) && v.amount === "") ctx.addIssue({ code: "custom", message: "Enter the amount" });
  if (v.rule_type === "category_blocked" && !v.category_id) ctx.addIssue({ code: "custom", message: "Choose the category to restrict" });
});

export async function savePolicy(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requirePermission("policies.manage");
  const currency = session.org.settings.base_currency;
  const parsed = schema.safeParse({
    id: str(fd, "id"), name: str(fd, "name"), description: str(fd, "description"), rule_type: str(fd, "rule_type"),
    category_id: str(fd, "category_id"), expense_type: str(fd, "expense_type"), severity: str(fd, "severity"),
    amount: str(fd, "amount"), days: str(fd, "days"),
  });
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Please check the form");
  const v = parsed.data;

  // Only the value relevant to the rule type is sent; the others are cleared.
  let thresholdMinor: number | null = null;
  if (AMOUNT_RULES.has(v.rule_type)) {
    try {
      thresholdMinor = parseMoneyToMinor(v.amount, currency);
    } catch (e) {
      return fail(`Amount: ${(e as Error).message}`);
    }
    if (thresholdMinor === null || thresholdMinor < 0) return fail("Enter an amount of zero or more");
  }

  return callRpc("upsert_policy", {
    p_id: v.id || null,
    p: {
      name: v.name, description: v.description, rule_type: v.rule_type, category_id: v.category_id, expense_type: v.expense_type,
      threshold_minor: thresholdMinor === null ? "" : String(thresholdMinor),
      threshold_days: v.rule_type === "max_age_days" ? v.days : "",
      severity: v.severity,
      is_active: v.id ? bool(fd, "is_active") : true,
    },
  }, { revalidate: [PATH], success: v.id ? "Policy updated" : "Policy created" });
}

/** Switch a policy on or off. Current values are re-read under RLS because the function overwrites every field. */
export async function setPolicyActive(id: string, active: boolean): Promise<ActionState> {
  await requirePermission("policies.manage");
  if (!UUID_RE.test(id)) return fail("Invalid policy");
  const supabase = await createClient();
  const { data } = await supabase.from("expense_policies")
    .select("name, description, rule_type, category_id, expense_type, threshold_minor, threshold_days, severity").eq("id", id).maybeSingle();
  if (!data) return fail("Policy not found");
  return callRpc("upsert_policy", {
    p_id: id,
    p: {
      name: data.name, description: data.description ?? "", rule_type: data.rule_type, category_id: data.category_id ?? "",
      expense_type: data.expense_type ?? "", threshold_minor: data.threshold_minor === null ? "" : String(data.threshold_minor),
      threshold_days: data.threshold_days === null ? "" : String(data.threshold_days), severity: data.severity, is_active: active,
    },
  }, { revalidate: [PATH], success: active ? "Policy switched on" : "Policy switched off" });
}
