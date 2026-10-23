"use client";
// Language: TypeScript (React) — create/edit a subscription plan in a dialog. Submits to the
// upsertPlan Server Action (platform_upsert_plan). Blank limits mean unlimited (JSON null).
import { useActionState, useState } from "react";
import { toast } from "sonner";
import { Pencil, Plus } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { upsertPlan } from "../actions";

export interface PlanFormValues {
  code: string;
  name: string;
  description: string;
  is_public: boolean;
  is_active: boolean;
  /** Decimal string in display_currency, e.g. "29.00" */
  display_price: string;
  display_currency: string;
  billing_interval: "" | "month" | "year";
  stripe_price_id: string;
  max_members: string;
  ai_extractions_per_month: string;
  features: string[];
  sort_order: number;
}

export function PlanDialog({ values, features, currencies, mode }: {
  values: PlanFormValues;
  /** Optional (non-core) features that can be included in a plan */
  features: Array<{ code: string; name: string }>;
  currencies: Array<{ code: string; name: string }>;
  mode: "create" | "edit";
}) {
  const [open, setOpen] = useState(false);
  // Close the dialog from the action wrapper on success (no state-syncing effect needed).
  const [state, formAction] = useActionState<ActionState, FormData>(async (prev, fd) => {
    const r = await upsertPlan(prev, fd);
    if (r.ok) {
      toast.success(r.message ?? "Plan saved");
      setOpen(false);
    }
    return r;
  }, { ok: false });
  const id = (k: string) => `${values.code || "new"}-${k}`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {mode === "create"
          ? <Button type="button"><Plus /> New plan</Button>
          : <Button type="button" variant="outline" size="sm" aria-label={`Edit ${values.name}`}><Pencil /> Edit</Button>}
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "Create a plan" : `Edit ${values.name}`}</DialogTitle>
          <DialogDescription>
            Changes apply to every company on this plan straight away (limits and included modules). Prices shown here are
            informational — Stripe charges the price behind the Stripe price ID.
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-5">
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="sr-only">Plan details</legend>
            <div className="space-y-1.5">
              <Label htmlFor={id("code")}>Plan code</Label>
              {mode === "edit" ? (
                <>
                  <input type="hidden" name="code" value={values.code} />
                  <Input id={id("code")} value={values.code} readOnly aria-describedby={id("code-hint")} className="bg-muted" />
                  <p id={id("code-hint")} className="text-xs text-muted-foreground">Codes cannot be changed once created.</p>
                </>
              ) : (
                <>
                  <Input id={id("code")} name="code" required pattern="[a-z0-9_]{2,40}" maxLength={40} placeholder="e.g. growth_annual"
                    aria-describedby={id("code-hint")} />
                  <p id={id("code-hint")} className="text-xs text-muted-foreground">2–40 lower-case letters, numbers or underscores. Permanent.</p>
                </>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id("name")}>Name</Label>
              <Input id={id("name")} name="name" required minLength={2} maxLength={80} defaultValue={values.name} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={id("description")}>Description</Label>
              <Textarea id={id("description")} name="description" maxLength={500} defaultValue={values.description} className="min-h-[64px]" />
            </div>
          </fieldset>

          <fieldset className="grid gap-4 sm:grid-cols-3">
            <legend className="mb-2 text-sm font-semibold">Price and Stripe</legend>
            <div className="space-y-1.5">
              <Label htmlFor={id("price")}>Display price</Label>
              <Input id={id("price")} name="display_price" inputMode="decimal" defaultValue={values.display_price} placeholder="e.g. 29.00" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id("currency")}>Currency</Label>
              <NativeSelect id={id("currency")} name="display_currency" defaultValue={values.display_currency}>
                <option value="">None</option>
                {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id("interval")}>Billing interval</Label>
              <NativeSelect id={id("interval")} name="billing_interval" defaultValue={values.billing_interval}>
                <option value="">None (e.g. trial)</option>
                <option value="month">Monthly</option>
                <option value="year">Yearly</option>
              </NativeSelect>
            </div>
            <div className="space-y-1.5 sm:col-span-3">
              <Label htmlFor={id("stripe")}>Stripe price ID</Label>
              <Input id={id("stripe")} name="stripe_price_id" defaultValue={values.stripe_price_id} pattern="price_[A-Za-z0-9]+"
                placeholder="price_1AbC…" aria-describedby={id("stripe-hint")} />
              <p id={id("stripe-hint")} className="text-xs text-muted-foreground">
                Must exactly match the recurring price in Stripe (test or live mode, matching this environment). The webhook maps the
                Stripe price to this plan, so each price ID can belong to one plan only. Leave blank to hide the plan from self-serve checkout.
              </p>
            </div>
          </fieldset>

          <fieldset className="grid gap-4 sm:grid-cols-3">
            <legend className="mb-2 text-sm font-semibold">Limits <span className="font-normal text-muted-foreground">(blank = unlimited)</span></legend>
            <div className="space-y-1.5">
              <Label htmlFor={id("members")}>Maximum people</Label>
              <Input id={id("members")} name="max_members" type="number" min={0} step={1} inputMode="numeric" defaultValue={values.max_members} placeholder="Unlimited" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id("ai")}>AI receipt readings / month</Label>
              <Input id={id("ai")} name="ai_extractions_per_month" type="number" min={0} step={1} inputMode="numeric" defaultValue={values.ai_extractions_per_month} placeholder="Unlimited" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id("sort")}>Sort order</Label>
              <Input id={id("sort")} name="sort_order" type="number" min={0} max={10000} step={1} defaultValue={values.sort_order} />
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Included optional modules <span className="font-normal text-muted-foreground">(core features are always included)</span></legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {features.map((f) => (
                <label key={f.code} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="features" value={f.code} defaultChecked={values.features.includes(f.code)} className="h-4 w-4 accent-[var(--primary)]" />
                  {f.name}
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-3 sm:flex-row sm:gap-6">
            <legend className="sr-only">Visibility</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="is_active" defaultChecked={values.is_active} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
              <span><span className="font-medium">Active</span><span className="block text-xs text-muted-foreground">Inactive plans cannot be chosen; existing subscribers keep them.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="is_public" defaultChecked={values.is_public} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
              <span><span className="font-medium">Public</span><span className="block text-xs text-muted-foreground">Shown on the company billing page (needs a Stripe price ID).</span></span>
            </label>
          </fieldset>

          <div className="space-y-1.5">
            <Label htmlFor={id("reason")}>Reason <span aria-hidden className="text-destructive">*</span></Label>
            <Textarea id={id("reason")} name="reason" required minLength={5} maxLength={500} className="min-h-[64px]"
              placeholder="e.g. New annual pricing agreed with Finance" />
          </div>
          {!state.ok && state.error && <Alert variant="destructive">{state.error}</Alert>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild><Button type="button" variant="ghost">Cancel</Button></DialogClose>
            <SubmitButton pendingText="Saving…">{mode === "create" ? "Create plan" : "Save plan"}</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
