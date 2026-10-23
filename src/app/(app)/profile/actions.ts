"use server";
// Language: TypeScript — profile, notification preferences and delegation actions
import { redirect } from "next/navigation";
import { callRpc, str, type ActionState } from "@/lib/actions";

export async function updateName(_p: ActionState, fd: FormData): Promise<ActionState> {
  return callRpc("update_own_profile", { p_full_name: str(fd, "full_name") }, { revalidate: ["/profile"], success: "Name updated" });
}

export async function updatePreferences(_p: ActionState, fd: FormData): Promise<ActionState> {
  const muted = ["expense.comment", "approval.requested", "budget.threshold"].filter((t) => fd.get(`mute:${t}`) === "on");
  return callRpc("update_notification_preferences", { p_email_enabled: fd.get("email_enabled") === "on", p_muted_types: muted },
    { revalidate: ["/profile"], success: "Preferences saved" });
}

export async function createDelegation(_p: ActionState, fd: FormData): Promise<ActionState> {
  const starts = str(fd, "starts_at");
  const ends = str(fd, "ends_at");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(starts) || !/^\d{4}-\d{2}-\d{2}$/.test(ends)) return { ok: false, error: "Choose the dates" };
  return callRpc("create_delegation", {
    p_delegate_user_id: str(fd, "delegate"), p_starts_at: `${starts}T00:00:00Z`, p_ends_at: `${ends}T23:59:59Z`,
    p_reason: str(fd, "reason") || null, p_delegator_user_id: null,
  }, { revalidate: ["/profile"], success: "Delegation created" });
}

export async function revokeDelegation(id: string): Promise<ActionState> {
  return callRpc("revoke_delegation", { p_id: id }, { revalidate: ["/profile"], success: "Delegation ended" });
}

export async function leaveOrganisation(): Promise<ActionState> {
  const r = await callRpc("leave_organisation", {});
  if (!r.ok) return r;
  redirect("/onboarding");
}
