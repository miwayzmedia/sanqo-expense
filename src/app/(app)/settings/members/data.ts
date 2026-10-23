// Language: TypeScript — server-only loaders for the People settings pages. Every query runs as
// the signed-in user under RLS, so results are limited to the current organisation (and role
// assignments are only visible with members.view).
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { ROLE_LABELS } from "@/lib/permissions";

export type MemberStatus = "invited" | "active" | "suspended" | "deactivated";

export interface RoleOption {
  id: string;
  code: string;
  name: string;
  description: string | null;
  is_privileged: boolean;
  is_system: boolean;
  rank: number;
}

export interface Member {
  id: string;
  user_id: string;
  status: MemberStatus;
  job_title: string | null;
  department_id: string | null;
  manager_user_id: string | null;
  cost_centre_id: string | null;
  employee_number: string | null;
  joined_at: string | null;
  status_changed_at: string | null;
  name: string;
  email: string;
  roles: Array<{ code: string; name: string; is_privileged: boolean }>;
}

interface RawMember {
  id: string;
  user_id: string;
  status: MemberStatus;
  job_title: string | null;
  department_id: string | null;
  manager_user_id: string | null;
  cost_centre_id: string | null;
  employee_number: string | null;
  joined_at: string | null;
  status_changed_at: string | null;
  // memberships has three foreign keys to profiles (user, inviter, status changer), so the
  // embed names the user_id constraint explicitly to avoid an ambiguous relationship.
  profiles: { full_name: string; email: string } | Array<{ full_name: string; email: string }> | null;
  member_roles: Array<{ roles: { code: string; name: string; is_privileged: boolean } | null }> | null;
}

const MEMBER_SELECT = "id, user_id, status, job_title, department_id, manager_user_id, cost_centre_id, employee_number, joined_at, " +
  "status_changed_at, profiles!memberships_user_id_fkey(full_name, email), member_roles(roles(code, name, is_privileged))";

function toMember(m: RawMember): Member {
  const p = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles;
  return {
    id: m.id, user_id: m.user_id, status: m.status, job_title: m.job_title, department_id: m.department_id,
    manager_user_id: m.manager_user_id, cost_centre_id: m.cost_centre_id, employee_number: m.employee_number,
    joined_at: m.joined_at, status_changed_at: m.status_changed_at,
    name: p?.full_name || p?.email || "Unknown person",
    email: p?.email ?? "",
    roles: (m.member_roles ?? []).flatMap((r) => (r.roles ? [r.roles] : [])),
  };
}

/**
 * Everyone in the current organisation (any status), sorted by name. Capped for safety.
 * RLS also lets a user read their *own* memberships in other organisations, so the query is
 * pinned to the current organisation id from the session.
 */
export async function loadMembers(orgId: string): Promise<{ members: Member[]; error: boolean }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("memberships").select(MEMBER_SELECT).eq("organisation_id", orgId)
    .order("created_at").limit(2000);
  const members = ((data ?? []) as unknown as RawMember[]).map(toMember).sort((a, b) => a.name.localeCompare(b.name));
  return { members, error: Boolean(error) };
}

export async function loadMember(orgId: string, userId: string): Promise<Member | null> {
  const supabase = await createClient();
  const { data } = await supabase.from("memberships").select(MEMBER_SELECT)
    .eq("organisation_id", orgId).eq("user_id", userId).maybeSingle();
  return data ? toMember(data as unknown as RawMember) : null;
}

/** System roles plus this company's custom roles, most junior first. */
export async function loadRoles(): Promise<RoleOption[]> {
  const supabase = await createClient();
  // RLS returns system roles (organisation_id null) and this organisation's custom roles only.
  const { data } = await supabase.from("roles").select("id, code, name, description, is_privileged, is_system, rank").order("rank");
  return ((data ?? []) as RoleOption[]).map((r) => ({ ...r, name: r.is_system ? ROLE_LABELS[r.code] ?? r.name : r.name }));
}

export async function loadStructure(): Promise<{ departments: Array<{ id: string; name: string; is_active: boolean }>;
  costCentres: Array<{ id: string; name: string; code: string; is_active: boolean }> }> {
  const supabase = await createClient();
  const [d, c] = await Promise.all([
    supabase.from("departments").select("id, name, is_active").order("name"),
    supabase.from("cost_centres").select("id, name, code, is_active").order("code"),
  ]);
  return { departments: (d.data ?? []) as Array<{ id: string; name: string; is_active: boolean }>,
           costCentres: (c.data ?? []) as Array<{ id: string; name: string; code: string; is_active: boolean }> };
}

/**
 * Which roles the current user may grant. Mirrors app.assert_can_grant for display only:
 * a role is grantable if it is not privileged and ranks below the user's highest role, or if
 * the user holds members.manage_privileged. The database makes the real decision.
 */
export function grantableCodes(roles: RoleOption[], myRoleCodes: string[], canManagePrivileged: boolean): Set<string> {
  if (canManagePrivileged) return new Set(roles.map((r) => r.code));
  const myRank = Math.max(0, ...roles.filter((r) => myRoleCodes.includes(r.code)).map((r) => r.rank));
  return new Set(roles.filter((r) => !r.is_privileged && r.rank < myRank).map((r) => r.code));
}

export const STATUS_LABEL: Record<MemberStatus, { label: string; variant: "success" | "warning" | "secondary" | "default" }> = {
  active: { label: "Active", variant: "success" },
  invited: { label: "Invited", variant: "default" },
  suspended: { label: "Suspended", variant: "warning" },
  deactivated: { label: "Deactivated", variant: "secondary" },
};
