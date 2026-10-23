"use server";
// Language: TypeScript — Server Actions for the Sanqo platform console. Every action validates
// its input with zod, then calls a platform_* SECURITY DEFINER function as the signed-in user.
// PostgreSQL re-checks that the caller is an active platform admin with aal2, requires a reason
// (≥ 5 characters), audits the action and mirrors it into the affected company's audit trail.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { callRpc, str, bool, UUID_RE, type ActionState } from "@/lib/actions";
import { createClient } from "@/lib/supabase/server";
import { parseMoneyToMinor } from "@/lib/money";

const reason = z.string().trim().min(5, "Please record a reason (at least 5 characters)").max(500, "Keep the reason under 500 characters");
const orgId = z.string().regex(UUID_RE, "Unknown organisation");
const featureCode = z.string().regex(/^[a-z_]{2,64}$/, "Unknown feature");
const planCode = z.string().regex(/^[a-z0-9_]{2,40}$/, "Plan codes use 2–40 lower-case letters, numbers or underscores");

const fail = (error: string): ActionState => ({ ok: false, error, at: Date.now() });
const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Please check the form";

/** Revalidate every page of the console that shows the changed data. */
function refresh(...paths: string[]) {
  for (const p of paths) revalidatePath(p);
}

// ---------------------------------------------------------------------------------------------
// Organisation actions
// ---------------------------------------------------------------------------------------------
const statusSchema = z.object({ org: orgId, status: z.enum(["active", "suspended", "closed"]), reason });

export async function setOrganisationStatus(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = statusSchema.safeParse({ org: str(fd, "org"), status: str(fd, "status"), reason: str(fd, "reason") });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  const r = await callRpc("platform_set_organisation_status", { p_org: v.org, p_status: v.status, p_reason: v.reason }, {
    success: v.status === "active" ? "Company reactivated" : v.status === "suspended" ? "Company suspended" : "Company closed",
  });
  if (r.ok) refresh(`/platform/organisations/${v.org}`, "/platform/organisations", "/platform");
  return r;
}

const planSchema = z.object({ org: orgId, plan: planCode, manual: z.boolean(), reason });

export async function setOrganisationPlan(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = planSchema.safeParse({ org: str(fd, "org"), plan: str(fd, "plan_code"), manual: bool(fd, "manual_override"), reason: str(fd, "reason") });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  const r = await callRpc("platform_set_plan", { p_org: v.org, p_plan_code: v.plan, p_manual_override: v.manual, p_reason: v.reason }, {
    success: "Plan changed",
  });
  if (r.ok) refresh(`/platform/organisations/${v.org}`, "/platform/organisations", "/platform");
  return r;
}

const trialSchema = z.object({ org: orgId, days: z.coerce.number().int("Whole days only").min(1, "Extend by 1 to 90 days").max(90, "Extend by 1 to 90 days"), reason });

export async function extendTrial(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = trialSchema.safeParse({ org: str(fd, "org"), days: str(fd, "days"), reason: str(fd, "reason") });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  const r = await callRpc("platform_extend_trial", { p_org: v.org, p_days: v.days, p_reason: v.reason }, {
    success: `Trial extended by ${v.days} day${v.days === 1 ? "" : "s"}`,
  });
  if (r.ok) refresh(`/platform/organisations/${v.org}`, "/platform/organisations", "/platform");
  return r;
}

const entitlementSchema = z.object({
  org: orgId,
  feature: featureCode,
  mode: z.enum(["grant", "deny", "remove"]),
  expires: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid expiry date")]),
  reason,
});

export async function setEntitlement(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = entitlementSchema.safeParse({
    org: str(fd, "org"), feature: str(fd, "feature"), mode: str(fd, "mode"), expires: str(fd, "expires_at"), reason: str(fd, "reason"),
  });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  // Expiry is a calendar date; the override lasts until the end of that day (UTC).
  let expiresAt: string | null = null;
  if (v.mode !== "remove" && v.expires) {
    expiresAt = `${v.expires}T23:59:59Z`;
    if (Date.parse(expiresAt) <= Date.now()) return fail("The expiry date must be in the future");
  }
  const r = await callRpc("platform_set_entitlement", {
    p_org: v.org, p_feature: v.feature, p_mode: v.mode === "remove" ? null : v.mode, p_reason: v.reason, p_expires_at: expiresAt,
  }, { success: v.mode === "remove" ? "Override removed — the plan decides again" : v.mode === "grant" ? "Feature granted" : "Feature denied" });
  if (r.ok) refresh(`/platform/organisations/${v.org}`);
  return r;
}

// ---------------------------------------------------------------------------------------------
// Global feature availability (kill-switch)
// ---------------------------------------------------------------------------------------------
const availabilitySchema = z.object({ feature: featureCode, enabled: z.boolean(), reason });

export async function setFeatureAvailability(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = availabilitySchema.safeParse({ feature: str(fd, "feature"), enabled: str(fd, "enabled") === "true", reason: str(fd, "reason") });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  const r = await callRpc("platform_set_feature_availability", { p_feature: v.feature, p_enabled: v.enabled, p_reason: v.reason }, {
    success: v.enabled ? "Feature available to every company again" : "Feature paused for every company",
  });
  // Every company's navigation depends on availability, so refresh from the root layout.
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

// ---------------------------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------------------------
const optionalCount = z.union([z.literal(""), z.coerce.number().int("Whole numbers only").min(0, "Must be 0 or more").max(1_000_000, "Too large")]);

const upsertPlanSchema = z.object({
  code: planCode,
  name: z.string().trim().min(2, "Enter a plan name").max(80, "Keep the name under 80 characters"),
  description: z.string().trim().max(500, "Keep the description under 500 characters"),
  is_public: z.boolean(),
  is_active: z.boolean(),
  display_price: z.string().trim().max(20),
  display_currency: z.union([z.literal(""), z.string().regex(/^[A-Z]{3}$/, "Choose a currency")]),
  billing_interval: z.enum(["", "month", "year"]),
  stripe_price_id: z.union([z.literal(""), z.string().regex(/^price_[A-Za-z0-9]+$/, "Stripe price IDs look like price_1AbC…")]),
  max_members: optionalCount,
  ai_extractions_per_month: optionalCount,
  features: z.array(featureCode).max(64),
  sort_order: z.coerce.number().int("Whole numbers only").min(0).max(10_000),
  reason,
});

export async function upsertPlan(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = upsertPlanSchema.safeParse({
    code: str(fd, "code"), name: str(fd, "name"), description: str(fd, "description"),
    is_public: bool(fd, "is_public"), is_active: bool(fd, "is_active"),
    display_price: str(fd, "display_price"), display_currency: str(fd, "display_currency"),
    billing_interval: str(fd, "billing_interval"), stripe_price_id: str(fd, "stripe_price_id"),
    max_members: str(fd, "max_members"), ai_extractions_per_month: str(fd, "ai_extractions_per_month"),
    features: fd.getAll("features").filter((x): x is string => typeof x === "string"),
    sort_order: str(fd, "sort_order") || "100", reason: str(fd, "reason"),
  });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;

  // Display price is entered as a decimal and stored as integer minor units of its currency.
  let priceMinor: number | null = null;
  if (v.display_price) {
    if (!v.display_currency) return fail("Choose the currency of the display price");
    try {
      priceMinor = parseMoneyToMinor(v.display_price, v.display_currency);
    } catch (e) {
      return fail(e instanceof Error ? e.message : "Enter a price like 12.50");
    }
    if (priceMinor !== null && priceMinor < 0) return fail("The price cannot be negative");
  }

  // platform_upsert_plan replaces `limits` wholesale: keep any limit keys this form does not edit.
  const supabase = await createClient();
  const { data: existing } = await supabase.from("plans").select("limits").eq("code", v.code).maybeSingle();
  const limits: Record<string, unknown> = { ...((existing?.limits as Record<string, unknown> | null) ?? {}) };
  // Blank = unlimited, stored as JSON null (app.plan_limit treats null as no limit).
  limits.max_members = v.max_members === "" ? null : v.max_members;
  limits.ai_extractions_per_month = v.ai_extractions_per_month === "" ? null : v.ai_extractions_per_month;

  const payload = {
    name: v.name,
    description: v.description,
    is_public: v.is_public,
    is_active: v.is_active,
    display_price_minor: priceMinor,
    display_currency: v.display_currency || null,
    billing_interval: v.billing_interval || null,
    stripe_price_id: v.stripe_price_id || null,
    limits,
    features: v.features,
    sort_order: v.sort_order,
  };
  const r = await callRpc("platform_upsert_plan", { p_code: v.code, p: payload, p_reason: v.reason }, {
    success: existing ? "Plan saved" : "Plan created",
  });
  if (r.ok) refresh("/platform/plans", "/platform/admins", "/settings/billing");
  return r;
}

// ---------------------------------------------------------------------------------------------
// Platform administrators and settings
// ---------------------------------------------------------------------------------------------
const adminSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "Enter a valid email address"),
  active: z.boolean(),
  reason,
});

export async function setPlatformAdmin(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = adminSchema.safeParse({ email: str(fd, "email"), active: str(fd, "active") !== "false", reason: str(fd, "reason") });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  const r = await callRpc("platform_set_admin", { p_email: v.email, p_active: v.active, p_reason: v.reason }, {
    success: v.active ? `${v.email} is now a platform administrator` : `Platform access removed for ${v.email}`,
  });
  if (r.ok) refresh("/platform/admins");
  return r;
}

const settingsSchema = z.object({
  trial_days: z.coerce.number().int("Whole days only").min(0, "0 to 90 days").max(90, "0 to 90 days"),
  trial_plan_code: planCode,
  past_due_grace_days: z.coerce.number().int("Whole days only").min(0, "0 to 60 days").max(60, "0 to 60 days"),
  signups_enabled: z.boolean(),
  reason,
});

export async function updatePlatformSettings(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = settingsSchema.safeParse({
    trial_days: str(fd, "trial_days"), trial_plan_code: str(fd, "trial_plan_code"),
    past_due_grace_days: str(fd, "past_due_grace_days"), signups_enabled: bool(fd, "signups_enabled"), reason: str(fd, "reason"),
  });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const { reason: why, ...p } = parsed.data;
  // trial_plan_code has no foreign key, so make sure it names a real plan before saving.
  const supabase = await createClient();
  const { data: plan } = await supabase.from("plans").select("code").eq("code", p.trial_plan_code).maybeSingle();
  if (!plan) return fail("Choose an existing plan for new trials");
  const r = await callRpc("platform_update_settings", { p, p_reason: why }, { success: "Platform settings saved" });
  if (r.ok) refresh("/platform/admins", "/platform");
  return r;
}
