// Language: TypeScript — shared labels, badge tones and types for the Sanqo platform console.
// Platform admins only ever see tenant METADATA (names, plan, status, counts) — these types
// deliberately contain no expense, receipt or amount fields.

export type BadgeTone = "default" | "secondary" | "success" | "warning" | "danger" | "orange" | "outline";

export const ORG_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  active: { label: "Active", tone: "success" },
  suspended: { label: "Suspended", tone: "danger" },
  closed: { label: "Closed", tone: "secondary" },
};

export const SUBSCRIPTION_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  trialing: { label: "Trial", tone: "default" },
  active: { label: "Active", tone: "success" },
  past_due: { label: "Past due", tone: "warning" },
  unpaid: { label: "Unpaid", tone: "danger" },
  canceled: { label: "Cancelled", tone: "secondary" },
  incomplete: { label: "Incomplete", tone: "warning" },
  incomplete_expired: { label: "Incomplete (expired)", tone: "secondary" },
  paused: { label: "Paused", tone: "secondary" },
};

export const ACCESS_STATE: Record<string, { label: string; tone: BadgeTone; help: string }> = {
  full: { label: "Full access", tone: "success", help: "The company can create and change records." },
  read_only: { label: "Read-only", tone: "warning", help: "Trial or subscription ended: view, export, billing and settings only." },
  suspended: { label: "Suspended", tone: "danger", help: "Suspended or closed by Sanqo: no tenant data access." },
};

export function orgStatus(s: string | null | undefined) {
  return ORG_STATUS[s ?? ""] ?? { label: s ?? "—", tone: "outline" as BadgeTone };
}
export function subStatus(s: string | null | undefined) {
  return SUBSCRIPTION_STATUS[s ?? ""] ?? { label: s ?? "No subscription", tone: "outline" as BadgeTone };
}
export function accessState(s: string | null | undefined) {
  return ACCESS_STATE[s ?? ""] ?? { label: s ?? "—", tone: "outline" as BadgeTone, help: "" };
}

/** Human-readable audit event name, e.g. "organisation.status_changed" → "organisation status changed". */
export const humanise = (s: string) => s.replace(/[._]/g, " ");

/** Integer formatting for counts (en-GB grouping). */
export const count = (n: number | string | null | undefined) =>
  n === null || n === undefined ? "—" : new Intl.NumberFormat("en-GB").format(Number(n));

/** Escape LIKE/ILIKE wildcards so a search box is matched literally (backslash is the default escape). */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Parse a positive page number from a search param (1-based, capped). */
export function pageParam(v: string | string[] | undefined): number {
  const n = Number.parseInt(typeof v === "string" ? v : "", 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 10_000) : 1;
}

/** Plan limit value: a number, or null/absent = unlimited. */
export function limitLabel(v: unknown): string {
  return typeof v === "number" ? count(v) : "Unlimited";
}

// ---------------------------------------------------------------------------------------------
// Shapes returned by the platform_* database functions (metadata only).
// ---------------------------------------------------------------------------------------------
export interface PlatformOverview {
  organisations: number;
  active_organisations: number;
  suspended_organisations: number;
  signups_30d: number;
  members: number;
  by_subscription_status: Record<string, number>;
  by_plan: Record<string, number>;
  trials_ending_7d: number;
  failed_webhooks: number;
  dead_deliveries: number;
}

export interface OrgListRow {
  id: string; name: string; slug: string; industry: string | null; country_code: string | null;
  status: string; created_at: string; plan_code: string | null; subscription_status: string | null;
  trial_ends_at: string | null; access_state: string; member_count: number; expense_count: number; total_count: number;
}

export interface OrgFeature {
  code: string; name: string; is_core: boolean; platform_enabled: boolean; entitled: boolean;
  override: { mode: "grant" | "deny"; reason: string; expires_at: string | null } | null;
  tenant_enabled: boolean | null; effective: boolean;
}

export interface OrgDetail {
  organisation: {
    id: string; name: string; slug: string; industry: string | null; country_code: string | null;
    status: string; status_reason: string | null; created_at: string;
  };
  settings: { base_currency: string; timezone: string };
  subscription: {
    plan_code: string; status: string; trial_ends_at: string | null; current_period_end: string | null;
    cancel_at_period_end: boolean; canceled_at: string | null; past_due_since: string | null;
    stripe_customer_id: string | null; stripe_subscription_id: string | null;
    manual_override: boolean; manual_note: string | null; updated_at: string;
  } | null;
  access_state: string;
  member_count: number;
  expense_count: number;
  admins: Array<{ name: string; email: string }>;
  features: OrgFeature[] | null;
  usage: Array<{ metric: string; period_start: string; used: number }>;
}

export interface PlatformAuditRow {
  id: number; actor_id: string | null; event: string; organisation_id: string | null; target: string | null;
  reason: string | null; details: unknown; created_at: string;
}

export interface PlatformAdminRow { user_id: string; email: string; full_name: string; is_active: boolean; created_at: string }

export interface PlanRow {
  code: string; name: string; description: string | null; is_public: boolean; is_active: boolean;
  display_price_minor: number | null; display_currency: string | null; billing_interval: "month" | "year" | null;
  stripe_price_id: string | null; limits: Record<string, unknown>; sort_order: number;
}
