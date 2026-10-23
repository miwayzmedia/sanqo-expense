// Language: TypeScript (React) — the employee's own expenses
import Link from "next/link";
import { PlusCircle, Receipt } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import type { ExpenseRow, ExpenseStatus } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { ExpenseList, Tabs } from "@/components/expenses/expense-list";

export const metadata = { title: "My expenses" };

const TABS: Array<{ key: string; label: string; statuses?: ExpenseStatus[] }> = [
  { key: "all", label: "All" },
  { key: "drafts", label: "Drafts", statuses: ["draft"] },
  { key: "action", label: "Needs changes", statuses: ["changes_requested"] },
  { key: "pending", label: "Awaiting approval", statuses: ["submitted"] },
  { key: "approved", label: "Approved", statuses: ["approved"] },
  { key: "rejected", label: "Rejected", statuses: ["rejected"] },
];

export default async function MyExpensesPage({ searchParams }: PageProps<"/expenses">) {
  const session = await requirePermission("expenses.create_own");
  const sp = await searchParams;
  const tab = TABS.find((t) => t.key === sp.tab) ?? TABS[0];
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const supabase = await createClient();
  let query = supabase.from("expense_register").select("*").eq("employee_id", session.userId).neq("status", "archived")
    .order("created_at", { ascending: false }).limit(200);
  if (tab.statuses) query = query.in("status", tab.statuses);
  if (q) query = query.or(`description.ilike.%${q.replace(/[%,()]/g, "")}%,merchant_name.ilike.%${q.replace(/[%,()]/g, "")}%,reference.ilike.%${q.replace(/[%,()]/g, "")}%`);
  const { data, error } = await query;
  const rows = (data ?? []) as ExpenseRow[];
  const { data: counts } = await supabase.from("expenses").select("status").eq("employee_id", session.userId).in("status", ["draft", "changes_requested"]);
  const n = (s: string) => (counts ?? []).filter((c: { status: string }) => c.status === s).length;

  return (
    <>
      <PageHeader title="My expenses" description="Everything you have claimed, with its approval and reimbursement status."
        actions={<Button asChild><Link href="/expenses/new"><PlusCircle /> New expense</Link></Button>} />
      {sp.discarded === "1" && <Alert variant="success" className="mb-4">Draft discarded.</Alert>}
      <Tabs base="/expenses" active={tab.key} tabs={TABS.map((t) => ({ key: t.key, label: t.label, count: t.key === "drafts" ? n("draft") : t.key === "action" ? n("changes_requested") : undefined }))} />
      <form className="mb-4 max-w-sm" role="search">
        {tab.key !== "all" && <input type="hidden" name="tab" value={tab.key} />}
        <Input name="q" type="search" defaultValue={q} placeholder="Search description, merchant or reference" aria-label="Search expenses" />
      </form>
      {error ? <Alert variant="destructive">We could not load your expenses. Please refresh.</Alert>
        : rows.length === 0 ? (
          <EmptyState icon={Receipt} title={q ? "No matches" : "Nothing here yet"}
            action={!q && <Button asChild><Link href="/expenses/new">Add your first expense</Link></Button>}>
            {q ? "Try a different search." : "Snap a receipt and Sanqo will do the typing."}
          </EmptyState>
        ) : <ExpenseList rows={rows} />}
    </>
  );
}
