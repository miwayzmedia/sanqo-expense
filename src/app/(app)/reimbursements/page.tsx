// Language: TypeScript (React) — Reimbursements: the queue of approved, personally paid expenses
// (grouped by employee, batched by Finance) and the list of payment batches.
// Sanqo never moves money: a batch is a list to pay from the company bank; "paid" is recorded afterwards.
import Link from "next/link";
import { CheckCircle2, Wallet } from "lucide-react";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney, sumMinor } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import type { ExpenseRow } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/card";
import { EmptyState, Stat } from "@/components/ui/misc";
import { Tabs } from "@/components/expenses/expense-list";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ReimbursementQueue, type QueueGroup } from "./queue";
import { BatchStatusBadge, type BatchRow } from "./batch-status";

export const metadata = { title: "Reimbursements" };

type QueueExpense = Pick<ExpenseRow, "id" | "reference" | "employee_id" | "employee_name" | "employee_email" | "description" |
  "merchant_name" | "expense_date" | "currency" | "amount_minor" | "base_currency" | "base_amount_minor">;

export default async function ReimbursementsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("reimbursements.manage");
  const sp = await searchParams;
  const tab = sp.tab === "batches" ? "batches" : "all";
  const supabase = await createClient();
  const base = session.org.settings.base_currency;
  const tz = session.org.settings.timezone;
  const moduleOn = featureOn(session, "reimbursements");
  const writable = session.org.access_state === "full";

  // Queue: approved + paid personally + not yet in a batch. RLS limits rows to what the user may see.
  const [{ data: queueData, error: queueError }, { data: batchData, error: batchError }, { count: openCount }] = await Promise.all([
    supabase.from("expense_register")
      .select("id, reference, employee_id, employee_name, employee_email, description, merchant_name, expense_date, currency, amount_minor, base_currency, base_amount_minor")
      .eq("status", "approved").eq("reimbursement_status", "unpaid").eq("paid_with", "personal_funds")
      .order("employee_name", { ascending: true }).order("expense_date", { ascending: true }).limit(1000),
    tab === "batches"
      ? supabase.from("reimbursement_batches").select("*").order("created_at", { ascending: false }).limit(200)
      : Promise.resolve({ data: [] as BatchRow[], error: null }),
    supabase.from("reimbursement_batches").select("id", { count: "exact", head: true }).eq("status", "open"),
  ]);

  // Group the queue by employee with base-currency totals (integer minor units)
  const rows = (queueData ?? []) as QueueExpense[];
  const groupMap = new Map<string, QueueGroup>();
  for (const r of rows) {
    if (r.base_amount_minor === null || r.base_currency !== base) continue; // defensive: totals are base currency only
    const g = groupMap.get(r.employee_id) ?? {
      employeeId: r.employee_id, name: r.employee_name || r.employee_email || "Unknown", email: r.employee_email,
      isSelf: r.employee_id === session.userId, totalMinor: 0, items: [],
    };
    g.items.push({ id: r.id, reference: r.reference, description: r.description || r.merchant_name || "", expenseDate: r.expense_date,
      currency: r.currency, amountMinor: r.amount_minor, baseAmountMinor: r.base_amount_minor });
    g.totalMinor = sumMinor([g.totalMinor, r.base_amount_minor]);
    groupMap.set(r.employee_id, g);
  }
  const groups = [...groupMap.values()].sort((a, b) => a.name.localeCompare(b.name));
  const queueTotal = sumMinor(groups.map((g) => g.totalMinor));
  const queueCount = groups.reduce((n, g) => n + g.items.length, 0);
  const batches = (batchData ?? []) as BatchRow[];

  const blockedReason = !moduleOn
    ? "The Reimbursements module is turned off, so new payment batches can't be created. Existing batches stay available to view and export."
    : !writable ? "This workspace is read-only, so new payment batches can't be created." : undefined;

  return (
    <>
      <PageHeader title="Reimbursements"
        description="Pay back employees for approved expenses they paid personally. Sanqo doesn't move money: you pay from your bank and record the payment here." />

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <Stat label="Waiting to be batched" value={formatMoney(queueTotal, base)} hint={`${queueCount} expense${queueCount === 1 ? "" : "s"} · ${groups.length} employee${groups.length === 1 ? "" : "s"}`} tone="mint" />
        <Stat label="Open batches" value={openCount ?? 0} hint="Created, not yet recorded as paid" href="/reimbursements?tab=batches" tone={(openCount ?? 0) > 0 ? "warn" : "default"} />
        <Stat label="Base currency" value={base} hint="All totals use the rate fixed at submission" />
      </div>

      <Tabs base="/reimbursements" active={tab}
        tabs={[{ key: "all", label: "Queue", count: queueCount }, { key: "batches", label: "Batches" }]} />

      {tab === "all" ? (
        <section aria-label="Reimbursement queue">
          {!has(session, "expenses.view_all") && (
            <Alert variant="info" className="mb-4">
              You can only see expenses your role lets you open. Ask a Company Admin for &ldquo;View all expenses&rdquo; to see the full queue.
            </Alert>
          )}
          {queueError ? (
            <Alert variant="destructive">We couldn&apos;t load the queue. Please refresh the page.</Alert>
          ) : groups.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="Nothing to reimburse">
              Approved expenses paid with personal funds appear here until they&apos;re added to a payment batch.
            </EmptyState>
          ) : (
            <ReimbursementQueue groups={groups} baseCurrency={base} canCreate={moduleOn && writable} blockedReason={blockedReason} />
          )}
        </section>
      ) : (
        <section aria-label="Payment batches">
          {batchError ? (
            <Alert variant="destructive">We couldn&apos;t load the batches. Please refresh the page.</Alert>
          ) : batches.length === 0 ? (
            <EmptyState icon={Wallet} title="No payment batches yet">Create one from the queue.</EmptyState>
          ) : (
            <>
              {/* Mobile: cards */}
              <ul className="space-y-2 md:hidden">
                {batches.map((b) => (
                  <li key={b.id}>
                    <Link href={`/reimbursements/${b.id}`} className="block rounded-xl border bg-card p-3 shadow-sm active:bg-muted">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium">{b.reference}</p>
                          <p className="text-xs text-muted-foreground">{b.item_count} item{b.item_count === 1 ? "" : "s"} · created {formatDateTime(b.created_at, tz)}</p>
                        </div>
                        <p className="tabular shrink-0 font-semibold">{formatMoney(b.total_minor, b.currency)}</p>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <BatchStatusBadge status={b.status} />
                        {b.status === "paid" && <span>Paid {formatDate(b.paid_on)} · ref {b.payment_reference}</span>}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              {/* Desktop: table */}
              <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>Reference</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Items</TableHead>
                    <TableHead className="text-right">Total</TableHead><TableHead>Created</TableHead><TableHead>Paid on</TableHead><TableHead>Payment reference</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {batches.map((b) => (
                      <TableRow key={b.id}>
                        <TableCell className="whitespace-nowrap font-medium"><Link href={`/reimbursements/${b.id}`} className="text-brand hover:underline">{b.reference}</Link></TableCell>
                        <TableCell><BatchStatusBadge status={b.status} /></TableCell>
                        <TableCell className="tabular text-right">{b.item_count}</TableCell>
                        <TableCell className="tabular whitespace-nowrap text-right">{formatMoney(b.total_minor, b.currency)}</TableCell>
                        <TableCell className="whitespace-nowrap">{formatDateTime(b.created_at, tz)}</TableCell>
                        <TableCell className="whitespace-nowrap">{b.status === "paid" ? formatDate(b.paid_on) : "—"}</TableCell>
                        <TableCell className="max-w-[220px] truncate">{b.payment_reference ?? "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
