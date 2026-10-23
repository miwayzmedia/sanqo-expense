// Language: TypeScript (React) — my account: profile, security, notifications, delegation, data
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { requireOrgSession, has, featureOn } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { ROLE_LABELS } from "@/lib/permissions";
import { formatDate } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { KeyValue } from "@/components/ui/misc";
import { DelegationForm, DelegationList, LeaveButton, NameForm, PreferencesForm } from "./forms";

export const metadata = { title: "My account" };

export default async function ProfilePage() {
  const session = await requireOrgSession();
  const supabase = await createClient();
  const [{ data: prefs }, { data: delegations }, { data: approvers }, { data: factors }] = await Promise.all([
    supabase.from("notification_preferences").select("email_enabled, muted_types").maybeSingle(),
    supabase.from("approval_delegations").select("id, delegator_user_id, delegate_user_id, starts_at, ends_at, reason, revoked_at")
      .is("revoked_at", null).gte("ends_at", new Date().toISOString()).order("starts_at"),
    supabase.from("memberships").select("user_id, profiles!memberships_user_id_fkey(full_name, email), member_roles(roles(code))").eq("status", "active").neq("user_id", session.userId),
    supabase.auth.mfa.listFactors(),
  ]);
  type A = { user_id: string; profiles: { full_name: string } | null; member_roles: Array<{ roles: { code: string } | null }> };
  const approverOptions = ((approvers ?? []) as unknown as A[])
    .filter((a) => a.member_roles?.some((r) => ["approver", "finance_admin", "company_admin"].includes(r.roles?.code ?? "")))
    .map((a) => ({ id: a.user_id, name: a.profiles?.full_name || "Colleague" }));
  const names = new Map<string, string>(((approvers ?? []) as unknown as A[]).map((a) => [a.user_id, a.profiles?.full_name || "Colleague"]));
  names.set(session.userId, "You");
  const mfaOn = (factors?.totp ?? []).some((f) => f.status === "verified");
  const delegationOn = featureOn(session, "advanced_approvals") && has(session, "expenses.approve");

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="My account" />
      <Card>
        <CardHeader><CardTitle>Profile</CardTitle></CardHeader>
        <CardContent className="space-y-5">
          <KeyValue items={[["Email", session.email], ["Company", session.org.organisation.name],
            ["Roles", <span key="r" className="flex flex-wrap gap-1">{session.org.roles.map((r) => <Badge key={r.code} variant="secondary">{ROLE_LABELS[r.code] ?? r.name}</Badge>)}</span>],
            ["Job title", session.org.membership.job_title]]} />
          <NameForm fullName={session.fullName} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-brand" /> Security</CardTitle>
          <CardDescription>Two-step verification protects your account with a code from an authenticator app. It is required for administrator and finance roles.</CardDescription></CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          {mfaOn ? <Badge variant="success">Two-step verification is on</Badge> : <Badge variant="warning">Two-step verification is off</Badge>}
          {!mfaOn && <Button asChild variant="outline" size="sm"><Link href="/auth/mfa?next=/profile">Set it up</Link></Button>}
          <Button asChild variant="ghost" size="sm"><Link href="/forgot-password">Change password</Link></Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Notifications</CardTitle><CardDescription>In-app notifications are always on.{featureOn(session, "email_notifications") ? "" : " Email notifications are switched off for your company."}</CardDescription></CardHeader>
        <CardContent><PreferencesForm emailEnabled={prefs?.email_enabled ?? true} muted={(prefs?.muted_types as string[]) ?? []} /></CardContent>
      </Card>

      {delegationOn && (
        <Card id="delegation">
          <CardHeader><CardTitle>Delegate my approvals</CardTitle><CardDescription>Going on leave? Let another approver decide on your behalf for a set period. Every decision records that it was delegated.</CardDescription></CardHeader>
          <CardContent className="space-y-5">
            <DelegationList items={((delegations ?? []) as Array<{ id: string; delegator_user_id: string; delegate_user_id: string; starts_at: string; ends_at: string; reason: string | null }>)
              .map((d) => ({ ...d, from: names.get(d.delegator_user_id) ?? "Colleague", to: names.get(d.delegate_user_id) ?? "Colleague",
                             canRevoke: d.delegator_user_id === session.userId || has(session, "workflows.manage"),
                             label: `${formatDate(d.starts_at.slice(0, 10))} – ${formatDate(d.ends_at.slice(0, 10))}` }))} />
            <DelegationForm approvers={approverOptions} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle>Your data</CardTitle><CardDescription>Download a copy of your profile and expenses in this company (JSON).</CardDescription></CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Button asChild variant="outline" size="sm"><a href="/api/me/export">Download my data</a></Button>
          <LeaveButton orgName={session.org.organisation.name} />
        </CardContent>
      </Card>
    </div>
  );
}
