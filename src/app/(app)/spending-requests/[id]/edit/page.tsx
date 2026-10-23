// Language: TypeScript (React) — edit a draft or a request returned for changes, and attach quotes
import { notFound, redirect } from "next/navigation";
import { featureOn, requirePermission } from "@/lib/auth/session";
import { loadSpendRequest } from "@/lib/queries/spend-request";
import { minorToDecimalString } from "@/lib/money";
import { PageHeader } from "@/components/page-header";
import { Alert, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RequestForm } from "@/components/spend-requests/request-form";
import { AttachmentsPanel } from "@/components/attachments";
import { requestFormContext } from "../../form-data";

export const metadata = { title: "Edit spending request" };

export default async function EditSpendingRequestPage({ params }: PageProps<"/spending-requests/[id]/edit">) {
  const session = await requirePermission("spend_requests.create_own");
  const { id } = await params;
  const data = await loadSpendRequest(id);
  if (!data) notFound();
  const r = data.row;
  if (r.requester_id !== session.userId || !["draft", "changes_requested"].includes(r.status)) redirect(`/spending-requests/${id}`);
  const ctx = await requestFormContext(session);
  const locked = session.org.access_state !== "full" || !featureOn(session, "spend_requests");
  const lastReturn = [...data.decisions].reverse().find((d) => d.decision === "changes_requested");
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={r.title || "Spending request"} description={`${r.reference} · ${r.status === "draft" ? "Draft" : "Changes requested"}`} />
      {r.status === "changes_requested" && (
        <Alert variant="warning"><strong>Changes requested.</strong> {lastReturn?.comment ?? "Please update and resubmit."}</Alert>
      )}
      <RequestForm id={id} locked={locked} {...ctx} initial={{
        title: r.title, justification: r.justification, notes: r.notes ?? "", currency: r.currency,
        amount: minorToDecimalString(r.amount_minor, r.currency), category_id: r.category_id ?? "", department_id: r.department_id ?? "",
        cost_centre_id: r.cost_centre_id ?? "", project_id: r.project_id ?? "", expected_date: r.expected_date ?? "",
        merchant_name: r.merchant_name ?? "", priority: r.priority,
      }} />
      <Card>
        <CardHeader><CardTitle>Quotation or supporting documents</CardTitle></CardHeader>
        <CardContent>
          <AttachmentsPanel recordType="spend_request" recordId={id} initial={data.files} canUpload={!locked} canRemove={!locked && r.status === "draft" && r.current_round === 0}
            maxUploadMb={session.org.settings.max_upload_mb} kind="quote" emptyText="Optional: attach a quote, estimate or screenshot of the item." />
        </CardContent>
      </Card>
    </div>
  );
}
