// Language: TypeScript (React) — company rules for pre-spend requests and renewal reminders
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { minorToDecimalString } from "@/lib/money";
import { PageHeader } from "@/components/page-header";
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ReminderForm, SpendRulesForm } from "./forms";

export const metadata = { title: "Spending requests & renewals" };

export default async function SpendingSettingsPage() {
  const session = await requirePermission("org.manage_settings", "spend_requests.manage", "subscriptions.manage");
  const s = session.org.settings;
  const readOnly = session.org.access_state !== "full";
  const canRules = has(session, "org.manage_settings") || has(session, "spend_requests.manage");
  const canReminders = has(session, "org.manage_settings") || has(session, "subscriptions.manage");
  return (
    <div className="space-y-6">
      <PageHeader title="Spending requests & renewals" description="How pre-approvals work, and when renewal reminders are sent." />
      {readOnly && <Alert variant="warning">This workspace is read-only, so these settings cannot be changed.</Alert>}
      <Card>
        <CardHeader>
          <CardTitle>Spending requests</CardTitle>
          <CardDescription>{featureOn(session, "spend_requests") ? "Rules for new approvals. Existing approvals keep the end date they were given." : "The Pre-spend requests module is switched off. Rules are kept for when it is switched back on."}</CardDescription>
        </CardHeader>
        <CardContent>
          <SpendRulesForm currency={s.base_currency} disabled={readOnly || !canRules} initial={{
            validity_days: s.spend_request_validity_days, tolerance_pct: s.spend_request_tolerance_pct,
            overspend_action: s.spend_request_overspend_action,
            finance_from: s.spend_request_finance_from_minor === null ? "" : minorToDecimalString(Number(s.spend_request_finance_from_minor), s.base_currency),
          }} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Renewal reminders</CardTitle>
          <CardDescription>{featureOn(session, "subscriptions") ? "Default timing for subscription and contract reminders." : "The Subscriptions & renewals module is switched off."}</CardDescription>
        </CardHeader>
        <CardContent><ReminderForm days={s.subscription_reminder_days ?? [60, 30, 14, 7, 0]} disabled={readOnly || !canReminders} /></CardContent>
      </Card>
    </div>
  );
}
