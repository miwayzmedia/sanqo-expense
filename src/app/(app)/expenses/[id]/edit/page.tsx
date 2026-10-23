// Language: TypeScript (React) — edit a draft or an expense returned for changes
import { notFound, redirect } from "next/navigation";
import { requirePermission, featureOn } from "@/lib/auth/session";
import { loadExpense } from "@/lib/queries/expense";
import { loadFormOptions } from "@/lib/queries/options";
import { minorToDecimalString } from "@/lib/money";
import { todayIn } from "@/lib/dates";
import { aiConfigured } from "@/lib/server-env";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/card";
import { ExpenseEditor, type EditorValues } from "@/components/expenses/expense-editor";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import type { SpendRequestRow } from "@/lib/types";
import { UnlinkRequestButton } from "@/components/spend-requests/request-actions";

export const metadata = { title: "Edit expense" };

export default async function EditExpensePage({ params, searchParams }: PageProps<"/expenses/[id]/edit">) {
  const sp = await searchParams;
  const session = await requirePermission("expenses.create_own");
  const { id } = await params;
  const data = await loadExpense(id);
  if (!data) notFound();
  const { record: e, row, mileage, decisions } = data;
  if (e.employee_id !== session.userId || !["draft", "changes_requested"].includes(e.status)) redirect(`/expenses/${id}`);
  const org = session.org;
  const options = await loadFormOptions();
  const lastReturn = [...decisions].reverse().find((d) => d.decision === "changes_requested");
  let request: SpendRequestRow | null = null;
  if (e.spend_request_id) {
    const supabase = await createClient();
    const { data: req } = await supabase.from("spend_request_register").select("*").eq("id", e.spend_request_id).maybeSingle();
    request = req as SpendRequestRow | null;
  }
  const initial: EditorValues = {
    description: e.description, category_id: e.category_id ?? "", merchant_name: e.merchant_name ?? "", receipt_number: e.receipt_number ?? "",
    expense_date: e.expense_date ?? todayIn(org.settings.timezone), currency: e.currency,
    amount: e.expense_type === "standard" ? minorToDecimalString(e.amount_minor, e.currency) : "",
    tax: minorToDecimalString(e.tax_minor, e.currency), paid_with: e.paid_with, department_id: e.department_id ?? "",
    cost_centre_id: e.cost_centre_id ?? "", project_id: e.project_id ?? "", is_billable: e.is_billable, justification: e.justification ?? "",
    employee_fx_rate: e.fx_source === "employee" ? String(Number(e.fx_rate)) : "",
    from_place: mileage?.from_place ?? "", to_place: mileage?.to_place ?? "", via: mileage?.via ?? "",
    is_round_trip: mileage?.is_round_trip ?? false,
    distance: mileage ? String(mileage.is_round_trip ? Number(mileage.distance) / 2 : Number(mileage.distance)) : "",
    rate_id: mileage?.rate_id ?? "", odometer_start: mileage?.odometer_start?.toString() ?? "", odometer_end: mileage?.odometer_end?.toString() ?? "",
  };
  return (
    <>
      <PageHeader title={e.expense_type === "mileage" ? "Mileage claim" : "Expense"} description={row.reference} />
      {request && (
        <Alert variant="info" className="mb-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p>{sp.from_request === "1" ? "Started from your approved request " : "Claiming against your approved request "}
              <Link href={`/spending-requests/${request.id}`} className="font-semibold underline">{request.reference} “{request.title}”</Link>:{" "}
              {formatMoney(request.approved_amount_minor, request.currency)} approved, {formatMoney(Math.max(0, request.remaining_minor ?? 0), request.currency)} not yet claimed
              {request.valid_until ? `, until ${formatDate(request.valid_until)}` : ""}. Add the receipt and check the amount before submitting.</p>
            <UnlinkRequestButton expenseId={e.id} />
          </div>
        </Alert>
      )}
      {e.status === "changes_requested" && (
        <Alert variant="warning" className="mb-5"><strong>Changes requested.</strong> {lastReturn?.comment ?? "Please update and resubmit."}</Alert>
      )}
      <ExpenseEditor mode={e.expense_type} expenseId={e.id} reference={row.reference} status={e.status} initial={initial}
        initialFlags={e.flags ?? []} documents={data.documents} options={options} baseCurrency={org.settings.base_currency}
        allowEmployeeFx={org.settings.allow_employee_fx_rates && featureOn(session, "multi_currency")}
        features={{ multi_currency: featureOn(session, "multi_currency"), projects: featureOn(session, "projects"),
                    ai: featureOn(session, "ai_receipt_scanning") && aiConfigured() }}
        maxUploadMb={org.settings.max_upload_mb} today={todayIn(org.settings.timezone)} locked={org.access_state !== "full"} />
    </>
  );
}
