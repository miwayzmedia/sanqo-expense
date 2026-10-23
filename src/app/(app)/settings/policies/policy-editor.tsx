"use client";
// Language: TypeScript (React) — create/edit dialog for an expense policy and the on/off button.
// Only the input the chosen rule type needs is shown (amount, days or category), each with a
// plain-English explanation. Hidden inputs are not rendered, so they are never submitted.
import { useActionState, useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2, Pencil, Plus } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import type { PolicyRuleType } from "@/lib/types";
import { savePolicy, setPolicyActive } from "./actions";
import { EXPENSE_TYPE_LABELS, RULE_ORDER, RULES, SEVERITIES } from "./rules";

export interface EditablePolicy {
  id: string; name: string; description: string; rule_type: PolicyRuleType; category_id: string;
  expense_type: "" | "standard" | "mileage"; severity: "warn" | "block"; is_active: boolean;
  /** Decimal string in the base currency */
  amount: string;
  days: string;
}
type CategoryOption = { id: string; name: string; is_active: boolean };

function PolicyForm({ policy, categories, currency, onSaved }: {
  policy: EditablePolicy | null; categories: CategoryOption[]; currency: string; onSaved: () => void;
}) {
  const [state, action] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await savePolicy(prev, fd);
    if (r.ok) {
      toast.success(r.message ?? "Policy saved");
      onSaved();
    }
    return r;
  }, { ok: false } as ActionState);
  // The rule type decides which input is shown.
  const [ruleType, setRuleType] = useState<PolicyRuleType>(policy?.rule_type ?? "max_amount");
  const rule = RULES[ruleType];
  // Inactive categories are only listed if the policy already uses them.
  const catOptions = categories.filter((c) => c.is_active || c.id === policy?.category_id);
  const p = policy ? `pol-${policy.id}` : "pol-new";

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="id" value={policy?.id ?? ""} />
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-name`}>Policy name</Label>
        <Input id={`${p}-name`} name="name" defaultValue={policy?.name ?? ""} required maxLength={120} placeholder="e.g. Meal limit" />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`${p}-rule`}>Rule</Label>
        <NativeSelect id={`${p}-rule`} name="rule_type" value={ruleType} onChange={(e) => setRuleType(e.target.value as PolicyRuleType)}
          aria-describedby={`${p}-rule-hint`}>
          {RULE_ORDER.map((r) => <option key={r} value={r}>{RULES[r].label}</option>)}
        </NativeSelect>
        <p id={`${p}-rule-hint`} className="text-xs text-muted-foreground">{rule.explain}</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {rule.input === "amount" && (
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-amount`}>
              {ruleType === "max_amount" ? "Limit" : ruleType === "receipt_required_over" ? "Receipt required from" : "Justification required over"} ({currency})
            </Label>
            <Input id={`${p}-amount`} name="amount" inputMode="decimal" defaultValue={policy?.amount ?? ""} required placeholder="0.00"
              aria-describedby={`${p}-amount-hint`} />
            <p id={`${p}-amount-hint`} className="text-xs text-muted-foreground">In your base currency. Foreign-currency expenses are converted first.</p>
          </div>
        )}
        {rule.input === "days" && (
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-days`}>Submit within (days)</Label>
            <Input id={`${p}-days`} name="days" type="number" inputMode="numeric" min={1} max={3650} step={1}
              defaultValue={policy?.days ?? ""} required aria-describedby={`${p}-days-hint`} />
            <p id={`${p}-days-hint`} className="text-xs text-muted-foreground">Counted from the expense date to the day it is checked.</p>
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor={`${p}-cat`}>{ruleType === "category_blocked" ? "Category to restrict" : "Applies to category"}</Label>
          <NativeSelect id={`${p}-cat`} name="category_id" defaultValue={policy?.category_id ?? ""} required={ruleType === "category_blocked"}>
            {ruleType === "category_blocked" ? <option value="">Choose a category…</option> : <option value="">All categories</option>}
            {catOptions.map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_active ? "" : " (inactive)"}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${p}-type`}>Applies to</Label>
          <NativeSelect id={`${p}-type`} name="expense_type" defaultValue={policy?.expense_type ?? ""}>
            {Object.entries(EXPENSE_TYPE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </NativeSelect>
        </div>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">When the rule is broken</legend>
        {(Object.keys(SEVERITIES) as Array<keyof typeof SEVERITIES>).map((s) => (
          <label key={s} className="flex items-start gap-2 rounded-lg border p-3 text-sm">
            <input type="radio" name="severity" value={s} defaultChecked={(policy?.severity ?? "warn") === s} required
              className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
            <span><span className="font-medium">{SEVERITIES[s].label}</span>
              <span className="block text-xs text-muted-foreground">{SEVERITIES[s].explain}</span></span>
          </label>
        ))}
      </fieldset>

      <div className="space-y-1.5">
        <Label htmlFor={`${p}-desc`}>Explanation for employees (optional)</Label>
        <Textarea id={`${p}-desc`} name="description" defaultValue={policy?.description ?? ""} maxLength={1000} className="min-h-[60px]"
          placeholder={`e.g. Meals are reimbursed up to 25 ${currency} per person per day.`} />
      </div>

      {policy && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="is_active" defaultChecked={policy.is_active} className="h-4 w-4 accent-[var(--primary)]" />
          Policy is on (checked on new saves and submissions)
        </label>
      )}

      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <div className="flex justify-end gap-2">
        <DialogClose asChild><Button type="button" variant="ghost">Cancel</Button></DialogClose>
        <SubmitButton pendingText="Saving…">{policy ? "Save policy" : "Create policy"}</SubmitButton>
      </div>
    </form>
  );
}

export function PolicyEditorDialog({ policy, categories, currency }: { policy: EditablePolicy | null; categories: CategoryOption[]; currency: string }) {
  const [open, setOpen] = useState(false);
  // A new key remounts the form so a cancelled edit does not leave stale values behind.
  const [formKey, setFormKey] = useState(0);
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setFormKey((k) => k + 1); }}>
      <DialogTrigger asChild>
        {policy
          ? <Button size="sm" variant="outline" aria-label={`Edit ${policy.name}`}><Pencil /> Edit</Button>
          : <Button><Plus /> New policy</Button>}
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{policy ? `Edit ${policy.name}` : "New policy"}</DialogTitle>
          <DialogDescription>Changes apply to expenses saved or submitted from now on. Flags already on expenses are not changed.</DialogDescription>
        </DialogHeader>
        <PolicyForm key={formKey} policy={policy} categories={categories} currency={currency}
          onSaved={() => { setOpen(false); setFormKey((k) => k + 1); }} />
      </DialogContent>
    </Dialog>
  );
}

export function PolicyStatusButton({ id, name, active }: { id: string; name: string; active: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = () => start(async () => {
    setError(null);
    const r = await setPolicyActive(id, !active);
    if (!r.ok) { setError(r.error ?? "Could not change the policy"); return; }
    toast.success(r.message ?? "Saved");
  });
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button type="button" size="sm" variant="ghost" onClick={run} disabled={pending} aria-label={`${active ? "Switch off" : "Switch on"} ${name}`}>
        {pending && <Loader2 className="animate-spin" />}{active ? "Switch off" : "Switch on"}
      </Button>
      {error && <span role="alert" className="max-w-[14rem] text-right text-xs text-destructive">{error}</span>}
    </span>
  );
}
