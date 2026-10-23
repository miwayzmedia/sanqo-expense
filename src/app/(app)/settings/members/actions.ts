"use server";
// Language: TypeScript — Server Actions for People settings: invitations (create, resend, revoke)
// and member changes (details, roles, status). Input is validated with zod; every database
// function re-authorises the caller (permission, rank, MFA, writable state, seat limits).
import { z } from "zod";
import { callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { publicEnv } from "@/lib/env";
import { getSession } from "@/lib/auth/session";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";

/** Per-person throttle on top of the database's per-link and per-organisation limits. */
async function inviteThrottled(): Promise<boolean> {
  const session = await getSession();
  const r = await rateLimit(`invite:${session?.userId ?? "anon"}`, LIMITS.invite.limit, LIMITS.invite.window);
  return !r.allowed;
}
const THROTTLED = "You've sent a lot of invitations in the last hour. Please wait a little and try again.";

export interface InviteResult {
  email: string;
  link: string;
  /** False when the invitation exists but the email could not be queued (the link still works). */
  emailQueued: boolean;
}

const uuid = z.string().regex(UUID_RE, "Invalid selection");
const optionalUuid = z.union([z.literal(""), uuid]).transform((v) => (v === "" ? null : v));
const roleCodes = z.array(z.string().regex(/^[a-z_]{2,64}$/, "Unknown role")).min(1, "Choose at least one role").max(10, "Choose up to 10 roles");

const PATH = "/settings/members";

/** Build the invitation link and queue the email. The plain token is never stored by us. */
async function finishInvitation(raw: unknown, success: string): Promise<ActionState<InviteResult>> {
  const r = raw as { invitation_id?: string; token?: string; email?: string } | null;
  if (!r?.invitation_id || !r.token || !/^[a-f0-9]{64}$/.test(r.token)) {
    return { ok: false, error: "The invitation was created but no link was returned. Use Resend to get a new link.", at: Date.now() };
  }
  const queued = await callRpc("queue_invitation_email", { p_invitation_id: r.invitation_id, p_token: r.token });
  const site = publicEnv().NEXT_PUBLIC_SITE_URL.replace(/\/+$/, "");
  return {
    ok: true,
    message: queued.ok ? success : `${success}, but the email could not be queued — copy the link and send it yourself.`,
    data: { email: r.email ?? "", link: `${site}/invite/${r.token}`, emailQueued: queued.ok },
    at: Date.now(),
  };
}

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().max(254, "Email address is too long").regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "Enter a valid email address"),
  full_name: z.string().max(160, "Name is too long"),
  role_codes: roleCodes,
  department_id: optionalUuid,
  manager_user_id: optionalUuid,
});

export async function inviteMember(_prev: ActionState<InviteResult>, fd: FormData): Promise<ActionState<InviteResult>> {
  const parsed = inviteSchema.safeParse({
    email: str(fd, "email"),
    full_name: str(fd, "full_name"),
    role_codes: fd.getAll("role_codes").filter((v): v is string => typeof v === "string"),
    department_id: str(fd, "department_id"),
    manager_user_id: str(fd, "manager_user_id"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  const v = parsed.data;
  if (await inviteThrottled()) return { ok: false, error: THROTTLED, at: Date.now() };
  const created = await callRpc("create_invitation", {
    p_email: v.email, p_full_name: v.full_name || null, p_role_codes: v.role_codes,
    p_department_id: v.department_id, p_manager_user_id: v.manager_user_id,
  }, { revalidate: [PATH] });
  if (!created.ok) return { ok: false, error: created.error, at: Date.now() };
  return finishInvitation(created.data, "Invitation created and email queued");
}

export async function resendInvitation(invitationId: string): Promise<ActionState<InviteResult>> {
  if (!UUID_RE.test(invitationId)) return { ok: false, error: "Invalid invitation", at: Date.now() };
  if (await inviteThrottled()) return { ok: false, error: THROTTLED, at: Date.now() };
  // Resending issues a new token (the old link stops working) and extends the expiry by 7 days.
  const r = await callRpc("resend_invitation", { p_invitation_id: invitationId }, { revalidate: [PATH] });
  if (!r.ok) return { ok: false, error: r.error, at: Date.now() };
  return finishInvitation(r.data, "New invitation link created and email queued");
}

export async function revokeInvitation(invitationId: string): Promise<ActionState> {
  if (!UUID_RE.test(invitationId)) return { ok: false, error: "Invalid invitation", at: Date.now() };
  return callRpc("revoke_invitation", { p_invitation_id: invitationId }, { revalidate: [PATH], success: "Invitation revoked" });
}

const detailsSchema = z.object({
  user_id: uuid,
  job_title: z.string().max(120, "Job title is too long (120 characters)"),
  department_id: optionalUuid,
  manager_user_id: optionalUuid,
  cost_centre_id: optionalUuid,
  employee_number: z.string().max(40, "Employee number is too long (40 characters)"),
});

export async function updateMemberDetails(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = detailsSchema.safeParse({
    user_id: str(fd, "user_id"), job_title: str(fd, "job_title"), department_id: str(fd, "department_id"),
    manager_user_id: str(fd, "manager_user_id"), cost_centre_id: str(fd, "cost_centre_id"), employee_number: str(fd, "employee_number"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  const { user_id, ...data } = parsed.data;
  if (data.manager_user_id === user_id) return { ok: false, error: "A person cannot be their own manager", at: Date.now() };
  // update_member only changes keys present in p_data, so send just the fields that differ from
  // the values the form was rendered with (e.g. an unchanged, now-inactive manager is left alone).
  const changed: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(data)) {
    if ((v ?? "") !== str(fd, `orig_${k}`)) changed[k] = v;
  }
  if (Object.keys(changed).length === 0) return { ok: true, message: "No changes to save", at: Date.now() };
  return callRpc("update_member", { p_user_id: user_id, p_data: changed },
    { revalidate: [PATH, `${PATH}/${user_id}`], success: "Details saved" });
}

export async function setMemberRoles(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = z.object({ user_id: uuid, role_codes: roleCodes }).safeParse({
    user_id: str(fd, "user_id"),
    role_codes: fd.getAll("role_codes").filter((v): v is string => typeof v === "string"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  return callRpc("set_member_roles", { p_user_id: parsed.data.user_id, p_role_codes: parsed.data.role_codes },
    { revalidate: [PATH, `${PATH}/${parsed.data.user_id}`], success: "Roles updated" });
}

export async function setMemberStatus(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = z.object({
    user_id: uuid,
    status: z.enum(["active", "suspended", "deactivated"], { message: "Choose a status" }),
    reason: z.string().min(3, "Please give a reason (at least 3 characters)").max(500, "Reason is too long (500 characters)"),
  }).safeParse({ user_id: str(fd, "user_id"), status: str(fd, "status"), reason: str(fd, "reason") });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  const v = parsed.data;
  const label = { active: "Access restored", suspended: "Access suspended", deactivated: "Person deactivated" }[v.status];
  return callRpc("set_member_status", { p_user_id: v.user_id, p_status: v.status, p_reason: v.reason },
    { revalidate: [PATH, `${PATH}/${v.user_id}`], success: label });
}
