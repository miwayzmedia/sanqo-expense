"use server";
// Language: TypeScript — budget Server Actions. upsert_budget re-checks budgets.manage, the
// Budgets module, a writable workspace and that the scope belongs to the organisation.
// Amounts are entered in base-currency major units and converted to integer minor units here.
import { callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { requireOrgSession } from "@/lib/auth/session";
import { parseDateInput } from "@/lib/dates";
import { parseMoneyToMinor } from "@/lib/money";

const SCOPES = ["organisation", "department", "cost_centre", "project", "category"] as const;
const ACTIONS = ["warn", "block", "extra_approval"] as const;

export async function saveBudget(_p: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requireOrgSession();
  // The base currency comes from the server-side session, never from the form
  const currency = session.org.settings.base_currency;
  const fail = (error: string): ActionState => ({ ok: false, error, at: Date.now() });

  const id = str(fd, "id");
  if (id && !UUID_RE.test(id)) return fail("Budget not found");
  const name = str(fd, "name");
  if (!name || name.length > 120) return fail("Give the budget a name (up to 120 characters)");
  const scope = str(fd, "scope_type") as (typeof SCOPES)[number];
  if (!SCOPES.includes(scope)) return fail("Choose what the budget covers");
  const scopeId = scope === "organisation" ? null : str(fd, "scope_id");
  if (scope !== "organisation" && !UUID_RE.test(scopeId ?? "")) return fail("Choose what the budget covers");
  const start = parseDateInput(str(fd, "period_start"));
  const end = parseDateInput(str(fd, "period_end"));
  if (!start || !end) return fail("Enter the start and end dates");
  if (end < start) return fail("The end date must be on or after the start date");

  let amount: number | null;
  try {
    amount = parseMoneyToMinor(str(fd, "amount"), currency);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Enter a valid amount");
  }
  if (amount === null || amount <= 0) return fail("Enter a budget amount greater than zero");

  const threshold = Number(str(fd, "alert_threshold_pct") || "80");
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100) return fail("The alert threshold must be a whole number from 1 to 100");
  const action = str(fd, "over_budget_action") as (typeof ACTIONS)[number];
  if (!ACTIONS.includes(action)) return fail("Choose what happens when the budget is exceeded");
  const owner = str(fd, "owner_user_id");
  if (owner && !UUID_RE.test(owner)) return fail("Unknown budget owner");

  return callRpc("upsert_budget", {
    p_id: id || null,
    p: {
      name, scope_type: scope, scope_id: scopeId, period_start: start, period_end: end, amount_minor: amount,
      alert_threshold_pct: threshold, over_budget_action: action, owner_user_id: owner || null, is_active: fd.get("is_active") === "on",
    },
  }, { revalidate: ["/budgets"], success: id ? "Budget updated" : "Budget created" });
}
