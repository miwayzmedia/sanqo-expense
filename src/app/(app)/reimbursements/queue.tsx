"use client";
// Language: TypeScript (React) — reimbursement queue: approved, personally paid expenses grouped
// by employee. Finance ticks expenses and creates a payment batch (create_reimbursement_batch).
// Totals use integer minor units of the base currency; no floating-point money.
import Link from "next/link";
import { useActionState, useMemo, useState } from "react";
import { Wallet } from "lucide-react";
import { Alert, Badge } from "@/components/ui/card";
import { Label, Textarea } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import { formatMoney, sumMinor } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import type { ActionState } from "@/lib/actions";
import { createBatch } from "./actions";

export interface QueueItem {
  id: string;
  reference: string;
  description: string;
  expenseDate: string | null;
  currency: string;
  amountMinor: number | null;
  baseAmountMinor: number;
}

export interface QueueGroup {
  employeeId: string;
  name: string;
  email: string | null;
  isSelf: boolean;
  totalMinor: number;
  items: QueueItem[];
}

export function ReimbursementQueue({ groups, baseCurrency, canCreate, blockedReason }: {
  groups: QueueGroup[];
  baseCurrency: string;
  /** False when the workspace is read-only or the Reimbursements module is off */
  canCreate: boolean;
  blockedReason?: string;
}) {
  const [state, action] = useActionState(createBatch, { ok: false } as ActionState);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  // Expenses the current user may batch (never their own — the database also enforces this)
  const selectable = useMemo(() => groups.filter((g) => !g.isSelf).flatMap((g) => g.items.map((i) => i.id)), [groups]);
  const byId = useMemo(() => new Map(groups.flatMap((g) => g.items.map((i) => [i.id, i] as const))), [groups]);
  const selectedTotal = sumMinor([...selected].map((id) => byId.get(id)?.baseAmountMinor ?? 0));
  const allSelected = selectable.length > 0 && selectable.every((id) => selected.has(id));

  const toggle = (ids: string[], on: boolean) => setSelected((prev) => {
    const next = new Set(prev);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    return next;
  });

  return (
    <form action={action} className="space-y-4">
      {!canCreate && blockedReason && <Alert variant="warning">{blockedReason}</Alert>}
      {canCreate && selectable.length > 0 && (
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={allSelected}
            onChange={(e) => toggle(selectable, e.target.checked)} />
          Select everything I can batch ({selectable.length})
        </label>
      )}

      <ul className="space-y-4" aria-label="Employees awaiting reimbursement">
        {groups.map((g) => {
          const ids = g.items.map((i) => i.id);
          const groupAll = ids.every((id) => selected.has(id));
          const headingId = `emp-${g.employeeId}`;
          return (
            <li key={g.employeeId} className="overflow-hidden rounded-xl border bg-card shadow-sm" aria-labelledby={headingId}>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/40 px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  {canCreate && !g.isSelf && (
                    <input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--primary)]" checked={groupAll}
                      onChange={(e) => toggle(ids, e.target.checked)} aria-label={`Select all expenses for ${g.name}`} />
                  )}
                  <div className="min-w-0">
                    <p id={headingId} className="truncate font-semibold text-brand-dark">{g.name}
                      {g.isSelf && <Badge variant="secondary" className="ml-2">You</Badge>}</p>
                    {g.email && <p className="truncate text-xs text-muted-foreground">{g.email}</p>}
                  </div>
                </div>
                <p className="tabular text-right font-semibold">
                  {formatMoney(g.totalMinor, baseCurrency)}
                  <span className="block text-xs font-normal text-muted-foreground">{g.items.length} expense{g.items.length === 1 ? "" : "s"}</span>
                </p>
              </div>
              {g.isSelf && (
                <p className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-950">
                  These are your own expenses. Another person with reimbursement access must add them to a batch.
                </p>
              )}
              <ul className="divide-y">
                {g.items.map((i) => {
                  const inputId = `exp-${i.id}`;
                  const disabled = !canCreate || g.isSelf;
                  return (
                    <li key={i.id} className="flex items-start gap-3 px-4 py-3">
                      <input id={inputId} type="checkbox" name="expense_id" value={i.id} disabled={disabled}
                        checked={selected.has(i.id)} onChange={(e) => toggle([i.id], e.target.checked)}
                        className="mt-1 h-4 w-4 shrink-0 accent-[var(--primary)] disabled:opacity-40" />
                      <div className="min-w-0 flex-1">
                        <label htmlFor={inputId} className="block truncate text-sm font-medium">{i.description || "Expense"}</label>
                        <p className="text-xs text-muted-foreground">
                          <Link href={`/expenses/${i.id}`} className="text-brand underline underline-offset-2">{i.reference}</Link> · {formatDate(i.expenseDate)}
                        </p>
                      </div>
                      <p className="tabular shrink-0 text-right text-sm font-medium">
                        {formatMoney(i.baseAmountMinor, baseCurrency)}
                        {i.currency !== baseCurrency && i.amountMinor !== null && (
                          <span className="block text-xs font-normal text-muted-foreground">{formatMoney(i.amountMinor, i.currency)}</span>
                        )}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>

      {canCreate && (
        <div className="sticky bottom-20 z-20 space-y-3 rounded-xl border bg-card p-4 shadow-lg lg:bottom-4">
          <p className="text-sm" aria-live="polite">
            <strong>{selected.size}</strong> selected · <strong className="tabular">{formatMoney(selectedTotal, baseCurrency)}</strong>
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="batch-notes">Notes for this batch (optional)</Label>
            <Textarea id="batch-notes" name="notes" maxLength={1000} rows={2} className="min-h-[60px]"
              placeholder="e.g. Month-end run, October" />
          </div>
          {state.error && <Alert variant="destructive">{state.error}</Alert>}
          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton disabled={selected.size === 0} pendingText="Creating batch…"><Wallet /> Create payment batch</SubmitButton>
            <p className="text-xs text-muted-foreground">Creating a batch does not pay anyone. You pay from your bank, then record the payment here.</p>
          </div>
        </div>
      )}
    </form>
  );
}
