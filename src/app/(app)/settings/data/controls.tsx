"use client";
// Language: TypeScript (React) — interactive controls on the Data, privacy & email page:
// retention period forms, the two-step permanent-deletion dialog, and email Retry buttons.
import { useActionState, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertTriangle, Loader2, RotateCw, Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { purgeExpense, retryDelivery, updateRetention } from "./actions";

export function RetentionForm({ recordType, label, help, years, notes, disabled }: {
  recordType: string; label: string; help: string; years: number; notes: string; disabled: boolean;
}) {
  const [state, action] = useActionState(updateRetention, { ok: false } as ActionState);
  useEffect(() => { if (state.ok && state.message) toast.success(state.message); }, [state]);
  const id = `ret-${recordType}`;
  return (
    <form action={action} className="space-y-3 rounded-lg border p-3 sm:p-4">
      <input type="hidden" name="record_type" value={recordType} />
      <div>
        <p className="font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{help}</p>
      </div>
      <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
        <legend className="sr-only">{label}</legend>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-years`}>Keep for (years)</Label>
          <Input id={`${id}-years`} name="retain_years" type="number" inputMode="numeric" min={1} max={30} step={1} defaultValue={years} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-notes`}>Notes</Label>
          <Input id={`${id}-notes`} name="notes" defaultValue={notes} maxLength={500} placeholder="e.g. Agreed with our accountant" />
        </div>
        <SubmitButton size="sm" variant="outline" disabled={disabled} pendingText="Saving…">Save</SubmitButton>
      </fieldset>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
    </form>
  );
}

/**
 * Permanent deletion needs two deliberate steps: typing the expense reference and recording
 * a reason (stored in the audit trail). Nothing can be recovered afterwards.
 */
export function PurgeButton({ expenseId, reference, disabled }: { expenseId: string; reference: string; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const confirmed = typed.trim().toUpperCase() === reference.toUpperCase() && reason.trim().length >= 5;

  const reset = (o: boolean) => {
    setOpen(o);
    if (!o) { setTyped(""); setReason(""); setError(null); }
  };
  const purge = () => start(async () => {
    setError(null);
    const r = await purgeExpense(expenseId, reason);
    if (!r.ok) { setError(r.error ?? "Could not delete the expense"); return; }
    toast.success(r.message ?? "Expense permanently deleted");
    reset(false);
  });

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost" className="text-destructive" disabled={disabled} aria-label={`Delete ${reference} permanently`}>
          <Trash2 /> Delete permanently
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive"><AlertTriangle className="h-5 w-5" aria-hidden /> Permanently delete {reference}?</DialogTitle>
          <DialogDescription>
            This deletes the expense, its receipts and files, comments, approval history and duplicate checks for good.
            <strong className="text-foreground"> It cannot be undone and Sanqo cannot recover it.</strong> Only an audit entry
            recording the deletion and your reason is kept.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={`purge-ref-${expenseId}`}>Type <span className="font-mono">{reference}</span> to confirm</Label>
            <Input id={`purge-ref-${expenseId}`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`purge-reason-${expenseId}`}>Reason (at least 5 characters, kept in the audit trail)</Label>
            <Textarea id={`purge-reason-${expenseId}`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500}
              placeholder="e.g. Retention period of 6 years has ended" />
          </div>
        </div>
        {error && <Alert variant="destructive">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button variant="destructive" onClick={purge} disabled={!confirmed || pending}>
            {pending && <Loader2 className="animate-spin" />} Delete permanently
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function RetryButton({ id, to, disabled }: { id: string; to: string; disabled: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button size="sm" variant="outline" disabled={disabled || pending} aria-label={`Retry email to ${to}`}
        onClick={() => start(async () => {
          setError(null);
          const r = await retryDelivery(id);
          if (r.ok) toast.success(r.message ?? "Email queued again");
          else setError(r.error ?? "Could not retry this email");
        })}>
        {pending ? <Loader2 className="animate-spin" /> : <RotateCw />} Retry
      </Button>
      {error && <p role="alert" className="max-w-[12rem] text-right text-xs text-destructive">{error}</p>}
    </div>
  );
}
