"use client";
// Language: TypeScript (React) — create/edit a spending request. Save as draft or submit for
// approval; the server converts the amount to minor units, fixes the exchange rate on
// submission and decides the approval route. Nothing here can change the status directly.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Save, Send } from "lucide-react";
import type { Option } from "@/lib/types";
import { minorUnits } from "@/lib/money";
import { saveSpendRequest, type RequestInput } from "@/app/(app)/spending-requests/actions";
import { Alert, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";

export interface RequestFormOptions {
  categories: Option[];
  departments: Option[];
  costCentres: Option[];
  projects: Option[];
  currencies: Array<{ code: string; name: string }>;
}

const PRIORITIES = [
  { value: "low", label: "Low — whenever convenient" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High — needed soon" },
  { value: "urgent", label: "Urgent — needed within days" },
] as const;

export function RequestForm({ id, initial, options, baseCurrency, multiCurrency, projectsOn, locked, rules }: {
  id: string | null;
  initial: RequestInput;
  options: RequestFormOptions;
  baseCurrency: string;
  multiCurrency: boolean;
  projectsOn: boolean;
  locked: boolean;
  rules: { financeFrom: string | null; validityDays: number; tolerancePct: number };
}) {
  const router = useRouter();
  const [v, setV] = useState<RequestInput>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [mode, setMode] = useState<"save" | "submit" | null>(null);
  const set = <K extends keyof RequestInput>(k: K, val: RequestInput[K]) => setV((s) => ({ ...s, [k]: val }));
  const units = minorUnits(v.currency);

  function run(submit: boolean) {
    setError(null);
    setMode(submit ? "submit" : "save");
    start(async () => {
      const r = await saveSpendRequest(id, v, submit);
      if (!r.ok) {
        setError(r.error ?? "Could not save");
        // A new draft may have been saved even though submission failed.
        if (!id && r.data?.id) router.replace(`/spending-requests/${r.data.id}/edit`);
        return;
      }
      toast.success(r.message ?? "Saved");
      if (!id && r.data?.id) router.replace(`/spending-requests/${r.data.id}/edit`);
      else router.refresh();
    });
  }

  const p = id ? `sr-${id}` : "sr-new";
  return (
    <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); run(true); }} aria-describedby={`${p}-help`}>
      <Card>
        <CardHeader><CardTitle>What do you need to buy?</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`${p}-title`}>Request title</Label>
            <Input id={`${p}-title`} value={v.title} onChange={(e) => set("title", e.target.value)} maxLength={160} required disabled={locked}
              placeholder="e.g. Laptop for new starter" />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`${p}-why`}>Business justification</Label>
            <Textarea id={`${p}-why`} value={v.justification} onChange={(e) => set("justification", e.target.value)} maxLength={4000} required
              disabled={locked} placeholder="Why is this needed, and what happens if it isn't approved?" aria-describedby={`${p}-why-hint`} />
            <p id={`${p}-why-hint`} className="text-xs text-muted-foreground">At least 10 characters. Approvers see this first.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-amount`}>Estimated amount</Label>
            <Input id={`${p}-amount`} value={v.amount} onChange={(e) => set("amount", e.target.value)} inputMode="decimal" required disabled={locked}
              placeholder={units === 0 ? "e.g. 15000" : "e.g. 1250.00"} autoComplete="off" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-currency`}>Currency</Label>
            <NativeSelect id={`${p}-currency`} value={v.currency} onChange={(e) => set("currency", e.target.value)} disabled={locked || !multiCurrency}>
              {(multiCurrency ? options.currencies : options.currencies.filter((c) => c.code === baseCurrency)).map((c) =>
                <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
            </NativeSelect>
            {v.currency !== baseCurrency && (
              <p className="text-xs text-muted-foreground">Converted to {baseCurrency} at the latest rate when you submit. The rate is then fixed.</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-cat`}>Expense category</Label>
            <NativeSelect id={`${p}-cat`} value={v.category_id} onChange={(e) => set("category_id", e.target.value)} required disabled={locked}>
              <option value="">Choose…</option>
              {options.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-date`}>Expected spending date</Label>
            <Input id={`${p}-date`} type="date" value={v.expected_date} onChange={(e) => set("expected_date", e.target.value)}
              required disabled={locked} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-merchant`}>Supplier (if known)</Label>
            <Input id={`${p}-merchant`} value={v.merchant_name} onChange={(e) => set("merchant_name", e.target.value)} maxLength={200} disabled={locked} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${p}-priority`}>Priority</Label>
            <NativeSelect id={`${p}-priority`} value={v.priority} onChange={(e) => set("priority", e.target.value as RequestInput["priority"])} disabled={locked}>
              {PRIORITIES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
            </NativeSelect>
          </div>
        </CardContent>
      </Card>

      {(options.departments.length > 0 || options.costCentres.length > 0 || (projectsOn && options.projects.length > 0)) && (
        <Card>
          <CardHeader><CardTitle>Coding</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3">
            {options.departments.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor={`${p}-dept`}>Department</Label>
                <NativeSelect id={`${p}-dept`} value={v.department_id} onChange={(e) => set("department_id", e.target.value)} disabled={locked}>
                  <option value="">None</option>
                  {options.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </NativeSelect>
              </div>
            )}
            {options.costCentres.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor={`${p}-cc`}>Cost centre</Label>
                <NativeSelect id={`${p}-cc`} value={v.cost_centre_id} onChange={(e) => set("cost_centre_id", e.target.value)} disabled={locked}>
                  <option value="">None</option>
                  {options.costCentres.map((c) => <option key={c.id} value={c.id}>{c.code ? `${c.code} · ` : ""}{c.name}</option>)}
                </NativeSelect>
              </div>
            )}
            {projectsOn && options.projects.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor={`${p}-proj`}>Project or client</Label>
                <NativeSelect id={`${p}-proj`} value={v.project_id} onChange={(e) => set("project_id", e.target.value)} disabled={locked}>
                  <option value="">None</option>
                  {options.projects.map((c) => <option key={c.id} value={c.id}>{c.code ? `${c.code} · ` : ""}{c.name}</option>)}
                </NativeSelect>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle>Anything else?</CardTitle></CardHeader>
        <CardContent className="space-y-1.5">
          <Label htmlFor={`${p}-notes`}>Additional notes (optional)</Label>
          <Textarea id={`${p}-notes`} value={v.notes} onChange={(e) => set("notes", e.target.value)} maxLength={2000} disabled={locked} />
        </CardContent>
      </Card>

      <div id={`${p}-help`} className="rounded-lg bg-cream p-3 text-sm text-muted-foreground">
        <p>Your line manager approves first{rules.financeFrom ? `; Finance also approves requests of ${rules.financeFrom} or more` : ""}.
          Once approved, the money is reserved against your budget for {rules.validityDays} days after the expected date. You then claim it with
          a normal expense and receipt{rules.tolerancePct > 0 ? `, up to ${rules.tolerancePct}% over the approved amount` : ""}.</p>
      </div>

      {error && <Alert variant="destructive">{error}</Alert>}
      {!locked && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={() => run(false)}>
            {pending && mode === "save" ? <Loader2 className="animate-spin" /> : <Save />} Save draft
          </Button>
          <Button type="submit" disabled={pending}>
            {pending && mode === "submit" ? <Loader2 className="animate-spin" /> : <Send />} Submit for approval
          </Button>
        </div>
      )}
    </form>
  );
}
