"use client";
// Language: TypeScript (React) — interactive panels on the expense page: decisions, comments,
// withdraw/reopen and duplicate review. Every action is authorised again in PostgreSQL.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Loader2, MessageSquare, RotateCcw, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label, Textarea } from "@/components/ui/input";
import { Alert } from "@/components/ui/card";
import { addComment, decideExpense, reopenExpense, reviewDuplicate, withdrawExpense } from "@/app/(app)/expenses/actions";
import type { ActionState } from "@/lib/actions";

function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<ActionState>, onOk?: () => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) { setError(r.error ?? "Something went wrong"); return; }
      if (r.message) toast.success(r.message);
      onOk?.();
      router.refresh();
    });
  };
  return { pending, error, run };
}

export function DecisionPanel({ expenseId, stepName, viaDelegation }: { expenseId: string; stepName: string; viaDelegation: boolean }) {
  const { pending, error, run } = useAction();
  const [comment, setComment] = useState("");
  const decide = (decision: "approved" | "rejected" | "changes_requested") => {
    if (decision !== "approved" && !comment.trim()) return toast.error("Please give a reason so the employee knows what to do.");
    run(() => decideExpense({ id: expenseId, decision, comment }), () => setComment(""));
  };
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Step: <strong className="text-foreground">{stepName}</strong>{viaDelegation && " (on behalf of a colleague who delegated to you)"}</p>
      <div className="space-y-1.5">
        <Label htmlFor="decision-comment">Comment (required to reject or return)</Label>
        <Textarea id="decision-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} />
      </div>
      {error && <Alert variant="destructive">{error}</Alert>}
      <div className="grid gap-2">
        <Button onClick={() => decide("approved")} disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <Check />} Approve</Button>
        <Button variant="outline" onClick={() => decide("changes_requested")} disabled={pending}><RotateCcw /> Return for changes</Button>
        <Button variant="destructive" onClick={() => decide("rejected")} disabled={pending}><X /> Reject</Button>
      </div>
    </div>
  );
}

export function WithdrawButton({ expenseId }: { expenseId: string }) {
  const { pending, error, run } = useAction();
  return (
    <div className="space-y-2">
      <Button variant="outline" onClick={() => { if (confirm("Withdraw this expense to edit it? Approvers will no longer see it.")) run(() => withdrawExpense(expenseId)); }} disabled={pending}>
        <Undo2 /> Withdraw to edit
      </Button>
      {error && <Alert variant="destructive">{error}</Alert>}
    </div>
  );
}

export function ReopenPanel({ expenseId }: { expenseId: string }) {
  const { pending, error, run } = useAction();
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  if (!open) return <Button variant="outline" size="sm" onClick={() => setOpen(true)}><RotateCcw /> Reopen for correction</Button>;
  return (
    <div className="space-y-2">
      <Label htmlFor="reopen-reason">Why does it need correcting?</Label>
      <Textarea id="reopen-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      {error && <Alert variant="destructive">{error}</Alert>}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => run(() => reopenExpense(expenseId, reason), () => setOpen(false))} disabled={pending || reason.trim().length < 3}>Reopen</Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}

export function CommentBox({ expenseId }: { expenseId: string }) {
  const { pending, error, run } = useAction();
  const [body, setBody] = useState("");
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (body.trim()) run(() => addComment(expenseId, body), () => setBody("")); }}>
      <Label htmlFor="comment" className="sr-only">Add a comment</Label>
      <Textarea id="comment" placeholder="Ask a question or add context…" value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} />
      {error && <Alert variant="destructive">{error}</Alert>}
      <Button type="submit" size="sm" variant="outline" disabled={pending || !body.trim()}><MessageSquare /> Add comment</Button>
    </form>
  );
}

export function DuplicateReview({ flagId, expenseId }: { flagId: string; expenseId: string }) {
  const { pending, error, run } = useAction();
  const [note, setNote] = useState("");
  return (
    <div className="mt-2 space-y-2">
      <Textarea aria-label="Review note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} className="min-h-[60px]" />
      {error && <Alert variant="destructive">{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => reviewDuplicate(flagId, expenseId, "not_duplicate", note))}>Not a duplicate</Button>
        <Button size="sm" variant="destructive" disabled={pending} onClick={() => run(() => reviewDuplicate(flagId, expenseId, "confirmed_duplicate", note))}>Confirm duplicate</Button>
      </div>
    </div>
  );
}
