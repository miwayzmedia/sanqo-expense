// Language: TypeScript (React) — home: what needs attention, my recent expenses, company snapshot
import Link from "next/link";
import { CheckCircle2, PlusCircle, Receipt, Sparkles } from "lucide-react";
import { requireOrgSession, has, featureOn } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import type { ExpenseRow } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Alert, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState, Stat } from "@/components/ui/misc";
import { ExpenseList } from "@/components/expenses/expense-list";
import { BarList } from "@/components/charts";

export const metadata = { title: "Home" };

interface Summary {
  currency: string;
  totals: Record<string, number>;
  by_category: Array<{ label: string | null; total_minor: number; count: number }>;
  by_month: Array<{ month: string; total_minor: number; count: number }>;
}

export default async function DashboardPage({ searchParams }: PageProps<"/dashboard">) {
  const session = await requireOrgSession();
  const sp = await searchParams;
  const supabase = await createClient();
  const cur = session.org.settings.base_currency;
  const companyView = has(session, "reports.view_all");
  const [{ data: mine }, { data: mineSummary }, { data: companySummary }, { count: expenseQueue }] = await Promise.all([
    supabase.from("expense_register").select("*").eq("employee_id", session.userId).neq("status", "archived").order("updated_at", { ascending: false }).limit(5),
    supabase.rpc("dashboard_summary", { p_filters: { scope: "mine" } }),
    companyView ? supabase.rpc("dashboard_summary", { p_filters: {} }) : Promise.resolve({ data: null }),
    has(session, "expenses.approve") ? supabase.from("my_approval_queue").select("id", { count: "exact", head: true }) : Promise.resolve({ count: 0 }),
  ]);
  const { count: requestQueue } = has(session, "expenses.approve") && featureOn(session, "spend_requests")
    ? await supabase.from("my_spend_request_queue").select("id", { count: "exact", head: true }) : { count: 0 };
  const queue = (expenseQueue ?? 0) + (requestQueue ?? 0);
  const m = (mineSummary as Summary | null)?.totals ?? {};
  const c = companySummary as Summary | null;
  const { count: actionCount } = await supabase.from("expenses").select("id", { count: "exact", head: true })
    .eq("employee_id", session.userId).in("status", ["draft", "changes_requested"]);
  const first = session.fullName.split(" ")[0];

  return (
    <div className="space-y-8">
      <PageHeader title={`Hello, ${first}`} description={session.org.organisation.name}
        actions={has(session, "expenses.create_own") && session.org.access_state === "full" ? <Button asChild size="lg"><Link href="/expenses/new"><PlusCircle /> New expense</Link></Button> : undefined} />
      {sp.welcome === "1" && (
        <Alert variant="info"><p className="flex items-center gap-2 font-medium"><Sparkles className="h-4 w-4" /> Your workspace is ready.</p>
          <p className="mt-1">Next steps: <Link className="underline" href="/settings/members">invite your team</Link>, review <Link className="underline" href="/settings/categories">categories</Link> and <Link className="underline" href="/settings/workflows">approval rules</Link>, then add your first expense.</p></Alert>
      )}
      {sp.joined === "1" && <Alert variant="success">Welcome to {session.org.organisation.name}!</Alert>}
      {sp.denied === "1" && <Alert variant="warning">You don&apos;t have permission to open that page.</Alert>}

      <section aria-labelledby="mine-h" className="space-y-3">
        <h2 id="mine-h" className="sr-only">My expenses</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Needs my attention" value={actionCount ?? 0} hint="Drafts and returned expenses" href="/expenses?tab=drafts" tone={(actionCount ?? 0) > 0 ? "warn" : "default"} />
          <Stat label="Awaiting approval" value={formatMoney(m.pending_minor ?? 0, cur)} hint={`${m.pending_count ?? 0} expenses`} href="/expenses?tab=pending" />
          <Stat label="Owed to me" value={formatMoney(m.awaiting_reimbursement_minor ?? 0, cur)} hint="Approved, not yet reimbursed" tone="mint" />
          {has(session, "expenses.approve")
            ? <Stat label="Waiting for my approval" value={queue ?? 0} href="/approvals" tone={(queue ?? 0) > 0 ? "warn" : "default"} />
            : <Stat label="Reimbursed to me" value={formatMoney(m.reimbursed_minor ?? 0, cur)} />}
        </div>
      </section>

      <section aria-labelledby="recent-h">
        <div className="mb-3 flex items-center justify-between"><h2 id="recent-h" className="text-lg font-semibold">Recent expenses</h2>
          <Link href="/expenses" className="text-sm font-medium text-brand hover:underline">View all</Link></div>
        {(mine ?? []).length === 0
          ? <EmptyState icon={Receipt} title="No expenses yet" action={<Button asChild><Link href="/expenses/new">Add an expense</Link></Button>}>Photograph a receipt to get started.</EmptyState>
          : <ExpenseList rows={(mine ?? []) as ExpenseRow[]} />}
      </section>

      {c && (
        <section aria-labelledby="company-h" className="space-y-3">
          <h2 id="company-h" className="text-lg font-semibold">Company snapshot</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Pending approval" value={formatMoney(c.totals.pending_minor, cur)} hint={`${c.totals.pending_count} expenses · ${c.totals.flagged_count} with checks`} href="/team-expenses?status=submitted" />
            <Stat label="Approved" value={formatMoney(c.totals.approved_minor, cur)} hint={`${c.totals.approved_count} expenses`} />
            <Stat label="Awaiting reimbursement" value={formatMoney(c.totals.awaiting_reimbursement_minor, cur)} href={featureOn(session, "reimbursements") && has(session, "reimbursements.manage") ? "/reimbursements" : undefined} tone="mint" />
            <Stat label="Reimbursed" value={formatMoney(c.totals.reimbursed_minor, cur)} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card><CardHeader><CardTitle>Spend by category</CardTitle></CardHeader><CardContent>
              <BarList currency={cur} items={c.by_category.slice(0, 8).map((x) => ({ label: x.label ?? "Uncategorised", value: x.total_minor }))} /></CardContent></Card>
            <Card><CardHeader><CardTitle>Spend by month</CardTitle></CardHeader><CardContent>
              <BarList currency={cur} items={c.by_month.slice(-6).map((x) => ({ label: x.month, value: x.total_minor }))} /></CardContent></Card>
          </div>
          <p className="text-xs text-muted-foreground">Totals are in {cur} using the exchange rate fixed at submission. Spend = submitted + approved; drafts, rejected and discarded expenses are excluded.</p>
        </section>
      )}
      {!c && (queue ?? 0) === 0 && has(session, "expenses.approve") && (
        <EmptyState icon={CheckCircle2} title="No approvals waiting">We&apos;ll notify you when someone submits an expense for you.</EmptyState>
      )}
    </div>
  );
}
