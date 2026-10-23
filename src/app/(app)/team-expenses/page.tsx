// Language: TypeScript (React) — team (direct reports) or company-wide expenses, with filters
import { Files } from "lucide-react";
import { requirePermission, has } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadFormOptions } from "@/lib/queries/options";
import type { ExpenseRow } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/ui/misc";
import { ExpenseList } from "@/components/expenses/expense-list";
import { FilterBar } from "@/components/filter-bar";

export const metadata = { title: "Team & company expenses" };

export default async function TeamExpensesPage({ searchParams }: PageProps<"/team-expenses">) {
  const session = await requirePermission("expenses.view_all", "expenses.view_team");
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const supabase = await createClient();
  const all = has(session, "expenses.view_all");
  let query = supabase.from("expense_register").select("*").not("status", "in", "(draft,archived)").order("submitted_at", { ascending: false }).limit(300);
  if (!all) {
    const { data: reports } = await supabase.from("memberships").select("user_id").eq("manager_user_id", session.userId);
    query = query.in("employee_id", (reports ?? []).map((r: { user_id: string }) => r.user_id));
  }
  if (s("status") === "awaiting_reimbursement") query = query.eq("status", "approved").in("reimbursement_status", ["unpaid", "scheduled"]);
  else if (s("status")) query = query.eq("status", s("status"));
  if (s("employee_id")) query = query.eq("employee_id", s("employee_id"));
  if (s("category_id")) query = query.eq("category_id", s("category_id"));
  if (s("cost_centre_id")) query = query.eq("cost_centre_id", s("cost_centre_id"));
  if (s("project_id")) query = query.eq("project_id", s("project_id"));
  if (/^\d{4}-\d{2}-\d{2}$/.test(s("from"))) query = query.gte("expense_date", s("from"));
  if (/^\d{4}-\d{2}-\d{2}$/.test(s("to"))) query = query.lte("expense_date", s("to"));
  if (s("flagged") === "1") query = query.gt("flag_count", 0);
  const [{ data }, options] = await Promise.all([query, loadFormOptions({ people: true, inactive: true })]);
  const rows = (data ?? []) as ExpenseRow[];
  return (
    <>
      <PageHeader title={all ? "Company expenses" : "My team's expenses"}
        description={all ? "Every submitted expense in the company." : "Expenses submitted by people who report to you."} />
      <FilterBar options={options} values={Object.fromEntries(["status", "employee_id", "category_id", "cost_centre_id", "project_id", "from", "to", "flagged"].map((k) => [k, s(k)]))} />
      {rows.length === 0 ? <EmptyState icon={Files} title="No expenses match">Change the filters or check back later.</EmptyState> : <ExpenseList rows={rows} showEmployee />}
    </>
  );
}
