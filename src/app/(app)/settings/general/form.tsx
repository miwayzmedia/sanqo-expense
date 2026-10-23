"use client";
// Language: TypeScript (React) — company settings form. One form, grouped into cards; the whole
// form is disabled (fieldset) when the company is read-only. Saving calls a Server Action.
import { useActionState, useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { updateSettings } from "./actions";

export interface SettingsValues {
  name: string;
  industry: string;
  country_code: string;
  base_currency: string;
  timezone: string;
  locale: string;
  financial_year_start_month: number;
  financial_year_start_day: number;
  expense_reference_prefix: string;
  max_upload_mb: number;
  mfa_required_for_privileged: boolean;
  /** Decimal string in the base currency, e.g. "25.00" */
  receipt_required_over: string;
  duplicate_date_window_days: number;
  submission_window_days: number | null;
  allow_employee_fx_rates: boolean;
  mileage_unit: "mile" | "km";
}

type Opt = { value: string; label: string };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Time zones come from the browser's Intl data. The server snapshot is null so the first
// (hydrating) render only contains the current value — this avoids a hydration mismatch
// between Node's and the browser's time-zone lists.
let zoneCache: string[] | null = null;
function clientZones(): string[] {
  if (!zoneCache) {
    try { zoneCache = Intl.supportedValuesOf("timeZone"); } catch { zoneCache = ["Europe/London", "UTC"]; }
  }
  return zoneCache;
}
const noopSubscribe = () => () => {};

export function SettingsForm({ values, countries, currencies, locales, industries, currencyLocked, readOnly, aal2 }: {
  values: SettingsValues;
  countries: Opt[];
  currencies: Opt[];
  locales: Opt[];
  industries: string[];
  /** True when we can already see submitted expenses (the database enforces this either way) */
  currencyLocked: boolean;
  readOnly: boolean;
  /** Whether the admin has completed two-step verification in this session */
  aal2: boolean;
}) {
  const [state, action] = useActionState(updateSettings, { ok: false } as ActionState);
  useEffect(() => { if (state.ok && state.message) toast.success(state.message); }, [state]);

  const zones = useSyncExternalStore(noopSubscribe, clientZones, () => null);
  // Always include the saved value, even if the browser does not list it (e.g. a legacy alias).
  const zoneList = zones ? (zones.includes(values.timezone) ? zones : [values.timezone, ...zones]) : [values.timezone];
  const industryList = values.industry && !industries.includes(values.industry) ? [values.industry, ...industries] : industries;

  return (
    <form action={action} className="space-y-6" aria-describedby={state.error ? "settings-error" : undefined}>
      <fieldset disabled={readOnly} className="space-y-6">
        <legend className="sr-only">Company settings</legend>

        <Card>
          <CardHeader><CardTitle>Company details</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="name">Company name</Label>
              <Input id="name" name="name" defaultValue={values.name} required minLength={2} maxLength={200} autoComplete="organization" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="industry">Industry</Label>
              <NativeSelect id="industry" name="industry" defaultValue={values.industry}>
                <option value="">Not specified</option>
                {industryList.map((i) => <option key={i} value={i}>{i}</option>)}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="country_code">Country</Label>
              <NativeSelect id="country_code" name="country_code" defaultValue={values.country_code} required>
                {!values.country_code && <option value="">Choose…</option>}
                {countries.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </NativeSelect>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Currency, time and financial year</CardTitle>
            <CardDescription>Used for reports, deadlines and &ldquo;today&rdquo; across the company.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="base_currency">Base currency</Label>
              {/* A disabled select is not submitted, so the current value is sent from a hidden input instead. */}
              {currencyLocked && <input type="hidden" name="base_currency" value={values.base_currency} />}
              <NativeSelect id="base_currency" name={currencyLocked ? undefined : "base_currency"} defaultValue={values.base_currency}
                disabled={currencyLocked} aria-describedby="base_currency-hint">
                {currencies.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </NativeSelect>
              <p id="base_currency-hint" className="text-xs text-muted-foreground">
                Reports, budgets and reimbursements use this currency. It cannot change once any expense has been submitted
                {currencyLocked ? " — your company already has submitted expenses, so it is now fixed." : "."}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="timezone">Time zone</Label>
              <NativeSelect id="timezone" name="timezone" defaultValue={values.timezone} key={zones ? "full" : "initial"} required>
                {zoneList.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="locale">Date and number format</Label>
              <NativeSelect id="locale" name="locale" defaultValue={values.locale} required>
                {locales.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </NativeSelect>
            </div>
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium">Financial year starts on</legend>
              <div className="grid grid-cols-[1fr_6rem] gap-2">
                <div>
                  <Label htmlFor="financial_year_start_month" className="sr-only">Month</Label>
                  <NativeSelect id="financial_year_start_month" name="financial_year_start_month" defaultValue={String(values.financial_year_start_month)}>
                    {MONTHS.map((m, i) => <option key={m} value={String(i + 1)}>{m}</option>)}
                  </NativeSelect>
                </div>
                <div>
                  <Label htmlFor="financial_year_start_day" className="sr-only">Day</Label>
                  <NativeSelect id="financial_year_start_day" name="financial_year_start_day" defaultValue={String(values.financial_year_start_day)}>
                    {Array.from({ length: 28 }, (_, i) => <option key={i} value={String(i + 1)}>{i + 1}</option>)}
                  </NativeSelect>
                </div>
              </div>
            </fieldset>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Expense rules</CardTitle>
            <CardDescription>Company-wide rules applied to every expense. Detailed per-category limits live under Policies.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="expense_reference_prefix">Expense reference prefix</Label>
              <Input id="expense_reference_prefix" name="expense_reference_prefix" defaultValue={values.expense_reference_prefix}
                required maxLength={12} pattern="[A-Za-z0-9\-]{1,12}" className="uppercase" aria-describedby="prefix-hint" />
              <p id="prefix-hint" className="text-xs text-muted-foreground">For example EXP- gives EXP-000123. Applies to new expenses.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="max_upload_mb">Maximum receipt file size (MB)</Label>
              <Input id="max_upload_mb" name="max_upload_mb" type="number" inputMode="numeric" min={1} max={50} step={1}
                defaultValue={values.max_upload_mb} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="receipt_required_over">Receipt required at or above ({values.base_currency})</Label>
              <Input id="receipt_required_over" name="receipt_required_over" inputMode="decimal" defaultValue={values.receipt_required_over}
                placeholder="0.00" aria-describedby="receipt-hint" />
              <p id="receipt-hint" className="text-xs text-muted-foreground">Enter 0 to require a receipt for every expense. Mileage claims are exempt.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="duplicate_date_window_days">Duplicate check date window (days)</Label>
              <Input id="duplicate_date_window_days" name="duplicate_date_window_days" type="number" inputMode="numeric" min={0} max={30} step={1}
                defaultValue={values.duplicate_date_window_days} required aria-describedby="dup-hint" />
              <p id="dup-hint" className="text-xs text-muted-foreground">0 = only flag same merchant and amount on the same day.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="submission_window_days">Submit within (days of the expense date)</Label>
              <Input id="submission_window_days" name="submission_window_days" type="number" inputMode="numeric" min={1} max={3650} step={1}
                defaultValue={values.submission_window_days ?? ""} placeholder="No limit" aria-describedby="window-hint" />
              <p id="window-hint" className="text-xs text-muted-foreground">Leave blank for no deadline.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mileage_unit">Mileage unit</Label>
              <NativeSelect id="mileage_unit" name="mileage_unit" defaultValue={values.mileage_unit}>
                <option value="mile">Miles</option>
                <option value="km">Kilometres</option>
              </NativeSelect>
            </div>
            <label className="flex items-start gap-2 text-sm sm:col-span-2">
              <input type="checkbox" name="allow_employee_fx_rates" defaultChecked={values.allow_employee_fx_rates}
                className="mt-0.5 h-4 w-4 accent-[var(--primary)]" aria-describedby="fx-hint" />
              <span>
                Let employees enter their own exchange rate
                <span id="fx-hint" className="block text-xs text-muted-foreground">Only used when no company or reference rate exists. Approvers see a flag on these expenses.</span>
              </span>
            </label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Security</CardTitle></CardHeader>
          <CardContent>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="mfa_required_for_privileged" defaultChecked={values.mfa_required_for_privileged}
                className="mt-0.5 h-4 w-4 accent-[var(--primary)]" aria-describedby="mfa-hint" />
              <span>
                Require two-step verification for Company Admins, Finance Admins and Auditors
                <span id="mfa-hint" className="block text-xs text-muted-foreground">
                  Strongly recommended. People with these roles cannot use their privileges until they verify with an authenticator app.
                  {!aal2 && " To switch this off you must first verify with two-step verification yourself."}
                </span>
              </span>
            </label>
          </CardContent>
        </Card>
      </fieldset>

      {state.error && <Alert id="settings-error" variant="destructive">{state.error}</Alert>}
      <div className="flex justify-end">
        <SubmitButton disabled={readOnly} pendingText="Saving…">Save settings</SubmitButton>
      </div>
    </form>
  );
}
