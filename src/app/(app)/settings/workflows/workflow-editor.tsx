"use client";
// Language: TypeScript (React) — workflow editor dialog with a client-side step builder
// (add, remove and reorder up to 10 steps). Steps are kept in React state and posted as JSON in
// a hidden input; the Server Action validates them with zod. Without the advanced_approvals
// module the editor only edits the default workflow and allows a single step.
import { useActionState, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import type { ApproverType } from "@/lib/types";
import { saveWorkflow } from "./actions";

const MAX_STEPS = 10;

export interface EditableStep { name: string; approver_type: ApproverType; role_code: string; approver_user_id: string; required_approvals: number }
export interface EditableWorkflow {
  id: string; name: string; description: string; priority: number; is_default: boolean; is_active: boolean;
  /** Decimal strings in the base currency ("" = no limit) */
  min_amount: string; max_amount: string;
  category_ids: string[]; department_ids: string[]; expense_type: "" | "standard" | "mileage";
  steps: EditableStep[];
}
export interface EditorOptions {
  categories: Array<{ id: string; name: string; is_active: boolean }>;
  departments: Array<{ id: string; name: string; is_active: boolean }>;
  roles: Array<{ code: string; name: string; canApprove: boolean; custom: boolean }>;
  people: Array<{ id: string; name: string; active: boolean }>;
}

const APPROVER_TYPES: Record<ApproverType, { label: string; hint: string }> = {
  manager: { label: "Line manager", hint: "The submitter’s manager, as set under People." },
  role: { label: "Anyone with a role", hint: "Any active member holding the role (and permission to approve) can decide." },
  user: { label: "Specific person", hint: "Always this person. If they submitted the expense or have left, the step escalates." },
  cost_centre_owner: { label: "Cost centre owner", hint: "The owner of the cost centre on the expense, set under Departments, cost centres & projects." },
};

type StepState = EditableStep & { key: number };

function WorkflowForm({ workflow, options, currency, advanced, appliesTo, onSaved }: {
  workflow: EditableWorkflow | null; options: EditorOptions; currency: string; advanced: boolean;
  appliesTo: "expense" | "spend_request"; onSaved: () => void;
}) {
  const forRequests = appliesTo === "spend_request";
  const [state, action] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await saveWorkflow(prev, fd);
    if (r.ok) {
      toast.success(r.message ?? "Workflow saved");
      onSaved();
    }
    return r;
  }, { ok: false } as ActionState);

  // Stable keys let React keep each step's inputs attached to the right step while reordering.
  // Initial steps use their index as key; new steps take keys from this counter (above MAX_STEPS).
  const keySeq = useRef(MAX_STEPS);
  const [steps, setSteps] = useState<StepState[]>(() =>
    (workflow?.steps.length ? workflow.steps : [{ name: "Line manager", approver_type: "manager" as const, role_code: "", approver_user_id: "", required_approvals: 1 }])
      .map((s, i) => ({ ...s, key: i })));
  // The current default cannot be "un-defaulted" here: another workflow must be made default instead.
  // Spending request workflows are never the default (the built-in route is the fallback).
  const lockedDefault = !forRequests && (Boolean(workflow?.is_default) || !advanced);
  const [isDefault, setIsDefault] = useState(lockedDefault);
  const maxSteps = advanced ? MAX_STEPS : 1;
  const tooMany = steps.length > maxSteps;

  const update = (key: number, patch: Partial<EditableStep>) =>
    setSteps((list) => list.map((s) => {
      if (s.key !== key) return s;
      const next = { ...s, ...patch };
      // Only role steps can need more than one approval (other types resolve to one person).
      if (next.approver_type !== "role") next.required_approvals = 1;
      return next;
    }));
  const move = (i: number, dir: -1 | 1) => setSteps((list) => {
    const j = i + dir;
    if (j < 0 || j >= list.length) return list;
    const copy = [...list];
    [copy[i], copy[j]] = [copy[j], copy[i]];
    return copy;
  });
  const add = () => {
    if (steps.length >= maxSteps) return;
    const key = ++keySeq.current;
    setSteps((list) => [...list, { key, name: "", approver_type: "role", role_code: "finance_admin", approver_user_id: "", required_approvals: 1 }]);
  };
  const remove = (key: number) => setSteps((list) => list.length <= 1 ? list : list.filter((s) => s.key !== key));

  // Serialised for the Server Action (the React-only key is left out).
  const payload = JSON.stringify(steps.map((s) => ({
    name: s.name, approver_type: s.approver_type, role_code: s.role_code, approver_user_id: s.approver_user_id, required_approvals: s.required_approvals,
  })));
  const p = workflow ? `wf-${workflow.id}` : "wf-new";
  const activePeople = (selected: string) => options.people.filter((x) => x.active || x.id === selected);

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="id" value={workflow?.id ?? ""} />
      <input type="hidden" name="steps" value={payload} />
      <input type="hidden" name="applies_to" value={appliesTo} />
      {/* Without the module the workflow being edited is always the default one. */}
      {lockedDefault && <input type="hidden" name="is_default" value="on" />}

      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <div className="space-y-1.5">
          <Label htmlFor={`${p}-name`}>Workflow name</Label>
          <Input id={`${p}-name`} name="name" defaultValue={workflow?.name ?? ""} required maxLength={120} placeholder="e.g. High-value expenses" />
        </div>
        {advanced && !isDefault ? (
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-priority`}>Priority</Label>
            <Input id={`${p}-priority`} name="priority" type="number" inputMode="numeric" min={0} max={99999} step={1}
              defaultValue={workflow?.priority ?? 100} required aria-describedby={`${p}-priority-hint`} />
          </div>
        ) : <input type="hidden" name="priority" value={workflow?.priority ?? 1000} />}
        {advanced && !isDefault && (
          <p id={`${p}-priority-hint`} className="-mt-2 text-xs text-muted-foreground sm:col-span-2">
            Lower numbers are checked first. The first matching workflow is used.
          </p>
        )}
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={`${p}-desc`}>Description (optional)</Label>
          <Textarea id={`${p}-desc`} name="description" defaultValue={workflow?.description ?? ""} maxLength={1000} className="min-h-[60px]" />
        </div>
      </div>

      {advanced && (
        <div className="space-y-2">
          {!forRequests && <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name={lockedDefault ? undefined : "is_default"} checked={isDefault} disabled={lockedDefault}
              onChange={(e) => setIsDefault(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" aria-describedby={`${p}-default-hint`} />
            <span>
              Default workflow
              <span id={`${p}-default-hint`} className="block text-xs text-muted-foreground">
                {lockedDefault
                  ? "This is the default. To change the default, edit another workflow and make it the default instead."
                  : "Used for every expense no other workflow matches. Making this the default replaces the current one, and conditions no longer apply."}
              </span>
            </span>
          </label>}
          {!isDefault && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="is_active" defaultChecked={workflow?.is_active ?? true} className="h-4 w-4 accent-[var(--primary)]" />
              Active (used for new submissions)
            </label>
          )}
        </div>
      )}

      {advanced && !isDefault && (
        <fieldset className="space-y-4 rounded-lg border p-3 sm:p-4">
          <legend className="px-1 text-sm font-medium">Use this workflow when the {forRequests ? "request" : "expense"} matches all of these</legend>
          <p className="text-xs text-muted-foreground">Leave a condition empty to match everything.</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${p}-min`}>From amount ({currency})</Label>
              <Input id={`${p}-min`} name="min_amount" inputMode="decimal" defaultValue={workflow?.min_amount ?? ""} placeholder="No minimum"
                aria-describedby={`${p}-amt-hint`} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${p}-max`}>Below amount ({currency})</Label>
              <Input id={`${p}-max`} name="max_amount" inputMode="decimal" defaultValue={workflow?.max_amount ?? ""} placeholder="No maximum"
                aria-describedby={`${p}-amt-hint`} />
            </div>
            {!forRequests && <div className="space-y-1.5">
              <Label htmlFor={`${p}-type`}>Expense type</Label>
              <NativeSelect id={`${p}-type`} name="expense_type" defaultValue={workflow?.expense_type ?? ""}>
                <option value="">Any</option>
                <option value="standard">Standard expenses</option>
                <option value="mileage">Mileage claims</option>
              </NativeSelect>
            </div>}
            <p id={`${p}-amt-hint`} className="-mt-2 text-xs text-muted-foreground sm:col-span-3">
              Base-currency amount: at least &ldquo;from&rdquo; and less than &ldquo;below&rdquo;.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <CheckList legend="Categories" name="category_ids" items={options.categories} selected={workflow?.category_ids ?? []} emptyText="No categories" />
            <CheckList legend="Departments (of the submitter)" name="department_ids" items={options.departments} selected={workflow?.department_ids ?? []}
              emptyText="No departments yet" />
          </div>
        </fieldset>
      )}

      <section aria-labelledby={`${p}-steps`} className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={`${p}-steps`} className="mr-auto text-sm font-medium">Approval steps ({steps.length}/{maxSteps})</h3>
          {advanced && (
            <Button type="button" size="sm" variant="outline" onClick={add} disabled={steps.length >= maxSteps}><Plus /> Add step</Button>
          )}
        </div>
        {!advanced && (
          <p className="text-xs text-muted-foreground">
            Only one step is available while Multi-step approvals is off.
            {tooMany && " This workflow has more steps from when the module was on — remove the extra steps to save."}
          </p>
        )}
        <ol className="space-y-3">
          {steps.map((s, i) => {
            const sp = `${p}-s${s.key}`;
            return (
              <li key={s.key}>
                <fieldset className="space-y-3 rounded-lg border bg-cream p-3">
                  <legend className="sr-only">Step {i + 1}</legend>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-mint-soft text-xs font-semibold text-brand-dark" aria-hidden>{i + 1}</span>
                    <span className="mr-auto text-sm font-medium">Step {i + 1}</span>
                    {steps.length > 1 && (
                      <>
                        <Button type="button" size="icon" variant="ghost" className="h-8 w-8" onClick={() => move(i, -1)} disabled={i === 0}
                          aria-label={`Move step ${i + 1} up`}><ArrowUp /></Button>
                        <Button type="button" size="icon" variant="ghost" className="h-8 w-8" onClick={() => move(i, 1)} disabled={i === steps.length - 1}
                          aria-label={`Move step ${i + 1} down`}><ArrowDown /></Button>
                        <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-destructive" onClick={() => remove(s.key)}
                          aria-label={`Remove step ${i + 1}`}><Trash2 /></Button>
                      </>
                    )}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor={`${sp}-name`}>Step name</Label>
                      <Input id={`${sp}-name`} value={s.name} maxLength={80} placeholder={`Step ${i + 1}`}
                        onChange={(e) => update(s.key, { name: e.target.value })} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`${sp}-type`}>Who approves</Label>
                      <NativeSelect id={`${sp}-type`} value={s.approver_type} aria-describedby={`${sp}-type-hint`}
                        onChange={(e) => update(s.key, { approver_type: e.target.value as ApproverType })}>
                        {(Object.keys(APPROVER_TYPES) as ApproverType[]).map((t) => <option key={t} value={t}>{APPROVER_TYPES[t].label}</option>)}
                      </NativeSelect>
                      <p id={`${sp}-type-hint`} className="text-xs text-muted-foreground">{APPROVER_TYPES[s.approver_type].hint}</p>
                    </div>
                    {s.approver_type === "role" && (
                      <div className="space-y-1.5">
                        <Label htmlFor={`${sp}-role`}>Role</Label>
                        <NativeSelect id={`${sp}-role`} value={s.role_code} required onChange={(e) => update(s.key, { role_code: e.target.value })}>
                          <option value="">Choose a role…</option>
                          <optgroup label="Built-in roles">
                            {options.roles.filter((r) => !r.custom).map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
                          </optgroup>
                          {options.roles.some((r) => r.custom) && (
                            <optgroup label="Custom roles">
                              {options.roles.filter((r) => r.custom).map((r) => (
                                <option key={r.code} value={r.code} disabled={!r.canApprove && r.code !== s.role_code}>
                                  {r.name}{r.canApprove ? "" : " (cannot approve expenses)"}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </NativeSelect>
                        {options.roles.find((r) => r.code === s.role_code && !r.canApprove) && (
                          <p className="text-xs text-amber-800">This role does not include &ldquo;Approve expenses&rdquo;, so this step will always escalate.</p>
                        )}
                      </div>
                    )}
                    {s.approver_type === "user" && (
                      <div className="space-y-1.5">
                        <Label htmlFor={`${sp}-user`}>Person</Label>
                        <NativeSelect id={`${sp}-user`} value={s.approver_user_id} required onChange={(e) => update(s.key, { approver_user_id: e.target.value })}>
                          <option value="">Choose a person…</option>
                          {activePeople(s.approver_user_id).map((x) => <option key={x.id} value={x.id}>{x.name}{x.active ? "" : " (no longer active)"}</option>)}
                        </NativeSelect>
                      </div>
                    )}
                    {s.approver_type === "role" && advanced && (
                      <div className="space-y-1.5">
                        <Label htmlFor={`${sp}-req`}>Approvals needed</Label>
                        <NativeSelect id={`${sp}-req`} value={String(s.required_approvals)} aria-describedby={`${sp}-req-hint`}
                          onChange={(e) => update(s.key, { required_approvals: Number(e.target.value) })}>
                          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                        </NativeSelect>
                        <p id={`${sp}-req-hint`} className="text-xs text-muted-foreground">
                          Different people who must approve. Make sure at least this many people hold the role, besides the submitter.
                        </p>
                      </div>
                    )}
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ol>
      </section>

      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <div className="flex justify-end gap-2">
        <DialogClose asChild><Button type="button" variant="ghost">Cancel</Button></DialogClose>
        <SubmitButton pendingText="Saving…" disabled={tooMany}>{workflow ? "Save workflow" : "Create workflow"}</SubmitButton>
      </div>
    </form>
  );
}

/** Scrollable checkbox list for multi-select conditions (accessible, works well on mobile). */
function CheckList({ legend, name, items, selected, emptyText }: {
  legend: string; name: string; items: Array<{ id: string; name: string; is_active: boolean }>; selected: string[]; emptyText: string;
}) {
  // Inactive items are only offered if already selected, so old conditions are not silently dropped.
  const visible = items.filter((x) => x.is_active || selected.includes(x.id));
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">{legend}</legend>
      {visible.length === 0 ? <p className="text-xs text-muted-foreground">{emptyText}</p> : (
        <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border bg-card p-2">
          {visible.map((x) => (
            <label key={x.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name={name} value={x.id} defaultChecked={selected.includes(x.id)} className="h-4 w-4 accent-[var(--primary)]" />
              {x.name}{x.is_active ? "" : " (inactive)"}
            </label>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">None ticked = any.</p>
    </fieldset>
  );
}

export function WorkflowEditorDialog({ workflow, options, currency, advanced, appliesTo = "expense" }: {
  workflow: EditableWorkflow | null; options: EditorOptions; currency: string; advanced: boolean;
  appliesTo?: "expense" | "spend_request";
}) {
  const [open, setOpen] = useState(false);
  // A new key remounts the form so a cancelled edit starts fresh next time.
  const [formKey, setFormKey] = useState(0);
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setFormKey((k) => k + 1); }}>
      <DialogTrigger asChild>
        {workflow
          ? <Button size="sm" variant="outline" aria-label={`Edit ${workflow.name}`}><Pencil /> Edit</Button>
          : <Button variant={appliesTo === "spend_request" ? "outline" : "default"}><Plus /> {appliesTo === "spend_request" ? "New request workflow" : "New workflow"}</Button>}
      </DialogTrigger>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{workflow ? `Edit ${workflow.name}` : appliesTo === "spend_request" ? "New spending request workflow" : "New workflow"}</DialogTitle>
          <DialogDescription>Changes apply to {appliesTo === "spend_request" ? "spending requests" : "expenses"} submitted from now on.</DialogDescription>
        </DialogHeader>
        <WorkflowForm key={formKey} workflow={workflow} options={options} currency={currency} advanced={advanced} appliesTo={appliesTo}
          onSaved={() => { setOpen(false); setFormKey((k) => k + 1); }} />
      </DialogContent>
    </Dialog>
  );
}
