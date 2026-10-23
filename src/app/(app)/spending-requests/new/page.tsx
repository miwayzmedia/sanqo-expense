// Language: TypeScript (React) — start a spending request
import { featureOn, requirePermission } from "@/lib/auth/session";
import { addDays, todayIn } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/card";
import { RequestForm } from "@/components/spend-requests/request-form";
import { requestFormContext } from "../form-data";

export const metadata = { title: "New spending request" };

export default async function NewSpendingRequestPage() {
  const session = await requirePermission("spend_requests.create_own");
  const ctx = await requestFormContext(session);
  const locked = session.org.access_state !== "full" || !featureOn(session, "spend_requests");
  const m = session.org.membership;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="New spending request" description="Ask permission before you spend company money." />
      {locked && <Alert variant="warning" className="mb-4">New spending requests are paused: the module is switched off or the workspace is read-only.</Alert>}
      <RequestForm id={null} locked={locked} {...ctx} initial={{
        title: "", justification: "", notes: "", currency: ctx.baseCurrency, amount: "", category_id: "",
        department_id: m.department_id ?? "", cost_centre_id: m.cost_centre_id ?? "", project_id: "",
        expected_date: addDays(todayIn(session.org.settings.timezone), 7), merchant_name: "", priority: "normal",
      }} />
    </div>
  );
}
