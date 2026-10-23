"use server";
// Language: TypeScript — authentication Server Actions (sign in, sign up, reset, onboarding, invitations)
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { publicEnv } from "@/lib/env";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { clientIp } from "@/lib/security/request";
import { friendlyError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { safeNext } from "@/lib/safe-redirect";

export interface FormState {
  error?: string;
  message?: string;
}


const password = z.string().min(12, "Use at least 12 characters").max(128)
  .regex(/[a-z]/, "Include a lowercase letter").regex(/[A-Z]/, "Include an uppercase letter").regex(/[0-9]/, "Include a number");

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  password: z.string().min(1, "Enter your password").max(200),
  next: z.string().optional(),
});

export async function signIn(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = loginSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const ip = await clientIp();
  const limit = await rateLimit(`login:${ip}:${parsed.data.email}`, LIMITS.signIn.limit, LIMITS.signIn.window);
  if (!limit.allowed) {
    return { error: `Too many attempts. Please wait ${Math.ceil(limit.retryAfterSeconds / 60)} minutes and try again.` };
  }
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email: parsed.data.email, password: parsed.data.password });
  if (error) {
    logger.warn("login_failed", { reason: error.code ?? "invalid" });
    if (error.code === "email_not_confirmed") return { error: "Please confirm your email address first — check your inbox." };
    // Deliberately generic: never reveal whether an account exists.
    return { error: "Email or password is incorrect." };
  }
  await supabase.rpc("touch_last_login");
  redirect(safeNext(parsed.data.next));
}

const signupSchema = z.object({
  fullName: z.string().trim().min(2, "Enter your name").max(160),
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  password,
  terms: z.literal("on", { message: "Please accept the terms to continue" }),
  next: z.string().optional(),
});

/** Create the login first; the company is created after the email address is verified. */
export async function signUp(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = signupSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const ip = await clientIp();
  if (!(await rateLimit(`signup:${ip}`, LIMITS.signUp.limit, LIMITS.signUp.window)).allowed) {
    return { error: "Too many sign-ups from this network. Please try again later." };
  }
  const supabase = await createClient();
  const { NEXT_PUBLIC_SITE_URL } = publicEnv();
  const next = safeNext(parsed.data.next, "/onboarding");
  const { error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      emailRedirectTo: `${NEXT_PUBLIC_SITE_URL}/auth/confirm?next=${encodeURIComponent(next)}`,
      data: { full_name: parsed.data.fullName },
    },
  });
  if (error) {
    logger.warn("signup_failed", { reason: error.code ?? "unknown" });
    if (error.code === "weak_password") return { error: "Please choose a stronger password." };
    if (error.code === "signup_disabled") return { error: "Sign-ups are currently closed." };
    return { error: "We could not create your account. If you already have one, please sign in." };
  }
  // Same response whether or not the address was already registered (no account enumeration).
  return { message: `Check ${parsed.data.email} for a confirmation link. It expires in 24 hours.` };
}

export async function requestPasswordReset(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = z.string().trim().toLowerCase().email().safeParse(formData.get("email"));
  if (!email.success) return { error: "Enter a valid email address" };
  const ip = await clientIp();
  if (!(await rateLimit(`reset:${ip}`, LIMITS.passwordReset.limit, LIMITS.passwordReset.window)).allowed) {
    return { error: "Too many requests. Please try again later." };
  }
  const supabase = await createClient();
  const { NEXT_PUBLIC_SITE_URL } = publicEnv();
  await supabase.auth.resetPasswordForEmail(email.data, {
    redirectTo: `${NEXT_PUBLIC_SITE_URL}/auth/confirm?next=/auth/update-password`,
  });
  return { message: "If an account exists for that email, a reset link is on its way." };
}

const passwordUpdateSchema = z.object({ password, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "Passwords do not match", path: ["confirm"] });

export async function updatePassword(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = passwordUpdateSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    return { error: error.code === "same_password" ? "Choose a password you have not used before." : "Could not update your password. Your link may have expired." };
  }
  redirect("/dashboard");
}

const orgSchema = z.object({
  name: z.string().trim().min(2, "Enter your company name").max(200),
  industry: z.string().trim().max(60).optional(),
  country: z.string().regex(/^[A-Z]{2}$/, "Choose your country"),
  currency: z.string().regex(/^[A-Z]{3}$/, "Choose your currency"),
  timezone: z.string().min(3).max(64),
});

export async function createOrganisation(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = orgSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) redirect("/login?next=/onboarding");
  const ip = await clientIp();
  if (!(await rateLimit(`org-create:${ip}`, 10, 3600)).allowed) return { error: "Too many attempts. Please try again later." };
  const { error } = await supabase.rpc("register_organisation", {
    p_name: parsed.data.name, p_industry: parsed.data.industry || null, p_country: parsed.data.country,
    p_base_currency: parsed.data.currency, p_timezone: parsed.data.timezone,
  });
  if (error) return { error: friendlyError(error) };
  redirect("/dashboard?welcome=1");
}

export async function acceptInvitation(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = String(formData.get("token") ?? "");
  if (!/^[a-f0-9]{64}$/.test(token)) return { error: "This invitation link is not valid." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("accept_invitation", { p_token: token });
  if (error) return { error: friendlyError(error) };
  redirect("/dashboard?joined=1");
}

export async function switchOrganisation(formData: FormData): Promise<void> {
  const org = String(formData.get("organisation_id") ?? "");
  const next = safeNext(formData.get("next"));
  if (!/^[0-9a-f-]{36}$/.test(org)) redirect("/dashboard");
  const supabase = await createClient();
  const { error } = await supabase.rpc("switch_organisation", { p_org: org });
  if (error) redirect("/dashboard?denied=1");
  redirect(next.startsWith("/settings") || next.startsWith("/platform") ? next : "/dashboard");
}
