// Language: TypeScript
// Per-request session context from one database call (public.my_context). Used to
// render the right UI and fail fast on the server; PostgreSQL independently enforces
// every permission, feature and tenancy rule (RLS + function checks).
import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import type { Feature, Permission } from "@/lib/permissions";

export interface OrgSummary {
  id: string;
  name: string;
  status: "active" | "suspended" | "closed";
  membership_status: "active" | "suspended";
}

export interface OrgSettings {
  organisation_id: string;
  base_currency: string;
  timezone: string;
  locale: string;
  financial_year_start_month: number;
  financial_year_start_day: number;
  expense_reference_prefix: string;
  max_upload_mb: number;
  mfa_required_for_privileged: boolean;
  receipt_required_over_minor: number;
  duplicate_date_window_days: number;
  submission_window_days: number | null;
  allow_employee_fx_rates: boolean;
  mileage_unit: "mile" | "km";
  spend_request_validity_days: number;
  spend_request_tolerance_pct: number;
  spend_request_overspend_action: "warn" | "block";
  spend_request_finance_from_minor: number | null;
  spend_request_prefix: string;
  subscription_reminder_days: number[];
}

export interface CurrentOrg {
  organisation: { id: string; name: string; industry: string | null; country_code: string | null };
  settings: OrgSettings;
  membership: { job_title: string | null; department_id: string | null; manager_user_id: string | null; cost_centre_id: string | null };
  roles: Array<{ code: string; name: string; is_privileged: boolean }>;
  permissions: Permission[];
  has_privileged_role: boolean;
  features: Record<Feature, boolean>;
  access_state: "full" | "read_only" | "suspended";
  subscription: {
    plan_code: string; plan_name: string; status: string; trial_ends_at: string | null;
    current_period_end: string | null; cancel_at_period_end: boolean;
  } | null;
  unread_notifications: number;
}

interface RawContext {
  user_id: string;
  email: string;
  full_name: string;
  aal: "aal1" | "aal2";
  is_platform_admin_member: boolean;
  is_platform_admin: boolean;
  organisations: OrgSummary[];
  current_org_id: string | null;
  current?: CurrentOrg;
}

export interface Session {
  userId: string;
  email: string;
  fullName: string;
  aal: "aal1" | "aal2";
  isPlatformAdminMember: boolean;
  isPlatformAdmin: boolean;
  organisations: OrgSummary[];
  org: CurrentOrg | null;
  permissions: ReadonlySet<Permission>;
  features: Readonly<Record<string, boolean>>;
  /** Holds a privileged role but has not completed MFA in this session */
  mfaRequired: boolean;
}

export const getSession = cache(async (): Promise<Session | null> => {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return null;
  const { data, error } = await supabase.rpc("my_context");
  if (error || !data) return null;
  const ctx = data as RawContext;
  const org = ctx.current ?? null;
  const mfaRequired = Boolean(
    (org?.has_privileged_role && org.settings.mfa_required_for_privileged && ctx.aal !== "aal2") ||
      (ctx.is_platform_admin_member && ctx.aal !== "aal2" && !org),
  );
  return {
    userId: ctx.user_id,
    email: ctx.email,
    fullName: ctx.full_name || ctx.email,
    aal: ctx.aal,
    isPlatformAdminMember: ctx.is_platform_admin_member,
    isPlatformAdmin: ctx.is_platform_admin,
    organisations: ctx.organisations ?? [],
    org,
    permissions: new Set(org?.permissions ?? []),
    features: org?.features ?? {},
    mfaRequired,
  };
});

/** Signed-in user with an active organisation who has completed any mandatory MFA. */
export async function requireOrgSession(): Promise<Session & { org: CurrentOrg }> {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!session.org) {
    // Sanqo staff without a company membership belong in the platform console.
    if (session.isPlatformAdminMember) redirect("/platform");
    if (session.organisations.some((o) => o.status !== "active" || o.membership_status !== "active")) redirect("/auth/inactive");
    redirect("/onboarding");
  }
  if (session.mfaRequired) redirect("/auth/mfa");
  return session as Session & { org: CurrentOrg };
}

export async function requirePermission(...anyOf: Permission[]) {
  const session = await requireOrgSession();
  if (!anyOf.some((p) => session.permissions.has(p))) redirect("/dashboard?denied=1");
  return session;
}

export function has(session: Pick<Session, "permissions">, p: Permission): boolean {
  return session.permissions.has(p);
}

export function featureOn(session: Pick<Session, "features">, f: Feature): boolean {
  return Boolean(session.features[f]);
}

export async function requirePlatformAdmin(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect("/login?next=/platform");
  if (!session.isPlatformAdminMember) redirect("/dashboard?denied=1");
  if (session.aal !== "aal2") redirect("/auth/mfa?next=/platform");
  if (!session.isPlatformAdmin) redirect("/dashboard?denied=1");
  return session;
}
