"use client";
// Language: TypeScript (React) — record an approved expense as an actual subscription payment
// (from the expense page), or link one by reference (from the subscription page).
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { linkExpenseByReference, linkExpenseToSubscription } from "@/app/(app)/subscriptions/actions";
import type { ActionState } from "@/lib/actions";

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<ActionState>, ok?: () => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) { setError(r.error ?? "Something went wrong"); return; }
      if (r.message) toast.success(r.message);
      ok?.();
      router.refresh();
    });
  };
  return { pending, error, run };
}

export function ExpenseSubscriptionLink({ expenseId, current, options }: {
  expenseId: string; current: string | null; options: Array<{ id: string; name: string }>;
}) {
  const { pending, error, run } = useRun();
  const [value, setValue] = useState(current ?? "");
  return (
    <div className="space-y-2">
      <Label htmlFor="exp-sub">Subscription this expense paid for</Label>
      <NativeSelect id="exp-sub" value={value} onChange={(e) => setValue(e.target.value)}>
        <option value="">Not a subscription payment</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </NativeSelect>
      {error && <Alert variant="destructive">{error}</Alert>}
      <Button size="sm" variant="outline" disabled={pending || value === (current ?? "")}
        onClick={() => run(() => linkExpenseToSubscription(expenseId, value || null))}><Link2 /> Save</Button>
      <p className="text-xs text-muted-foreground">Recorded payments count as actual spend and are left out of the subscription&apos;s forecast.</p>
    </div>
  );
}

export function LinkPaymentByReference({ subscriptionId }: { subscriptionId: string }) {
  const { pending, error, run } = useRun();
  const [ref, setRef] = useState("");
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => linkExpenseByReference(subscriptionId, ref), () => setRef("")); }}>
      <Label htmlFor="pay-ref">Record an approved expense as a payment</Label>
      <div className="flex gap-2">
        <Input id="pay-ref" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Expense reference, e.g. EXP-000123" maxLength={40} />
        <Button type="submit" variant="outline" disabled={pending || ref.trim().length < 3}><Link2 /> Link</Button>
      </div>
      {error && <Alert variant="destructive">{error}</Alert>}
    </form>
  );
}
