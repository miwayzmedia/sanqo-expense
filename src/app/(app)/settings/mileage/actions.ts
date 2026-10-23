"use server";
// Language: TypeScript — Server Action for mileage rates. Validated with zod; rates are entered
// in major units and converted to (possibly fractional) minor units with exact string maths.
// public.upsert_mileage_rate re-checks mileage.manage_rates, the mileage module and the writable
// state. For a rate already used by submitted claims the database silently keeps the price
// fields and only updates validity, status and notes — so after saving we re-read the rate and
// tell the user if their price change was not applied.
import { z } from "zod";
import { bool, callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { majorRateToMinor, normaliseDecimal } from "./rate-math";

const PATH = "/settings/mileage";
const fail = (error: string): ActionState => ({ ok: false, error, at: Date.now() });
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const schema = z.object({
  id: z.union([z.literal(""), z.string().regex(UUID_RE, "Invalid rate")]),
  name: z.string().min(1, "Enter a rate name").max(80, "Rate name is too long (80 characters)"),
  vehicle_type: z.enum(["car", "van", "motorcycle", "bicycle", "other"], { message: "Choose a vehicle type" }),
  unit: z.enum(["mile", "km"], { message: "Choose miles or kilometres" }),
  currency: z.string().regex(/^[A-Z]{3}$/, "Choose a currency"),
  rate: z.string().min(1, "Enter the rate"),
  threshold_units: z.union([z.literal(""), z.string().regex(/^\d{1,10}(\.\d{1,2})?$/, "Threshold: a distance with up to 2 decimal places")]),
  rate_after: z.string(),
  valid_from: z.string().regex(DATE, "Enter the date the rate starts"),
  valid_to: z.union([z.literal(""), z.string().regex(DATE, "Enter a valid end date")]),
  notes: z.string().max(1000, "Notes are too long (1000 characters)"),
}).superRefine((v, ctx) => {
  if (v.valid_to && v.valid_to < v.valid_from) ctx.addIssue({ code: "custom", message: "The end date must be on or after the start date" });
  // Both threshold fields or neither (mirrors the table's check constraint).
  if ((v.threshold_units === "") !== (v.rate_after === "")) {
    ctx.addIssue({ code: "custom", message: "For a tiered rate enter both the threshold distance and the rate after it — or leave both empty" });
  }
  if (v.threshold_units !== "" && Number(v.threshold_units) <= 0) ctx.addIssue({ code: "custom", message: "The threshold must be more than zero" });
});

export async function saveMileageRate(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requirePermission("mileage.manage_rates");
  const parsed = schema.safeParse({
    id: str(fd, "id"), name: str(fd, "name"), vehicle_type: str(fd, "vehicle_type"), unit: str(fd, "unit"),
    currency: str(fd, "currency").toUpperCase(), rate: str(fd, "rate"), threshold_units: str(fd, "threshold_units"),
    rate_after: str(fd, "rate_after"), valid_from: str(fd, "valid_from"), valid_to: str(fd, "valid_to"), notes: str(fd, "notes"),
  });
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Please check the form");
  const v = parsed.data;

  let rateMinor: string;
  let afterMinor = "";
  try {
    rateMinor = majorRateToMinor(v.rate, v.currency);
  } catch (e) {
    return fail(`Rate: ${(e as Error).message}`);
  }
  if (v.rate_after) {
    try {
      afterMinor = majorRateToMinor(v.rate_after, v.currency);
    } catch (e) {
      return fail(`Rate after the threshold: ${(e as Error).message}`);
    }
  }

  // Decimal values travel as strings so PostgreSQL parses them exactly as numeric.
  const payload = {
    name: v.name, vehicle_type: v.vehicle_type, unit: v.unit, currency: v.currency, rate_minor: rateMinor,
    threshold_units: v.threshold_units, rate_after_threshold_minor: afterMinor, valid_from: v.valid_from, valid_to: v.valid_to,
    is_active: v.id ? bool(fd, "is_active") : true, notes: v.notes,
  };
  const r = await callRpc<string>("upsert_mileage_rate", { p_id: v.id || null, p: payload },
    { revalidate: [PATH, "/mileage/new"], success: v.id ? "Mileage rate saved" : "Mileage rate added" });
  if (!r.ok || !v.id) return r;

  // Detect the "used by submitted claims" case: the price fields would be unchanged.
  const supabase = await createClient();
  const { data } = await supabase.from("mileage_rates")
    .select("name, vehicle_type, unit, currency, rate_minor, threshold_units, rate_after_threshold_minor, valid_from").eq("id", v.id).maybeSingle();
  if (!data) return r;
  const same = (a: unknown, b: string) => normaliseDecimal(a === null || a === undefined ? "" : String(a)) === normaliseDecimal(b);
  const applied = data.name === v.name && data.vehicle_type === v.vehicle_type && data.unit === v.unit && String(data.currency).trim() === v.currency
    && same(data.rate_minor, rateMinor) && same(data.threshold_units, v.threshold_units) && same(data.rate_after_threshold_minor, afterMinor)
    && data.valid_from === v.valid_from;
  if (applied) return r;
  return {
    ...r,
    data: "locked",
    message: "This rate is used by submitted claims, so only its end date, status and notes were saved. "
      + "To change the price, set an end date here and add a new rate.",
  };
}
