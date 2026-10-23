"use client";
// Language: TypeScript (React) — forms for spending request rules and renewal reminder timing
import { useActionState } from "react";
import { toast } from "sonner";
import { Alert } from "@/components/ui/card";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { saveReminderDefaults, saveSpendRules } from "./actions";

function useForm(fn: (p: ActionState, fd: FormData) => Promise<ActionState>) {
  return useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await fn(prev, fd);
    if (r.ok) toast.success(r.message ?? "Saved");
    return r;
  }, { ok: false } as ActionState);
}

export function SpendRulesForm({ initial, currency, disabled }: {
  initial: { validity_days: number; tolerance_pct: number; overspend_action: "warn" | "block"; finance_from: string };
  currency: string; disabled: boolean;
}) {
  const [state, action] = useForm(saveSpendRules);
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="sr-validity">Approval stays valid for (days after the expected date)</Label>
        <Input id="sr-validity" name="validity_days" type="number" min={1} max={365} defaultValue={initial.validity_days} required disabled={disabled} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sr-finance">Finance also approves from ({currency})</Label>
        <Input id="sr-finance" name="finance_from" inputMode="decimal" defaultValue={initial.finance_from} placeholder="Leave empty for never" disabled={disabled}
          aria-describedby="sr-finance-hint" />
        <p id="sr-finance-hint" className="text-xs text-muted-foreground">Used when no spending request workflow matches.</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sr-tolerance">Allowed over-spend on claims (%)</Label>
        <Input id="sr-tolerance" name="tolerance_pct" type="number" min={0} max={50} defaultValue={initial.tolerance_pct} required disabled={disabled} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sr-over">Claims above the approved amount plus tolerance</Label>
        <NativeSelect id="sr-over" name="overspend_action" defaultValue={initial.overspend_action} disabled={disabled}>
          <option value="warn">Allow, and warn the approver</option>
          <option value="block">Block the claim (remove the link to submit it normally)</option>
        </NativeSelect>
      </div>
      {state.error && <Alert variant="destructive" className="sm:col-span-2">{state.error}</Alert>}
      {!disabled && <div className="sm:col-span-2"><SubmitButton pendingText="Saving…">Save rules</SubmitButton></div>}
    </form>
  );
}

const PRESETS = [60, 30, 14, 7, 0];

export function ReminderForm({ days, disabled }: { days: number[]; disabled: boolean }) {
  const [state, action] = useForm(saveReminderDefaults);
  const extra = days.filter((d) => !PRESETS.includes(d));
  return (
    <form action={action} className="space-y-4">
      <fieldset>
        <legend className="text-sm font-medium">Remind owners and subscription managers</legend>
        <div className="mt-2 flex flex-wrap gap-3">
          {PRESETS.map((d) => (
            <label key={d} className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
              <input type="checkbox" name="days" value={d} defaultChecked={days.includes(d)} disabled={disabled} className="h-4 w-4 accent-[var(--primary)]" />
              {d === 0 ? "On the day" : `${d} days before`}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="max-w-xs space-y-1.5">
        <Label htmlFor="rem-custom">Other days before (optional)</Label>
        <Input id="rem-custom" name="custom" defaultValue={extra.join(", ")} placeholder="e.g. 90, 3" disabled={disabled} />
      </div>
      <p className="text-xs text-muted-foreground">Applies to renewal dates, notice deadlines and contract end dates. Each subscription can override this.
        Reminders are sent once, by the daily job, using your company&apos;s time zone.</p>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      {!disabled && <SubmitButton pendingText="Saving…">Save reminder timing</SubmitButton>}
    </form>
  );
}
