"use client";
// Language: TypeScript (React) — reusable "confirm with a reason" dialog for platform actions.
// Every platform action needs a recorded reason (≥ 5 characters, enforced again in PostgreSQL)
// and is visible to the affected company, so the dialog says so. The dialog closes and a toast
// appears only after the Server Action reports success; errors stay inside the dialog.
import { useActionState, useId, useState } from "react";
import { toast } from "sonner";
import { Alert } from "@/components/ui/card";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Label, Textarea } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

export function ActionDialog({
  action, hidden, title, description, triggerLabel, triggerVariant = "outline", triggerSize = "sm", submitLabel,
  destructive = false, disabled = false, children, reasonHint, triggerAriaLabel,
}: {
  action: ServerAction;
  /** Hidden form fields (e.g. organisation id, feature code, target status) */
  hidden: Record<string, string>;
  title: string;
  description: React.ReactNode;
  triggerLabel: React.ReactNode;
  triggerVariant?: ButtonProps["variant"];
  triggerSize?: ButtonProps["size"];
  submitLabel: string;
  destructive?: boolean;
  disabled?: boolean;
  /** Extra fields rendered above the reason (selects, inputs) */
  children?: React.ReactNode;
  reasonHint?: string;
  triggerAriaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const reasonId = useId();
  // Wrap the Server Action so success closes the dialog without a state-syncing effect.
  const [state, formAction] = useActionState<ActionState, FormData>(async (prev, fd) => {
    const r = await action(prev, fd);
    if (r.ok) {
      toast.success(r.message ?? "Saved");
      setOpen(false);
    }
    return r;
  }, { ok: false });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant={triggerVariant} size={triggerSize} disabled={disabled} aria-label={triggerAriaLabel}>{triggerLabel}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild><div className="space-y-2">{description}</div></DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-4">
          {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          {children}
          <div className="space-y-1.5">
            <Label htmlFor={reasonId}>Reason <span aria-hidden className="text-destructive">*</span></Label>
            <Textarea id={reasonId} name="reason" required minLength={5} maxLength={500} aria-describedby={`${reasonId}-hint`}
              placeholder="e.g. Support ticket #1234 — customer asked us to…" />
            <p id={`${reasonId}-hint`} className="text-xs text-muted-foreground">
              {reasonHint ?? "At least 5 characters. Recorded in the platform audit log and shown in the company's own audit trail."}
            </p>
          </div>
          {!state.ok && state.error && <Alert variant="destructive">{state.error}</Alert>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild><Button type="button" variant="ghost">Cancel</Button></DialogClose>
            <SubmitButton variant={destructive ? "destructive" : "default"} pendingText="Saving…">{submitLabel}</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
