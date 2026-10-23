"use client";
// Language: TypeScript (React) — actions on an open payment batch: download the payment file,
// record the payment (an explicit confirmation that money moved outside Sanqo), cancel the batch,
// and remove single items. Every action is re-authorised by PostgreSQL.
import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Ban, Download, Landmark, Loader2, X } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { cancelBatch, recordPaid, removeItem } from "../actions";

type FormAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/** Wrap a form action so success closes the dialog, toasts and refreshes server data. */
function useDialogAction(fn: FormAction, close: () => void) {
  const router = useRouter();
  return useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await fn(prev, fd);
    if (r.ok) {
      if (r.message) toast.success(r.message);
      close();
      router.refresh();
    }
    return r;
  }, { ok: false } as ActionState);
}

/** Plain download link (works without JavaScript); refreshes afterwards to show the export time. */
export function DownloadPaymentFile({ batchId }: { batchId: string }) {
  const router = useRouter();
  return (
    <Button asChild variant="outline">
      <a href={`/api/reimbursements/${batchId}/export`} download onClick={() => setTimeout(() => router.refresh(), 2000)}>
        <Download /> Download payment file (CSV)
      </a>
    </Button>
  );
}

const METHODS = ["Bank transfer", "Faster Payments", "BACS", "CHAPS", "SEPA transfer", "Payroll", "Cheque"];

export function RecordPaidDialog({ batchId, reference, total, itemCount, today, disabled }: {
  batchId: string; reference: string; total: string; itemCount: number; today: string; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [state, action] = useDialogAction(recordPaid, () => { setOpen(false); setConfirmed(false); });
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setConfirmed(false); }}>
      <DialogTrigger asChild>
        <Button disabled={disabled || itemCount === 0}><Landmark /> Record as paid</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record {reference} as paid</DialogTitle>
          <DialogDescription>
            Sanqo does not send money. Only record this once {total} ({itemCount} expense{itemCount === 1 ? "" : "s"}) has been paid to the
            employees in this batch from your company bank account. Employees will be notified and the expenses marked as reimbursed.
            This can&apos;t be undone.
          </DialogDescription>
        </DialogHeader>
        <form action={action} className="space-y-4">
          <input type="hidden" name="batch_id" value={batchId} />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="paid_on">Payment date</Label>
              <Input id="paid_on" name="paid_on" type="date" required max={today} defaultValue={today} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="payment_method">Method</Label>
              <Input id="payment_method" name="payment_method" list="payment-methods" maxLength={60} defaultValue="Bank transfer" />
              <datalist id="payment-methods">{METHODS.map((m) => <option key={m} value={m} />)}</datalist>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="payment_reference">Bank or payment reference</Label>
            <Input id="payment_reference" name="payment_reference" required minLength={2} maxLength={120} placeholder="As shown on your bank statement" />
          </div>
          <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            <input type="checkbox" name="confirm" required checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]" />
            <span>I confirm this payment was made from the company bank account outside Sanqo.</span>
          </label>
          {state.error && <Alert variant="destructive">{state.error}</Alert>}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild><Button type="button" variant="ghost">Back</Button></DialogClose>
            <SubmitButton disabled={!confirmed} pendingText="Recording…">Record payment</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CancelBatchDialog({ batchId, reference, disabled }: { batchId: string; reference: string; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useDialogAction(cancelBatch, () => setOpen(false));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" className="text-destructive" disabled={disabled}><Ban /> Cancel batch</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancel {reference}?</DialogTitle>
          <DialogDescription>
            Every expense in this batch goes back to the reimbursement queue. The cancelled batch is kept for the audit trail and can&apos;t be reopened.
          </DialogDescription>
        </DialogHeader>
        <form action={action} className="space-y-4">
          <input type="hidden" name="batch_id" value={batchId} />
          <div className="space-y-1.5">
            <Label htmlFor="cancel_reason">Reason</Label>
            <Textarea id="cancel_reason" name="reason" required minLength={3} maxLength={500} placeholder="e.g. Created by mistake" />
          </div>
          {state.error && <Alert variant="destructive">{state.error}</Alert>}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild><Button type="button" variant="ghost">Keep batch</Button></DialogClose>
            <SubmitButton variant="destructive" pendingText="Cancelling…">Cancel batch</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RemoveItemButton({ batchId, expenseId, reference, disabled }: { batchId: string; expenseId: string; reference: string; disabled: boolean }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Button type="button" size="sm" variant="ghost" disabled={disabled || pending} aria-label={`Remove ${reference} from this batch`}
      onClick={() => {
        if (!confirm(`Remove ${reference} from this batch? It will go back to the reimbursement queue.`)) return;
        start(async () => {
          const r = await removeItem(batchId, expenseId);
          if (!r.ok) toast.error(r.error ?? "Could not remove the expense");
          else { toast.success(r.message ?? "Removed"); router.refresh(); }
        });
      }}>
      {pending ? <Loader2 className="animate-spin" /> : <X />} Remove
    </Button>
  );
}
