// Language: TypeScript (React) — payment batch detail: items, per-employee totals and, for open
// batches, download / record-as-paid / cancel / remove actions. Paid and cancelled batches are read-only.
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { featureOn, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { UUID_RE } from "@/lib/actions";
import { formatMoney, sumMinor } from "@/lib/money";
import { formatDate, formatDateTime, todayIn } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState, KeyValue } from "@/components/ui/misc";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BatchStatusBadge, type BatchRow } from "../batch-status";
import { CancelBatchDialog, DownloadPaymentFile, RecordPaidDialog, RemoveItemButton } from "./batch-controls";

export const metadata = { title: "Payment batch" };

interface ItemRow { id: string; expense_id: string; employee_id: string; amount_minor: number; is_active: boolean; created_at: string }
interface ExpenseBits { id: string; reference: string; description: string; merchant_name: string | null; expense_date: string | null; currency: string; amount_minor: number | null }
interface Person { id: string; full_name: string; email: string }

export default async function BatchPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePermission("reimbursements.manage");
  const { id } = await params;
  const sp = await searchParams;
  if (!UUID_RE.test(id)) notFound();
  const supabase = await createClient();
  const tz = session.org.settings.timezone;

  // RLS: only users with reimbursements.manage in the current organisation can read batches
  const { data: batchData } = await supabase.from("reimbursement_batches").select("*").eq("id", id).maybeSingle();
  if (!batchData) notFound();
  const batch = batchData as BatchRow;

  // Cancelled batches keep their (now inactive) items for the record; others show active items only
  let itemsQuery = supabase.from("reimbursement_items").select("id, expense_id, employee_id, amount_minor, is_active, created_at").eq("batch_id", id);
  if (batch.status !== "cancelled") itemsQuery = itemsQuery.eq("is_active", true);
  const { data: itemData, error: itemError } = await itemsQuery.order("created_at");
  const items = (itemData ?? []) as ItemRow[];

  const employeeIds = [...new Set(items.map((i) => i.employee_id))];
  const peopleIds = [...new Set([...employeeIds, batch.created_by, batch.marked_paid_by, batch.cancelled_by].filter((x): x is string => !!x))];
  const [{ data: expData }, { data: peopleData }, { data: memberData }] = await Promise.all([
    items.length
      ? supabase.from("expense_register").select("id, reference, description, merchant_name, expense_date, currency, amount_minor").in("id", items.map((i) => i.expense_id))
      : Promise.resolve({ data: [] }),
    supabase.from("profiles").select("id, full_name, email").in("id", peopleIds),
    employeeIds.length
      ? supabase.from("memberships").select("user_id, employee_number").eq("organisation_id", batch.organisation_id).in("user_id", employeeIds)
      : Promise.resolve({ data: [] }),
  ]);
  const expenses = new Map(((expData ?? []) as ExpenseBits[]).map((e) => [e.id, e]));
  const people = new Map(((peopleData ?? []) as Person[]).map((p) => [p.id, p]));
  const numbers = new Map(((memberData ?? []) as Array<{ user_id: string; employee_number: string | null }>).map((m) => [m.user_id, m.employee_number]));
  const nameOf = (uid: string | null) => (uid ? people.get(uid)?.full_name || people.get(uid)?.email || "Unknown" : "—");

  // Per-employee totals (integer minor units in the batch currency = base currency)
  const perEmployee = employeeIds.map((uid) => {
    const mine = items.filter((i) => i.employee_id === uid);
    return { uid, name: nameOf(uid), email: people.get(uid)?.email ?? "", number: numbers.get(uid) ?? null, count: mine.length, total: sumMinor(mine.map((i) => i.amount_minor)) };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const sortedItems = [...items].sort((a, b) => nameOf(a.employee_id).localeCompare(nameOf(b.employee_id)) || a.created_at.localeCompare(b.created_at));

  const isOpen = batch.status === "open";
  const writable = session.org.access_state === "full";
  const canAct = isOpen && writable;
  const total = formatMoney(batch.total_minor, batch.currency);
  const missingExpenses = items.some((i) => !expenses.has(i.expense_id));

  return (
    <>
      <Link href="/reimbursements?tab=batches" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden /> All batches
      </Link>
      <PageHeader title={`Payment batch ${batch.reference}`}
        description={`${batch.item_count} item${batch.item_count === 1 ? "" : "s"} · ${total}`}
        actions={batch.status !== "cancelled" && items.length > 0 ? (
          <>
            <DownloadPaymentFile batchId={batch.id} />
            {isOpen && <RecordPaidDialog batchId={batch.id} reference={batch.reference} total={total} itemCount={batch.item_count} today={todayIn(tz)} disabled={!canAct} />}
            {isOpen && <CancelBatchDialog batchId={batch.id} reference={batch.reference} disabled={!canAct} />}
          </>
        ) : isOpen ? <CancelBatchDialog batchId={batch.id} reference={batch.reference} disabled={!canAct} /> : undefined} />

      <div className="space-y-5">
        {sp.created === "1" && isOpen && (
          <Alert variant="success">Batch created. Download the payment file, pay from your bank, then record the payment here.</Alert>
        )}
        {isOpen && !writable && <Alert variant="warning">This workspace is read-only. You can view and download this batch but not change it.</Alert>}
        {isOpen && !featureOn(session, "reimbursements") && (
          <Alert variant="info">The Reimbursements module is off. No new batches can be created, but you can still finish this one.</Alert>
        )}
        {isOpen && (
          <Alert variant="info">
            <strong>How payment works:</strong> Sanqo never moves money. 1) Download the payment file. 2) Pay each employee from the company bank account.
            3) Record the payment date and bank reference here, which marks the expenses as reimbursed and notifies employees.
          </Alert>
        )}
        {batch.status === "paid" && (
          <Alert variant="success">
            Recorded as paid on {formatDate(batch.paid_on)} by {nameOf(batch.marked_paid_by)}. Sanqo did not transfer funds; this is Finance&apos;s confirmation.
          </Alert>
        )}
        {batch.status === "cancelled" && (
          <Alert variant="warning">Cancelled {formatDateTime(batch.cancelled_at, tz)} by {nameOf(batch.cancelled_by)}: {batch.cancel_reason}</Alert>
        )}

        <Card>
          <CardHeader className="flex-row items-center gap-3"><CardTitle>Details</CardTitle><BatchStatusBadge status={batch.status} /></CardHeader>
          <CardContent>
            <KeyValue items={[
              ["Total", <span key="t" className="tabular font-semibold">{total}</span>],
              ["Items", String(batch.item_count)],
              ["Created", `${formatDateTime(batch.created_at, tz)} by ${nameOf(batch.created_by)}`],
              ["Payment file downloaded", batch.exported_at ? formatDateTime(batch.exported_at, tz) : "Not yet"],
              ...(batch.status === "paid" ? [
                ["Paid on", formatDate(batch.paid_on)],
                ["Method", batch.payment_method ?? "—"],
                ["Bank reference", batch.payment_reference ?? "—"],
                ["Recorded", `${formatDateTime(batch.marked_paid_at, tz)} by ${nameOf(batch.marked_paid_by)}`],
              ] as Array<[string, string]> : []),
              ["Notes", batch.notes ?? "—"],
            ]} />
          </CardContent>
        </Card>

        {itemError ? (
          <Alert variant="destructive">We couldn&apos;t load the items in this batch. Please refresh the page.</Alert>
        ) : items.length === 0 ? (
          <EmptyState title="This batch is empty">
            {isOpen ? "Every expense has been removed. Cancel the batch, or create a new one from the queue." : "There are no items to show."}
            {isOpen && <div className="mt-3"><Button asChild variant="outline" size="sm"><Link href="/reimbursements">Back to the queue</Link></Button></div>}
          </EmptyState>
        ) : (
          <>
            <Card>
              <CardHeader><CardTitle>Per employee</CardTitle></CardHeader>
              <CardContent className="p-0 sm:p-0">
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>Employee</TableHead><TableHead className="hidden sm:table-cell">Employee no.</TableHead>
                    <TableHead className="text-right">Items</TableHead><TableHead className="text-right">To pay ({batch.currency})</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {perEmployee.map((p) => (
                      <TableRow key={p.uid}>
                        <TableCell><span className="font-medium">{p.name}</span><span className="block text-xs text-muted-foreground">{p.email}</span></TableCell>
                        <TableCell className="hidden sm:table-cell">{p.number ?? "—"}</TableCell>
                        <TableCell className="tabular text-right">{p.count}</TableCell>
                        <TableCell className="tabular whitespace-nowrap text-right font-semibold">{formatMoney(p.total, batch.currency)}</TableCell>
                      </TableRow>
                    ))}
                    <TableRow className="bg-muted/40 font-semibold">
                      <TableCell>Total</TableCell><TableCell className="hidden sm:table-cell" />
                      <TableCell className="tabular text-right">{items.length}</TableCell>
                      <TableCell className="tabular whitespace-nowrap text-right">{formatMoney(sumMinor(perEmployee.map((p) => p.total)), batch.currency)}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>{batch.status === "cancelled" ? "Expenses that were in this batch" : "Expenses"}</CardTitle></CardHeader>
              <CardContent className="p-0 sm:p-0">
                {missingExpenses && (
                  <p className="px-4 pb-3 text-xs text-muted-foreground sm:px-5">Some expense details are hidden because your role can&apos;t open those expenses.</p>
                )}
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>Employee</TableHead><TableHead>Expense</TableHead><TableHead className="hidden md:table-cell">Date</TableHead>
                    <TableHead className="text-right">Amount</TableHead>{isOpen && <TableHead><span className="sr-only">Actions</span></TableHead>}
                  </TableRow></TableHeader>
                  <TableBody>
                    {sortedItems.map((i) => {
                      const e = expenses.get(i.expense_id);
                      return (
                        <TableRow key={i.id}>
                          <TableCell className="whitespace-nowrap">{nameOf(i.employee_id)}</TableCell>
                          <TableCell className="min-w-[160px]">
                            {e ? <Link href={`/expenses/${i.expense_id}`} className="font-medium text-brand hover:underline">{e.reference}</Link> : <span className="text-muted-foreground">Hidden</span>}
                            {e && <span className="block max-w-[260px] truncate text-xs text-muted-foreground">{e.description || e.merchant_name}</span>}
                          </TableCell>
                          <TableCell className="hidden whitespace-nowrap md:table-cell">{formatDate(e?.expense_date)}</TableCell>
                          <TableCell className="tabular whitespace-nowrap text-right">
                            {formatMoney(i.amount_minor, batch.currency)}
                            {e && e.currency !== batch.currency && e.amount_minor !== null && (
                              <span className="block text-xs text-muted-foreground">{formatMoney(e.amount_minor, e.currency)}</span>
                            )}
                          </TableCell>
                          {isOpen && (
                            <TableCell className="text-right">
                              <RemoveItemButton batchId={batch.id} expenseId={i.expense_id} reference={e?.reference ?? "this expense"} disabled={!canAct} />
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
