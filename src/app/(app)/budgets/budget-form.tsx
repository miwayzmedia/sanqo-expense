"use client";
// Language: TypeScript (React) — create/edit budget dialog. The scope picker lists departments,
// cost centres, projects or categories; the amount is typed in base-currency major units and
// converted to minor units on the server.
import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil, Plus } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import { minorToDecimalString, minorUnits } from "@/lib/money";
import type { ActionState } from "@/lib/actions";
import type { BudgetAction, BudgetScope } from "@/lib/types";
import { saveBudget } from "./actions";

export interface ScopeOption { id: string; name: string }

export interface BudgetFormOptions {
  department: ScopeOption[];
  cost_centre: ScopeOption[];
  project: ScopeOption[];
  category: ScopeOption[];
  people: ScopeOption[];
  periods: Array<{ label: string; start: string; end: string }>;
}

export interface EditableBudget {
  id: string;
  name: string;
  scope_type: BudgetScope;
  scope_id: string | null;
  period_start: string;
  period_end: string;
  amount_minor: number;
  alert_threshold_pct: number;
  over_budget_action: BudgetAction;
  owner_user_id: string | null;
  is_active: boolean;
}

const SCOPE_LABELS: Record<BudgetScope, string> = {
  organisation: "Whole company", department: "Department", cost_centre: "Cost centre", project: "Project", category: "Category",
};

const ACTION_HELP: Record<BudgetAction, string> = {
  warn: "Warn — flag the expense to approvers but allow it",
  block: "Block — stop submissions that would exceed the budget",
  extra_approval: "Extra approval — add a Finance approval step",
};

export function BudgetFormDialog({ currency, options, budget }: { currency: string; options: BudgetFormOptions; budget?: EditableBudget }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  // Handle success inside the action (not an effect): toast, close and refresh the server data
  const [state, action] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await saveBudget(prev, fd);
    if (r.ok) {
      toast.success(r.message ?? "Saved");
      setOpen(false);
      router.refresh();
    }
    return r;
  }, { ok: false } as ActionState);
  const [scope, setScope] = useState<BudgetScope>(budget?.scope_type ?? "organisation");
  const [start, setStart] = useState(budget?.period_start ?? options.periods[0]?.start ?? "");
  const [end, setEnd] = useState(budget?.period_end ?? options.periods[0]?.end ?? "");
  const units = minorUnits(currency);
  const p = budget ? `b-${budget.id}` : "b-new";

  // Only scopes that have something to pick are offered
  const scopeChoices = (Object.keys(SCOPE_LABELS) as BudgetScope[])
    .filter((s) => s === "organisation" || options[s].length > 0 || budget?.scope_type === s);
  const scopeItems = scope === "organisation" ? [] : options[scope];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {budget
          ? <Button size="sm" variant="ghost" aria-label={`Edit budget ${budget.name}`}><Pencil /> Edit</Button>
          : <Button><Plus /> New budget</Button>}
      </DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{budget ? `Edit ${budget.name}` : "New budget"}</DialogTitle>
          <DialogDescription>
            Amounts are in {currency}. Spend counts submitted and approved expenses dated within the period.
            {budget && " Saving resets this budget's threshold alerts so they can fire again."}
          </DialogDescription>
        </DialogHeader>
        <form action={action} className="grid gap-4 sm:grid-cols-2">
          {budget && <input type="hidden" name="id" value={budget.id} />}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`${p}-name`}>Name</Label>
            <Input id={`${p}-name`} name="name" required maxLength={120} defaultValue={budget?.name} placeholder="e.g. Sales travel FY 2026/27" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-scope`}>Covers</Label>
            <NativeSelect id={`${p}-scope`} name="scope_type" value={scope} onChange={(e) => setScope(e.target.value as BudgetScope)}>
              {scopeChoices.map((s) => <option key={s} value={s}>{SCOPE_LABELS[s]}</option>)}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-scope-id`}>{scope === "organisation" ? "Scope" : SCOPE_LABELS[scope]}</Label>
            {scope === "organisation" ? (
              <Input id={`${p}-scope-id`} value="All expenses in the company" disabled readOnly />
            ) : (
              <NativeSelect key={scope} id={`${p}-scope-id`} name="scope_id" required
                defaultValue={budget?.scope_type === scope ? budget.scope_id ?? "" : ""}>
                <option value="">Choose…</option>
                {scopeItems.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </NativeSelect>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-start`}>Period start</Label>
            <Input id={`${p}-start`} name="period_start" type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-end`}>Period end (inclusive)</Label>
            <Input id={`${p}-end`} name="period_end" type="date" required min={start || undefined} value={end} onChange={(e) => setEnd(e.target.value)} />
          </div>
          {options.periods.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs sm:col-span-2">
              <span className="text-muted-foreground">Use:</span>
              {options.periods.map((fy) => (
                <Button key={fy.start} type="button" size="sm" variant="outline" onClick={() => { setStart(fy.start); setEnd(fy.end); }}>{fy.label}</Button>
              ))}
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-amount`}>Amount ({currency})</Label>
            <Input id={`${p}-amount`} name="amount" inputMode="decimal" required autoComplete="off"
              defaultValue={budget ? minorToDecimalString(budget.amount_minor, currency) : ""}
              placeholder={units === 0 ? "e.g. 500000" : units === 3 ? "e.g. 25000.000" : "e.g. 25000.00"}
              pattern={units === 0 ? "[0-9,\\s]+" : `[0-9,\\s]+(\\.[0-9]{0,${units}})?`}
              title={units === 0 ? `${currency} has no decimal places` : `Up to ${units} decimal places`} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-threshold`}>Alert at (% used)</Label>
            <Input id={`${p}-threshold`} name="alert_threshold_pct" type="number" inputMode="numeric" min={1} max={100} step={1} required
              defaultValue={budget?.alert_threshold_pct ?? 80} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`${p}-action`}>When an expense would exceed the budget</Label>
            <NativeSelect id={`${p}-action`} name="over_budget_action" defaultValue={budget?.over_budget_action ?? "warn"}>
              {(Object.keys(ACTION_HELP) as BudgetAction[]).map((a) => <option key={a} value={a}>{ACTION_HELP[a]}</option>)}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-owner`}>Owner (optional)</Label>
            <NativeSelect id={`${p}-owner`} name="owner_user_id" defaultValue={budget?.owner_user_id ?? ""}>
              <option value="">No owner</option>
              {options.people.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </NativeSelect>
          </div>
          <label className="flex items-center gap-2 self-end pb-3 text-sm">
            <input type="checkbox" name="is_active" defaultChecked={budget?.is_active ?? true} className="h-4 w-4 accent-[var(--primary)]" /> Active
          </label>
          {state.error && <Alert variant="destructive" className="sm:col-span-2">{state.error}</Alert>}
          <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
            <DialogClose asChild><Button type="button" variant="ghost">Cancel</Button></DialogClose>
            <SubmitButton pendingText="Saving…">{budget ? "Save changes" : "Create budget"}</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
