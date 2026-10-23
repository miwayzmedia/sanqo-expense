"use client";
// Language: TypeScript (React) — create/edit dialog for a mileage rate. Rates are entered in
// major units (e.g. 0.45 for 45p) and converted exactly on the server; a live hint shows the
// stored minor-unit value using the same string maths.
import { useActionState, useState } from "react";
import { toast } from "sonner";
import { Pencil, Plus } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { saveMileageRate } from "./actions";
import { majorRateToMinor } from "./rate-math";
import { VEHICLE_LABELS, type VehicleType } from "./labels";

export interface EditableRate {
  id: string; name: string; vehicle_type: VehicleType; unit: "mile" | "km"; currency: string;
  /** Major-unit decimal strings */
  rate: string; rate_after: string;
  threshold_units: string; valid_from: string; valid_to: string; is_active: boolean; notes: string;
}

/** Live "= 45 minor units" hint, or the validation message. */
function minorHint(value: string, currency: string): string {
  if (!value.trim()) return "";
  try {
    return `= ${majorRateToMinor(value, currency)} minor units of ${currency} (e.g. pence or cents)`;
  } catch (e) {
    return (e as Error).message;
  }
}

function RateForm({ rate, currencies, defaults, onSaved }: {
  rate: EditableRate | null; currencies: string[]; defaults: { unit: "mile" | "km"; currency: string; valid_from: string }; onSaved: () => void;
}) {
  const [state, action] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await saveMileageRate(prev, fd);
    if (r.ok) {
      // A rate used by submitted claims only accepts validity/status/notes changes: warn instead of a plain success.
      if (r.data === "locked") toast.warning(r.message ?? "Only the end date, status and notes were saved", { duration: 10000 });
      else toast.success(r.message ?? "Mileage rate saved");
      onSaved();
    }
    return r;
  }, { ok: false } as ActionState);
  const [currency, setCurrency] = useState(rate?.currency ?? defaults.currency);
  const [unit, setUnit] = useState<"mile" | "km">(rate?.unit ?? defaults.unit);
  const [rateValue, setRateValue] = useState(rate?.rate ?? "");
  const [afterValue, setAfterValue] = useState(rate?.rate_after ?? "");
  const p = rate ? `mr-${rate.id}` : "mr-new";
  const unitWord = unit === "mile" ? "mile" : "km";

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="id" value={rate?.id ?? ""} />
      {rate && (
        <Alert variant="info">
          If this rate has been used on a submitted claim, only the end date, status and notes can change. To change the price, set an
          end date and add a new rate.
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={`${p}-name`}>Rate name</Label>
          <Input id={`${p}-name`} name="name" defaultValue={rate?.name ?? ""} required maxLength={80} placeholder="e.g. Car or van" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${p}-vehicle`}>Vehicle type</Label>
          <NativeSelect id={`${p}-vehicle`} name="vehicle_type" defaultValue={rate?.vehicle_type ?? "car"}>
            {Object.entries(VEHICLE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </NativeSelect>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-unit`}>Distance unit</Label>
            <NativeSelect id={`${p}-unit`} name="unit" value={unit} onChange={(e) => setUnit(e.target.value as "mile" | "km")}>
              <option value="mile">Miles</option>
              <option value="km">Kilometres</option>
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-cur`}>Currency</Label>
            <NativeSelect id={`${p}-cur`} name="currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
            </NativeSelect>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${p}-rate`}>Rate per {unitWord} ({currency})</Label>
          <Input id={`${p}-rate`} name="rate" inputMode="decimal" value={rateValue} onChange={(e) => setRateValue(e.target.value)} required
            placeholder="0.45" aria-describedby={`${p}-rate-hint`} />
          <p id={`${p}-rate-hint`} className="text-xs text-muted-foreground" aria-live="polite">
            {minorHint(rateValue, currency) || `In ${currency}, e.g. 0.45 for 45p. Fractions of a penny or cent are allowed.`}
          </p>
        </div>
        <div />
        <div className="space-y-1.5">
          <Label htmlFor={`${p}-threshold`}>Yearly threshold ({unitWord === "mile" ? "miles" : "km"}, optional)</Label>
          <Input id={`${p}-threshold`} name="threshold_units" inputMode="decimal" defaultValue={rate?.threshold_units ?? ""} placeholder="e.g. 10000"
            aria-describedby={`${p}-tier-hint`} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${p}-after`}>Rate after the threshold ({currency})</Label>
          <Input id={`${p}-after`} name="rate_after" inputMode="decimal" value={afterValue} onChange={(e) => setAfterValue(e.target.value)}
            placeholder="e.g. 0.25" aria-describedby={`${p}-tier-hint ${p}-after-hint`} />
          {afterValue && <p id={`${p}-after-hint`} className="text-xs text-muted-foreground" aria-live="polite">{minorHint(afterValue, currency)}</p>}
        </div>
        <p id={`${p}-tier-hint`} className="-mt-2 text-xs text-muted-foreground sm:col-span-2">
          Optional tiered rate: fill in both or leave both empty. The threshold counts each person&rsquo;s claims for this vehicle type in the
          financial year.
        </p>
        <div className="space-y-1.5">
          <Label htmlFor={`${p}-from`}>Valid from</Label>
          <Input id={`${p}-from`} name="valid_from" type="date" defaultValue={rate?.valid_from ?? defaults.valid_from} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${p}-to`}>Valid to (optional)</Label>
          <Input id={`${p}-to`} name="valid_to" type="date" defaultValue={rate?.valid_to ?? ""} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={`${p}-notes`}>Notes (optional)</Label>
          <Textarea id={`${p}-notes`} name="notes" defaultValue={rate?.notes ?? ""} maxLength={1000} className="min-h-[60px]"
            placeholder="e.g. Source of the rate, or who to ask about it" />
        </div>
        {rate && (
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" name="is_active" defaultChecked={rate.is_active} className="h-4 w-4 accent-[var(--primary)]" />
            Active (offered on new mileage claims)
          </label>
        )}
      </div>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <div className="flex justify-end gap-2">
        <DialogClose asChild><Button type="button" variant="ghost">Cancel</Button></DialogClose>
        <SubmitButton pendingText="Saving…">{rate ? "Save rate" : "Add rate"}</SubmitButton>
      </div>
    </form>
  );
}

export function MileageRateDialog({ rate, currencies, defaults }: {
  rate: EditableRate | null; currencies: string[]; defaults: { unit: "mile" | "km"; currency: string; valid_from: string };
}) {
  const [open, setOpen] = useState(false);
  // A new key remounts the form so a cancelled edit starts fresh next time.
  const [formKey, setFormKey] = useState(0);
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setFormKey((k) => k + 1); }}>
      <DialogTrigger asChild>
        {rate
          ? <Button size="sm" variant="outline" aria-label={`Edit ${rate.name}`}><Pencil /> Edit</Button>
          : <Button><Plus /> New rate</Button>}
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{rate ? `Edit ${rate.name}` : "New mileage rate"}</DialogTitle>
          <DialogDescription>Applies to mileage claims for journeys within the validity dates.</DialogDescription>
        </DialogHeader>
        <RateForm key={formKey} rate={rate} currencies={currencies} defaults={defaults} onSaved={() => { setOpen(false); setFormKey((k) => k + 1); }} />
      </DialogContent>
    </Dialog>
  );
}
