"use client";
// Language: TypeScript (React) — lifecycle and price controls on a subscription. Marking a
// subscription cancelled records the decision in Sanqo only; whether the supplier has confirmed
// the cancellation is captured separately and never assumed.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Ban, Loader2, Pause, Play, TrendingUp } from "lucide-react";
import type { VendorSubscriptionStatus } from "@/lib/types";
import { changeSubscriptionStatus, recordPriceChange } from "@/app/(app)/subscriptions/actions";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";

type Target = "active" | "pending_cancellation" | "cancelled" | "paused";

const ALLOWED: Record<VendorSubscriptionStatus, Target[]> = {
  trial: ["active", "pending_cancellation", "cancelled", "paused"],
  active: ["pending_cancellation", "cancelled", "paused"],
  paused: ["active", "pending_cancellation", "cancelled"],
  pending_cancellation: ["active", "cancelled"],
  cancelled: ["active"],
  expired: ["active"],
};

const COPY: Record<Target, { label: string; title: string; help: string }> = {
  active: { label: "Mark active", title: "Mark as active", help: "Use this when a trial converts, a pause ends, a cancellation is withdrawn, or a contract is renewed by hand." },
  pending_cancellation: { label: "Notice given", title: "Record that notice has been given", help: "The subscription stays active until the date the cancellation takes effect, then it is marked cancelled automatically." },
  cancelled: { label: "Mark cancelled", title: "Mark as cancelled in Sanqo", help: "This records the cancellation in Sanqo. It does not cancel anything with the supplier." },
  paused: { label: "Pause", title: "Pause", help: "No payments are expected while paused. Renewal and notice reminders continue." },
};

export function StatusControls({ id, status, today }: { id: string; status: VendorSubscriptionStatus; today: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {ALLOWED[status].map((t) => <StatusDialog key={t} id={id} target={t} today={today} />)}
    </div>
  );
}

function StatusDialog({ id, target, today }: { id: string; target: Target; today: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ effective_date: target === "cancelled" ? today : "", notice_date: today, supplier_confirmed: false, supplier_reference: "", reason: "" });
  const c = COPY[target];
  const Icon = target === "paused" ? Pause : target === "active" ? Play : Ban;
  const submit = () => {
    setError(null);
    start(async () => {
      const r = await changeSubscriptionStatus({ id, status: target, ...f });
      if (!r.ok) { setError(r.error ?? "Could not update"); return; }
      toast.success(r.message ?? "Updated");
      setOpen(false);
      router.refresh();
    });
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant={target === "cancelled" ? "destructive" : "outline"}><Icon /> {c.label}</Button></DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{c.title}</DialogTitle><DialogDescription>{c.help}</DialogDescription></DialogHeader>
        <div className="space-y-4">
          {(target === "pending_cancellation" || target === "cancelled") && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor={`st-notice-${target}`}>Notice given on</Label>
                  <Input id={`st-notice-${target}`} type="date" value={f.notice_date} onChange={(e) => setF({ ...f, notice_date: e.target.value })} /></div>
                <div className="space-y-1.5"><Label htmlFor={`st-eff-${target}`}>{target === "cancelled" ? "Ended on" : "Takes effect on"}</Label>
                  <Input id={`st-eff-${target}`} type="date" value={f.effective_date} onChange={(e) => setF({ ...f, effective_date: e.target.value })}
                    min={target === "pending_cancellation" ? today : undefined} max={target === "cancelled" ? today : undefined} required /></div>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={f.supplier_confirmed} onChange={(e) => setF({ ...f, supplier_confirmed: e.target.checked })} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
                <span>The supplier has confirmed the cancellation in writing</span>
              </label>
              {f.supplier_confirmed && (
                <div className="space-y-1.5"><Label htmlFor={`st-ref-${target}`}>Supplier confirmation reference (optional)</Label>
                  <Input id={`st-ref-${target}`} value={f.supplier_reference} onChange={(e) => setF({ ...f, supplier_reference: e.target.value })} maxLength={120} /></div>
              )}
            </>
          )}
          <div className="space-y-1.5"><Label htmlFor={`st-reason-${target}`}>Note (optional, kept in the history)</Label>
            <Textarea id={`st-reason-${target}`} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={500} className="min-h-[60px]" /></div>
          {error && <Alert variant="destructive">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button onClick={submit} disabled={pending}>{pending && <Loader2 className="animate-spin" />} Confirm</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PriceChangeDialog({ id, currency, currencies, today }: { id: string; currency: string; currencies: Array<{ code: string; name: string }>; today: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ amount: "", currency, effective_date: today, reason: "" });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline"><TrendingUp /> Record price change</Button></DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Record a price change</DialogTitle>
          <DialogDescription>The previous price, the difference and the percentage are kept in the price history.</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={(e) => {
          e.preventDefault(); setError(null);
          start(async () => {
            const r = await recordPriceChange(id, f);
            if (!r.ok) { setError(r.error ?? "Could not record the change"); return; }
            toast.success(r.message ?? "Recorded"); setOpen(false); router.refresh();
          });
        }}>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="pc-amount">New amount per payment</Label>
              <Input id="pc-amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} inputMode="decimal" required /></div>
            <div className="space-y-1.5"><Label htmlFor="pc-cur">Currency</Label>
              <NativeSelect id="pc-cur" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>
                {currencies.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}</NativeSelect></div>
            <div className="space-y-1.5"><Label htmlFor="pc-date">Effective from</Label>
              <Input id="pc-date" type="date" value={f.effective_date} onChange={(e) => setF({ ...f, effective_date: e.target.value })} /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="pc-reason">Reason</Label>
              <Input id="pc-reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={500} placeholder="e.g. Annual uplift, extra seats" /></div>
          </div>
          {error && <Alert variant="destructive">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button type="button" variant="ghost">Cancel</Button></DialogClose>
            <Button type="submit" disabled={pending}>{pending && <Loader2 className="animate-spin" />} Record change</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
