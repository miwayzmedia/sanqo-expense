"use client";
// Language: TypeScript (React) — add/edit a subscription or contract. The schedule is anchored on
// the next payment date; renewal and notice dates drive reminders. Card details are never stored.
import { useState, useTransition } from "react";
import { Loader2, Save } from "lucide-react";
import type { Option } from "@/lib/types";
import { saveSubscription, type SubscriptionInput } from "@/app/(app)/subscriptions/actions";
import { addDays } from "@/lib/dates";
import { Alert, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";

export interface SubscriptionFormOptions {
  categories: Option[]; departments: Option[]; costCentres: Option[]; currencies: Array<{ code: string; name: string }>;
  people: Array<{ id: string; name: string }>; budgets: Array<{ id: string; name: string }>;
}

export function SubscriptionForm({ id, initial, options, priceEditable }: {
  id: string | null; initial: SubscriptionInput; options: SubscriptionFormOptions; priceEditable: boolean;
}) {
  const [v, setV] = useState<SubscriptionInput>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof SubscriptionInput>(k: K, val: SubscriptionInput[K]) => setV((s) => ({ ...s, [k]: val }));
  const priceChanged = id !== null && (v.amount !== initial.amount || v.currency !== initial.currency);
  const notice = Number(v.notice_period_days || 0);
  const deadline = v.auto_renew && v.renewal_date && notice > 0 ? addDays(v.renewal_date, -notice) : null;
  const p = id ? `vs-${id}` : "vs-new";

  return (
    <form className="space-y-6" onSubmit={(e) => {
      e.preventDefault(); setError(null);
      start(async () => { const r = await saveSubscription(id, v); if (r && !r.ok) setError(r.error ?? "Could not save"); });
    }}>
      <Card>
        <CardHeader><CardTitle>Subscription or contract</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor={`${p}-name`}>Name</Label>
            <Input id={`${p}-name`} value={v.name} onChange={(e) => set("name", e.target.value)} required maxLength={160} placeholder="e.g. Microsoft 365 Business" /></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-supplier`}>Supplier / vendor</Label>
            <Input id={`${p}-supplier`} value={v.supplier_name} onChange={(e) => set("supplier_name", e.target.value)} required maxLength={200} /></div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor={`${p}-desc`}>Description (optional)</Label>
            <Textarea id={`${p}-desc`} value={v.description} onChange={(e) => set("description", e.target.value)} maxLength={2000} className="min-h-[60px]" /></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-cat`}>Category</Label>
            <NativeSelect id={`${p}-cat`} value={v.category_id} onChange={(e) => set("category_id", e.target.value)}>
              <option value="">None</option>{options.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect></div>
          {id === null && (
            <div className="space-y-1.5"><Label htmlFor={`${p}-status`}>Status</Label>
              <NativeSelect id={`${p}-status`} value={v.status} onChange={(e) => set("status", e.target.value as "active" | "trial")}>
                <option value="active">Active</option><option value="trial">Free trial</option></NativeSelect></div>
          )}
          {v.status === "trial" && (
            <div className="space-y-1.5"><Label htmlFor={`${p}-trial`}>Trial ends</Label>
              <Input id={`${p}-trial`} type="date" value={v.trial_ends_on} onChange={(e) => set("trial_ends_on", e.target.value)} /></div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Cost and billing</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5"><Label htmlFor={`${p}-amount`}>Amount per payment</Label>
            <Input id={`${p}-amount`} value={v.amount} onChange={(e) => set("amount", e.target.value)} inputMode="decimal" required disabled={!priceEditable} autoComplete="off" /></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-cur`}>Currency</Label>
            <NativeSelect id={`${p}-cur`} value={v.currency} onChange={(e) => set("currency", e.target.value)} disabled={!priceEditable}>
              {options.currencies.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}</NativeSelect></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-freq`}>Billing frequency</Label>
            <NativeSelect id={`${p}-freq`} value={v.billing_frequency} onChange={(e) => set("billing_frequency", e.target.value as SubscriptionInput["billing_frequency"])}>
              <option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option>
              <option value="semi_annual">Every 6 months</option><option value="annual">Annually</option><option value="custom">Custom interval…</option>
            </NativeSelect></div>
          {v.billing_frequency === "custom" && (
            <div className="flex items-end gap-2 sm:col-span-3">
              <div className="w-28 space-y-1.5"><Label htmlFor={`${p}-count`}>Every</Label>
                <Input id={`${p}-count`} type="number" min={1} max={60} value={String(v.interval_count)} onChange={(e) => set("interval_count", e.target.value)} /></div>
              <div className="w-40 space-y-1.5"><Label htmlFor={`${p}-unit`} className="sr-only">Unit</Label>
                <NativeSelect id={`${p}-unit`} value={v.interval_unit} onChange={(e) => set("interval_unit", e.target.value as SubscriptionInput["interval_unit"])}>
                  <option value="day">days (7 or more)</option><option value="week">weeks</option><option value="month">months</option><option value="year">years</option></NativeSelect></div>
            </div>
          )}
          <div className="space-y-1.5"><Label htmlFor={`${p}-start`}>Start date</Label>
            <Input id={`${p}-start`} type="date" value={v.start_date} onChange={(e) => set("start_date", e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-next`}>Next payment date</Label>
            <Input id={`${p}-next`} type="date" value={v.next_payment_date} onChange={(e) => set("next_payment_date", e.target.value)} required /></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-pay`}>Payment method (description only)</Label>
            <Input id={`${p}-pay`} value={v.payment_method_note} onChange={(e) => set("payment_method_note", e.target.value)} maxLength={120}
              placeholder="e.g. Company Amex ending 1004" aria-describedby={`${p}-pay-hint`} />
            <p id={`${p}-pay-hint`} className="text-xs text-muted-foreground">Never enter card numbers, expiry dates or security codes.</p></div>
          {priceChanged && (
            <div className="space-y-1.5 sm:col-span-3"><Label htmlFor={`${p}-reason`}>Reason for the price change (kept in the price history)</Label>
              <Input id={`${p}-reason`} value={v.price_change_reason} onChange={(e) => set("price_change_reason", e.target.value)} maxLength={500} placeholder="e.g. Annual uplift" /></div>
          )}
          {!priceEditable && <p className="text-xs text-muted-foreground sm:col-span-3">Use <strong>Record price change</strong> on the subscription page to change the price with an effective date.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Renewal and notice</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <label className="flex items-center gap-2 text-sm sm:col-span-3">
            <input type="checkbox" checked={v.auto_renew} onChange={(e) => set("auto_renew", e.target.checked)} className="h-4 w-4 accent-[var(--primary)]" />
            Renews automatically unless notice is given
          </label>
          <div className="space-y-1.5"><Label htmlFor={`${p}-renew`}>Renewal date</Label>
            <Input id={`${p}-renew`} type="date" value={v.renewal_date} onChange={(e) => set("renewal_date", e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-term`}>Renewal term (months)</Label>
            <Input id={`${p}-term`} type="number" min={1} max={120} value={String(v.renewal_term_months)} onChange={(e) => set("renewal_term_months", e.target.value)} placeholder="12" /></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-notice`}>Notice period (days)</Label>
            <Input id={`${p}-notice`} type="number" min={0} max={730} value={String(v.notice_period_days)} onChange={(e) => set("notice_period_days", e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-end`}>Contract end date (if fixed)</Label>
            <Input id={`${p}-end`} type="date" value={v.contract_end_date} onChange={(e) => set("contract_end_date", e.target.value)} /></div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor={`${p}-rem`}>Reminder days (optional override)</Label>
            <Input id={`${p}-rem`} value={v.reminder_days} onChange={(e) => set("reminder_days", e.target.value)} placeholder="Company default, e.g. 60, 30, 14, 7, 0" /></div>
          {deadline && <p className="rounded-md bg-cream px-3 py-2 text-sm sm:col-span-3">Notice must reach the supplier by <strong>{deadline.split("-").reverse().join("/")}</strong> to stop the renewal.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Ownership and coding</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor={`${p}-owner`}>Responsible person</Label>
            <NativeSelect id={`${p}-owner`} value={v.owner_user_id} onChange={(e) => set("owner_user_id", e.target.value)}>
              <option value="">No owner</option>{options.people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</NativeSelect></div>
          <div className="space-y-1.5"><Label htmlFor={`${p}-budget`}>Budget allocation</Label>
            <NativeSelect id={`${p}-budget`} value={v.budget_id} onChange={(e) => set("budget_id", e.target.value)}>
              <option value="">None</option>{options.budgets.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</NativeSelect></div>
          {options.departments.length > 0 && (
            <div className="space-y-1.5"><Label htmlFor={`${p}-dept`}>Department</Label>
              <NativeSelect id={`${p}-dept`} value={v.department_id} onChange={(e) => set("department_id", e.target.value)}>
                <option value="">None</option>{options.departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</NativeSelect></div>
          )}
          {options.costCentres.length > 0 && (
            <div className="space-y-1.5"><Label htmlFor={`${p}-cc`}>Cost centre</Label>
              <NativeSelect id={`${p}-cc`} value={v.cost_centre_id} onChange={(e) => set("cost_centre_id", e.target.value)}>
                <option value="">None</option>{options.costCentres.map((x) => <option key={x.id} value={x.id}>{x.code ? `${x.code} · ` : ""}{x.name}</option>)}</NativeSelect></div>
          )}
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor={`${p}-notes`}>Internal notes</Label>
            <Textarea id={`${p}-notes`} value={v.notes} onChange={(e) => set("notes", e.target.value)} maxLength={4000} className="min-h-[60px]" /></div>
        </CardContent>
      </Card>

      {error && <Alert variant="destructive">{error}</Alert>}
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <Save />} {id ? "Save changes" : "Add subscription"}</Button>
      </div>
    </form>
  );
}
