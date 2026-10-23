"use server";
// Language: TypeScript — Server Action for approval workflows. The editor posts the workflow
// fields plus its steps as JSON; everything is validated with zod and amounts (base currency,
// major units) are converted to minor units here. public.upsert_workflow re-checks
// workflows.manage, the writable state, the advanced_approvals rule (only the default,
// single-step workflow without the module), role codes and "one active default workflow".
import { z } from "zod";
import { bool, callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { parseMoneyToMinor } from "@/lib/money";

const PATH = "/settings/workflows";
const fail = (error: string): ActionState => ({ ok: false, error, at: Date.now() });
const uuid = z.string().regex(UUID_RE, "Invalid selection");

const stepSchema = z.object({
  name: z.string().trim().max(80, "Step names can be up to 80 characters"),
  approver_type: z.enum(["manager", "role", "user", "cost_centre_owner"], { message: "Choose who approves each step" }),
  role_code: z.string(),
  approver_user_id: z.string(),
  required_approvals: z.number().int().min(1, "Each step needs 1–5 approvals").max(5, "Each step needs 1–5 approvals"),
}).superRefine((s, ctx) => {
  if (s.approver_type === "role" && !/^[a-z_]{2,64}$/.test(s.role_code)) ctx.addIssue({ code: "custom", message: "Choose a role for each “Role” step" });
  if (s.approver_type === "user" && !UUID_RE.test(s.approver_user_id)) ctx.addIssue({ code: "custom", message: "Choose a person for each “Specific person” step" });
  // Manager, person and cost centre owner steps resolve to one person, so they can only need one approval.
  if (s.approver_type !== "role" && s.required_approvals !== 1) ctx.addIssue({ code: "custom", message: "Only role steps can need more than one approval" });
});

const schema = z.object({
  id: z.union([z.literal(""), uuid]),
  name: z.string().min(1, "Enter a workflow name").max(120, "Workflow name is too long (120 characters)"),
  description: z.string().max(1000, "Description is too long (1000 characters)"),
  priority: z.string().regex(/^\d{1,5}$/, "Priority must be a whole number from 0 to 99999").transform(Number),
  expense_type: z.enum(["", "standard", "mileage"], { message: "Choose which expenses this workflow covers" }),
  category_ids: z.array(uuid).max(200),
  department_ids: z.array(uuid).max(200),
  min_amount: z.string().max(20, "Amount is too large"),
  max_amount: z.string().max(20, "Amount is too large"),
  steps: z.array(stepSchema).min(1, "Add at least one approval step").max(10, "A workflow can have up to 10 steps"),
});

export async function saveWorkflow(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requirePermission("workflows.manage");
  const currency = session.org.settings.base_currency;

  let steps: unknown;
  try {
    steps = JSON.parse(str(fd, "steps") || "[]");
  } catch {
    return fail("The approval steps could not be read. Please try again.");
  }
  const strings = (k: string) => [...new Set(fd.getAll(k).filter((v): v is string => typeof v === "string" && v !== ""))];
  const parsed = schema.safeParse({
    id: str(fd, "id"), name: str(fd, "name"), description: str(fd, "description"), priority: str(fd, "priority") || "100",
    expense_type: str(fd, "expense_type"), category_ids: strings("category_ids"), department_ids: strings("department_ids"),
    min_amount: str(fd, "min_amount"), max_amount: str(fd, "max_amount"), steps,
  });
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Please check the workflow");
  const v = parsed.data;
  const appliesTo = str(fd, "applies_to") === "spend_request" ? "spend_request" : "expense";
  const isDefault = appliesTo === "expense" && bool(fd, "is_default");

  // The default workflow is the fallback for everything, so it has no conditions and is always active.
  let minMinor: number | null = null;
  let maxMinor: number | null = null;
  if (!isDefault) {
    try {
      minMinor = parseMoneyToMinor(v.min_amount, currency);
      maxMinor = parseMoneyToMinor(v.max_amount, currency);
    } catch (e) {
      return fail(`Amount: ${(e as Error).message}`);
    }
    if ((minMinor !== null && minMinor < 0) || (maxMinor !== null && maxMinor <= 0)) return fail("Amounts must be positive");
    if (minMinor !== null && maxMinor !== null && maxMinor <= minMinor) return fail("The upper amount must be more than the lower amount");
  }

  return callRpc("upsert_workflow", {
    p_id: v.id || null,
    p: {
      name: v.name, description: v.description, priority: v.priority, is_default: isDefault, applies_to: appliesTo,
      is_active: isDefault ? true : bool(fd, "is_active"),
      min_amount_minor: minMinor === null ? "" : String(minMinor),
      max_amount_minor: maxMinor === null ? "" : String(maxMinor),
      category_ids: isDefault ? [] : v.category_ids,
      department_ids: isDefault ? [] : v.department_ids,
      expense_type: isDefault || appliesTo === "spend_request" ? "" : v.expense_type,
      steps: v.steps.map((s) => ({
        name: s.name, approver_type: s.approver_type,
        role_code: s.approver_type === "role" ? s.role_code : null,
        approver_user_id: s.approver_type === "user" ? s.approver_user_id : null,
        required_approvals: s.required_approvals,
      })),
    },
  }, { revalidate: [PATH], success: v.id ? "Workflow saved" : "Workflow created" });
}
