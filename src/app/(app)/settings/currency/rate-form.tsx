"use client";
// Language: TypeScript (React) — form to record a company exchange rate, with a live example
// conversion computed by previewConversion (BigInt fixed-point, same rounding as PostgreSQL).
// The rate is kept as a string end to end.
import { useActionState, useState } from "react";
import { toast } from "sonner";
import { ArrowRight } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { formatMoney, minorUnits, previewConversion } from "@/lib/money";
import { addExchangeRate } from "./actions";

export function RateForm({ currencies, base, today }: { currencies: Array<{ code: string; name: string }>; base: string; today: string }) {
  // Clear the rate after a successful save so the same value is not submitted twice by accident.
  const [rate, setRate] = useState("");
  const [state, action] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await addExchangeRate(prev, fd);
    if (r.ok) {
      toast.success(r.message ?? "Rate saved");
      setRate("");
    }
    return r;
  }, { ok: false } as ActionState);
  const [from, setFrom] = useState(() => currencies.find((c) => c.code !== base)?.code ?? "");
  const [to, setTo] = useState(base);

  // Example: what 100 units of `from` would convert to at this rate.
  const sample = 100 * 10 ** minorUnits(from || "GBP");
  const preview = from && to && from !== to && rate.trim() ? previewConversion(sample, from, to, rate.replace(/[,\s]/g, "")) : null;

  return (
    <form action={action} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-[1fr_auto_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="fx-from">From</Label>
          <NativeSelect id="fx-from" name="from" value={from} onChange={(e) => setFrom(e.target.value)} required>
            {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
          </NativeSelect>
        </div>
        <ArrowRight className="hidden h-4 w-4 self-end justify-self-center pb-3 text-muted-foreground sm:block" aria-hidden />
        <div className="space-y-1.5">
          <Label htmlFor="fx-to">To</Label>
          <NativeSelect id="fx-to" name="to" value={to} onChange={(e) => setTo(e.target.value)} required aria-describedby="fx-to-hint">
            {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
          </NativeSelect>
          <p id="fx-to-hint" className="text-xs text-muted-foreground">Usually your base currency ({base}).</p>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="fx-rate">Rate: {to || "…"} per 1 {from || "…"}</Label>
          <Input id="fx-rate" name="rate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} required
            placeholder="e.g. 0.8571" maxLength={24} aria-describedby="fx-rate-hint" />
          <p id="fx-rate-hint" className="text-xs text-muted-foreground" aria-live="polite">
            {preview !== null
              ? `Example: ${formatMoney(sample, from)} → ${formatMoney(preview, to)}`
              : rate.trim() ? "Enter a positive number with up to 12 decimal places." : `How many ${to || "units"} one ${from || "unit"} buys. Up to 12 decimal places.`}
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fx-date">Applies from</Label>
          <Input id="fx-date" name="rate_date" type="date" defaultValue={today} max={today} required aria-describedby="fx-date-hint" />
          <p id="fx-date-hint" className="text-xs text-muted-foreground">Used for expenses dated on or after this day until a newer rate exists.</p>
        </div>
      </div>
      {from && from === to && <Alert variant="warning">Choose two different currencies.</Alert>}
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <div className="flex justify-end">
        <SubmitButton pendingText="Saving…" disabled={!from || from === to}>Save rate</SubmitButton>
      </div>
    </form>
  );
}
