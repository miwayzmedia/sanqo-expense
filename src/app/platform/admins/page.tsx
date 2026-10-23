// Language: TypeScript (React) — platform administrators (grant/revoke by email; you cannot
// remove yourself) and platform-wide settings (trial, grace period, sign-ups). Two-step
// verification for platform admins is permanently on (enforced in PostgreSQL).
import { ShieldCheck } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { friendlyError } from "@/lib/errors";
import { formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { ActionDialog } from "../_components/action-dialog";
import { setPlatformAdmin } from "../actions";
import type { PlatformAdminRow } from "../_lib/labels";
import { GrantAdminForm, PlatformSettingsForm } from "./forms";

export const metadata = { title: "Admins & settings" };

export default async function PlatformAdminsPage() {
  const session = await requirePlatformAdmin();
  const supabase = await createClient();
  const [{ data: adminData, error: adminError }, { data: settings, error: settingsError }, { data: planData }] = await Promise.all([
    supabase.rpc("platform_list_admins"),
    supabase.from("platform_settings").select("trial_days, trial_plan_code, past_due_grace_days, signups_enabled, updated_at").maybeSingle(),
    supabase.from("plans").select("code, name, is_active").order("sort_order"),
  ]);
  const admins = (adminData ?? []) as PlatformAdminRow[];
  const plans = (planData ?? []) as Array<{ code: string; name: string; is_active: boolean }>;

  return (
    <div className="space-y-6">
      <PageHeader title="Admins & settings" description="Who can use the platform console, and settings that apply to every company." />

      <Card>
        <CardHeader>
          <CardTitle>Platform administrators</CardTitle>
          <CardDescription>Platform administrators can see company metadata and change plans, features and status — never expenses or receipts.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {adminError ? <Alert variant="destructive">We could not load administrators: {friendlyError(adminError)}</Alert>
            : admins.length === 0 ? <EmptyState icon={ShieldCheck} title="No administrators listed" />
            : (
              <ul className="divide-y rounded-lg border">
                {admins.map((a) => {
                  const isMe = a.user_id === session.userId;
                  return (
                    <li key={a.user_id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 font-medium">
                          {a.full_name || a.email}
                          {isMe && <Badge variant="outline">You</Badge>}
                          {a.is_active ? <Badge variant="success">Active</Badge> : <Badge variant="secondary">Revoked</Badge>}
                        </p>
                        <p className="break-all text-sm text-muted-foreground">{a.email} · added {formatDateTime(a.created_at)}</p>
                      </div>
                      {isMe ? (
                        <p className="text-xs text-muted-foreground">You cannot remove yourself.</p>
                      ) : a.is_active ? (
                        <ActionDialog action={setPlatformAdmin} hidden={{ email: a.email, active: "false" }}
                          title={`Remove platform access for ${a.full_name || a.email}?`} triggerLabel="Revoke" submitLabel="Revoke access"
                          triggerVariant="destructive" destructive triggerAriaLabel={`Revoke platform access for ${a.email}`}
                          description={<p>They lose access to the platform console immediately. Their own company memberships are not affected.</p>} />
                      ) : (
                        <ActionDialog action={setPlatformAdmin} hidden={{ email: a.email, active: "true" }}
                          title={`Restore platform access for ${a.full_name || a.email}?`} triggerLabel="Restore" submitLabel="Restore access"
                          triggerAriaLabel={`Restore platform access for ${a.email}`}
                          description={<p>They can use the platform console again after two-step verification.</p>} />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          <div>
            <h3 className="mb-3 text-sm font-semibold">Add an administrator</h3>
            <GrantAdminForm />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Platform settings</CardTitle>
          <CardDescription>{settings?.updated_at ? `Last changed ${formatDateTime(settings.updated_at as string)}.` : "Applies to every company."}</CardDescription>
        </CardHeader>
        <CardContent>
          {settingsError || !settings ? (
            <Alert variant="destructive">We could not load the platform settings. Please refresh the page.</Alert>
          ) : (
            <PlatformSettingsForm plans={plans} values={{
              trial_days: Number(settings.trial_days), trial_plan_code: String(settings.trial_plan_code),
              past_due_grace_days: Number(settings.past_due_grace_days), signups_enabled: Boolean(settings.signups_enabled),
            }} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
