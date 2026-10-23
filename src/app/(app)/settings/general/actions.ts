"use server";
// Language: TypeScript — Server Action for company settings. Validates the form with zod, then
// calls public.update_organisation_settings(p jsonb) as the signed-in user (the database
// re-checks the permission, the writable state and every value).
import { z } from "zod";
import { bool, callRpc, str, type ActionState } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { parseMoneyToMinor } from "@/lib/money";

const int = (min: number, max: number, message: string) =>
  z.string().regex(/^\d{1,5}$/, message).transform(Number).pipe(z.number().int().min(min, message).max(max, message));

const schema = z.object({
  name: z.string().min(2, "Enter the company name (2–200 characters)").max(200, "Enter the company name (2–200 characters)"),
  industry: z.string().max(60, "Industry is too long"),
  country_code: z.string().regex(/^[A-Z]{2}$/, "Choose a country"),
  base_currency: z.string().regex(/^[A-Z]{3}$/, "Choose a base currency"),
  timezone: z.string().min(3, "Choose a time zone").max(64, "Choose a time zone"),
  locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, "Choose a language and region"),
  financial_year_start_month: int(1, 12, "Choose the month your financial year starts"),
  financial_year_start_day: int(1, 28, "The financial year must start on day 1–28"),
  expense_reference_prefix: z.string().regex(/^[A-Z0-9-]{1,12}$/, "Use 1–12 capital letters, digits or hyphens for the prefix"),
  max_upload_mb: int(1, 50, "Maximum upload size must be 1–50 MB"),
  duplicate_date_window_days: int(0, 30, "Duplicate date window must be 0–30 days"),
  submission_window_days: z.union([z.literal(""), int(1, 3650, "Submission window must be 1–3650 days, or blank for no limit")]),
  mileage_unit: z.enum(["mile", "km"], { message: "Choose miles or kilometres" }),
  receipt_required_over: z.string().max(20, "Amount is too large"),
});

export async function updateSettings(_prev: ActionState, fd: FormData): Promise<ActionState> {
  // Fail fast in the UI; PostgreSQL enforces the same permission independently.
  const session = await requirePermission("org.manage_settings");
  const current = session.org.settings;

  const parsed = schema.safeParse({
    name: str(fd, "name"),
    industry: str(fd, "industry"),
    country_code: str(fd, "country_code").toUpperCase(),
    base_currency: str(fd, "base_currency").toUpperCase(),
    timezone: str(fd, "timezone"),
    locale: str(fd, "locale"),
    financial_year_start_month: str(fd, "financial_year_start_month"),
    financial_year_start_day: str(fd, "financial_year_start_day"),
    expense_reference_prefix: str(fd, "expense_reference_prefix").toUpperCase(),
    max_upload_mb: str(fd, "max_upload_mb"),
    duplicate_date_window_days: str(fd, "duplicate_date_window_days"),
    submission_window_days: str(fd, "submission_window_days"),
    mileage_unit: str(fd, "mileage_unit"),
    receipt_required_over: str(fd, "receipt_required_over"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  const v = parsed.data;

  // The receipt threshold is entered in the (possibly new) base currency and stored in minor units.
  let receiptMinor: number;
  try {
    receiptMinor = parseMoneyToMinor(v.receipt_required_over || "0", v.base_currency) ?? 0;
  } catch (e) {
    return { ok: false, error: `Receipt threshold: ${(e as Error).message}`, at: Date.now() };
  }
  if (receiptMinor < 0) return { ok: false, error: "The receipt threshold cannot be negative", at: Date.now() };

  const payload: Record<string, unknown> = {
    name: v.name,
    industry: v.industry,
    country_code: v.country_code,
    timezone: v.timezone,
    locale: v.locale,
    financial_year_start_month: v.financial_year_start_month,
    financial_year_start_day: v.financial_year_start_day,
    expense_reference_prefix: v.expense_reference_prefix,
    max_upload_mb: v.max_upload_mb,
    receipt_required_over_minor: receiptMinor,
    duplicate_date_window_days: v.duplicate_date_window_days,
    // Blank = no limit. The function treats an empty string as null when the key is present.
    submission_window_days: v.submission_window_days === "" ? "" : v.submission_window_days,
    allow_employee_fx_rates: bool(fd, "allow_employee_fx_rates"),
    mileage_unit: v.mileage_unit,
  };
  // Only send keys that need special checks when they actually change: the database refuses
  // to switch MFA off without aal2 (even when unchanged), and re-checks base currency changes.
  const mfa = bool(fd, "mfa_required_for_privileged");
  if (mfa !== current.mfa_required_for_privileged) payload.mfa_required_for_privileged = mfa;
  if (v.base_currency !== current.base_currency) payload.base_currency = v.base_currency;

  return callRpc("update_organisation_settings", { p: payload }, {
    revalidate: ["/settings/general", "/settings"],
    success: "Company settings saved",
  });
}
