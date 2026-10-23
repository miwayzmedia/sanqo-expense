// Language: TypeScript (React) — new mileage claim (draft is created on first save)
import { redirect } from "next/navigation";
import { requirePermission, featureOn } from "@/lib/auth/session";
import { loadFormOptions } from "@/lib/queries/options";
import { todayIn } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { ExpenseEditor, type EditorValues } from "@/components/expenses/expense-editor";

export const metadata = { title: "New mileage claim" };

export default async function NewMileagePage() {
  const session = await requirePermission("expenses.create_own");
  if (!featureOn(session, "mileage")) redirect("/expenses/new");
  const org = session.org;
  const options = await loadFormOptions();
  const mileageCat = options.categories.find((c) => c.name.toLowerCase() === "mileage");
  const initial: EditorValues = {
    description: "", category_id: mileageCat?.id ?? "", merchant_name: "", receipt_number: "", expense_date: todayIn(org.settings.timezone),
    currency: org.settings.base_currency, amount: "", tax: "", paid_with: "personal_funds",
    department_id: org.membership.department_id ?? "", cost_centre_id: org.membership.cost_centre_id ?? "", project_id: "",
    is_billable: false, justification: "", employee_fx_rate: "", from_place: "", to_place: "", via: "", is_round_trip: false,
    distance: "", rate_id: options.mileageRates.find((r) => r.unit === org.settings.mileage_unit)?.id ?? options.mileageRates[0]?.id ?? "",
    odometer_start: "", odometer_end: "",
  };
  return (
    <>
      <PageHeader title="New mileage claim" description="Rates and allowances are set by your company." />
      <ExpenseEditor mode="mileage" expenseId={null} reference={null} status="draft" initial={initial} initialFlags={[]} documents={[]}
        options={options} baseCurrency={org.settings.base_currency} allowEmployeeFx={false}
        features={{ multi_currency: featureOn(session, "multi_currency"), projects: featureOn(session, "projects"), ai: false }}
        maxUploadMb={org.settings.max_upload_mb} today={todayIn(org.settings.timezone)} locked={org.access_state !== "full"} />
    </>
  );
}
