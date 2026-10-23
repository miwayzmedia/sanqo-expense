"use client";
// Language: TypeScript (React) — interactive panels on the spending request page: approver
// decision, withdraw, end early, claim as an expense and comments. Every action is
// authorised again in PostgreSQL; buttons are shown only as a convenience.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Ban, Check, Loader2, MessageSquare, Receipt, RotateCcw, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label, Textarea } from "@/components/ui/input";
import { Alert } from "@/components/ui/card";
import type { ActionState } from "@/lib/actions";
import {
  commentOnSpendRequest, createExpenseFromRequest, decideSpendRequest, endSpendRequest, unlinkExpenseFromRequest,
  withdrawSpendRequest,
} from "@/app/(app)/spending-requests/actions";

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

export function RequestDecisionPanel({ requestId, stepName, viaDelegation }: { requestId: string; stepName: string; viaDelegation: boolean }) {
  const { pending, error, run } = useAction();
  const [comment, setComment] = useState("");
  const decide = (decision: "approved" | "rejected" | "changes_requested") => {
    if (decision !== "approved" && !comment.trim()) return toast.error("Please give a reason so the requester knows what to do.");
    run(() => decideSpendRequest({ id: requestId, decision, comment }), () => setComment(""));
  };
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Step: <strong className="text-foreground">{stepName}</strong>
        {viaDelegation && " (on behalf of a colleague who delegated to you)"}</p>
      <div className="space-y-1.5">
        <Label htmlFor="request-decision-comment">Comment (required to reject or return)</Label>
        <Textarea id="request-decision-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} />
      </div>
      {error && <Alert variant="destructive">{error}</Alert>}
      <div className="grid gap-2">
        <Button onClick={() => decide("approved")} disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <Check />} Approve</Button>
        <Button variant="outline" onClick={() => decide("changes_requested")} disabled={pending}><RotateCcw /> Request changes</Button>
        <Button variant="destructive" onClick={() => decide("rejected")} disabled={pending}><X /> Reject</Button>
      </div>
    </div>
  );
}

export function WithdrawRequestButton({ requestId, approved }: { requestId: string; approved: boolean }) {
  const { pending, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (!open) return <Button variant="outline" onClick={() => setOpen(true)}><Undo2 /> {approved ? "Cancel request" : "Withdraw"}</Button>;
  return (
    <div className="w-full max-w-md space-y-2 rounded-lg border bg-card p-3">
      <Label htmlFor="withdraw-reason">{approved ? "Cancel this approved request? The reserved money is released." : "Withdraw this request? Approvers will no longer see it."}</Label>
      <Textarea id="withdraw-reason" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} className="min-h-[60px]" />
      {error && <Alert variant="destructive">{error}</Alert>}
      <div className="flex gap-2">
        <Button size="sm" variant="destructive" disabled={pending} onClick={() => run(() => withdrawSpendRequest(requestId, reason), () => setOpen(false))}>
          {pending ? <Loader2 className="animate-spin" /> : <Undo2 />} {approved ? "Cancel request" : "Withdraw request"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep it</Button>
      </div>
    </div>
  );
}

export function EndRequestPanel({ requestId, byFinance }: { requestId: string; byFinance: boolean }) {
  const { pending, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (!open) return <Button variant="outline" size="sm" onClick={() => setOpen(true)}><Ban /> End approval now</Button>;
  return (
    <div className="space-y-2">
      <Label htmlFor="end-reason">{byFinance ? "Why is this approval being ended?" : "Why don't you need the rest?"}</Label>
      <Textarea id="end-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
      <p className="text-xs text-muted-foreground">Expenses already claimed stay as they are. Anything not yet claimed stops being reserved in the budget.</p>
      {error && <Alert variant="destructive">{error}</Alert>}
      <div className="flex gap-2">
        <Button size="sm" variant="destructive" disabled={pending || reason.trim().length < 3}
          onClick={() => run(() => endSpendRequest(requestId, reason), () => setOpen(false))}>End approval</Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}

export function ClaimButton({ requestId }: { requestId: string }) {
  const { pending, error, run } = useAction();
  return (
    <div className="space-y-2">
      <Button onClick={() => run(() => createExpenseFromRequest(requestId))} disabled={pending}>
        {pending ? <Loader2 className="animate-spin" /> : <Receipt />} Create expense from request
      </Button>
      {error && <Alert variant="destructive">{error}</Alert>}
    </div>
  );
}

export function UnlinkRequestButton({ expenseId }: { expenseId: string }) {
  const { pending, error, run } = useAction();
  return (
    <span className="inline-flex flex-col gap-1">
      <Button size="sm" variant="ghost" disabled={pending}
        onClick={() => { if (confirm("Remove the link to this spending request? The expense will need normal approval without the pre-approval.")) run(() => unlinkExpenseFromRequest(expenseId)); }}>
        Remove link
      </Button>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </span>
  );
}

export function RequestCommentBox({ requestId }: { requestId: string }) {
  const { pending, error, run } = useAction();
  const [body, setBody] = useState("");
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (body.trim()) run(() => commentOnSpendRequest(requestId, body), () => setBody("")); }}>
      <Label htmlFor="request-comment" className="sr-only">Add a comment</Label>
      <Textarea id="request-comment" placeholder="Ask a question or add context…" value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} />
      {error && <Alert variant="destructive">{error}</Alert>}
      <Button type="submit" size="sm" variant="outline" disabled={pending || !body.trim()}><MessageSquare /> Add comment</Button>
    </form>
  );
}
