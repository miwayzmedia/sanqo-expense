"use server";
// Language: TypeScript — company rules for spending requests and renewal reminders. The database
// functions re-check org.manage_settings / spend_requests.manage / subscriptions.manage and limits.
import { z } from "zod";
import { callRpc, str, type ActionState } from "@/lib/actions";
import { requireOrgSession } from "@/lib/auth/session";
import { parseMoneyToMinor } from "@/lib/money";

const rules = z.object({
  validity_days: z.coerce.number().int().min(1, "Approval period: 1–365 days").max(365, "Approval period: 1–365 days"),
  tolerance_pct: z.coerce.number().int().min(0, "Tolerance: 0–50%").max(50, "Tolerance: 0–50%"),
  overspend_action: z.enum(["warn", "block"]),
});

export async function saveSpendRules(_p: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requireOrgSession();
  const parsed = rules.safeParse({ validity_days: str(fd, "validity_days"), tolerance_pct: str(fd, "tolerance_pct"), overspend_action: str(fd, "overspend_action") });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the values", at: Date.now() };
  let financeFrom: number | null;
  try { financeFrom = parseMoneyToMinor(str(fd, "finance_from"), session.org.settings.base_currency); }
  catch (e) { return { ok: false, error: (e as Error).message, at: Date.now() }; }
  if (financeFrom !== null && financeFrom < 0) return { ok: false, error: "The Finance threshold must be positive", at: Date.now() };
  return callRpc("update_spend_request_settings", { p: { ...parsed.data, finance_from_minor: financeFrom === null ? "" : String(financeFrom) } },
    { revalidate: ["/settings/spending"], success: "Spending request rules saved" });
}

export async function saveReminderDefaults(_p: ActionState, fd: FormData): Promise<ActionState> {
  const days = [...new Set(fd.getAll("days").map((d) => Number(d)).filter((d) => Number.isInteger(d)))];
  const custom = str(fd, "custom");
  if (custom) {
    if (!/^\d{1,3}(\s*,\s*\d{1,3})*$/.test(custom)) return { ok: false, error: "Extra days: numbers separated by commas, e.g. 90, 3", at: Date.now() };
    custom.split(",").forEach((x) => days.push(Number(x.trim())));
  }
  const unique = [...new Set(days)];
  if (unique.length < 1 || unique.length > 10) return { ok: false, error: "Choose between 1 and 10 reminder days", at: Date.now() };
  if (unique.some((d) => d < 0 || d > 365)) return { ok: false, error: "Each reminder must be 0 to 365 days before", at: Date.now() };
  return callRpc("update_subscription_reminder_defaults", { p_days: unique }, { revalidate: ["/settings/spending"], success: "Reminder timing saved" });
}
