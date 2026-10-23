"use server";
// Language: TypeScript — Server Action to record a company exchange rate. The rate is validated
// as a decimal string (up to 12 decimal places) and sent to PostgreSQL as a string so it is
// parsed exactly as numeric — never via a JavaScript float. public.add_exchange_rate re-checks
// fx.manage_rates, the multi_currency module, the writable state and that the date is not in the
// future (in the company's time zone). Recording the same pair and date again replaces the rate.
import { z } from "zod";
import { callRpc, str, type ActionState } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { todayIn } from "@/lib/dates";

const PATH = "/settings/currency";
const MAX_RATE = 1_000_000;

/** Positive decimal string with up to 7 integer digits and 12 decimal places, at most 1,000,000. */
function rateIssue(rate: string): string | null {
  const m = /^(\d{1,7})(?:\.(\d{1,12}))?$/.exec(rate);
  if (!m) return "Enter the rate as a number with up to 12 decimal places, e.g. 0.8571";
  const [, int, frac = ""] = m;
  if (!/[1-9]/.test(int + frac)) return "The rate must be more than zero";
  // Integer part is at most 7 digits, so Number() is exact here.
  if (Number(int) > MAX_RATE || (Number(int) === MAX_RATE && /[1-9]/.test(frac))) return "The rate must be at most 1,000,000";
  return null;
}

const schema = z.object({
  from: z.string().regex(/^[A-Z]{3}$/, "Choose the currency you are converting from"),
  to: z.string().regex(/^[A-Z]{3}$/, "Choose the currency you are converting to"),
  rate: z.string().superRefine((r, ctx) => { const issue = rateIssue(r); if (issue) ctx.addIssue({ code: "custom", message: issue }); }),
  rate_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date the rate applies to"),
}).refine((v) => v.from !== v.to, "Choose two different currencies");

export async function addExchangeRate(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requirePermission("fx.manage_rates");
  const parsed = schema.safeParse({
    from: str(fd, "from").toUpperCase(), to: str(fd, "to").toUpperCase(),
    // Accept "1,234.5" as typed; thousands separators are removed.
    rate: str(fd, "rate").replace(/[,\s]/g, ""), rate_date: str(fd, "rate_date"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  const v = parsed.data;
  // Friendly early check; the database applies the same rule using the company's time zone.
  if (v.rate_date > todayIn(session.org.settings.timezone)) {
    return { ok: false, error: "The rate date cannot be in the future", at: Date.now() };
  }
  return callRpc("add_exchange_rate", { p_from: v.from, p_to: v.to, p_rate: v.rate, p_rate_date: v.rate_date }, {
    revalidate: [PATH],
    success: `Rate saved: 1 ${v.from} = ${v.rate} ${v.to} on ${v.rate_date.split("-").reverse().join("/")}`,
  });
}
