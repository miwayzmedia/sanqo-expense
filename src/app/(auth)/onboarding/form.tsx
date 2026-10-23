"use client";
// Language: TypeScript (React) — company details with country-based defaults
import { useActionState, useMemo, useState } from "react";
import { createOrganisation, type FormState } from "@/app/(auth)/actions";
import { COUNTRY_CODES, COUNTRY_DEFAULTS, INDUSTRIES, countryName } from "@/lib/geo/countries";
import { Alert } from "@/components/ui/card";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";

export function OnboardingForm({ currencies, disabled }: { currencies: Array<{ code: string; name: string }>; disabled: boolean }) {
  const [state, action] = useActionState(createOrganisation, {} as FormState);
  const [country, setCountry] = useState("GB");
  const [currency, setCurrency] = useState("GBP");
  const [timezone, setTimezone] = useState(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London"; } catch { return "Europe/London"; }
  });
  const zones = useMemo(() => {
    try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); }
    catch { return ["Europe/London", "UTC"]; }
  }, []);
  const countries = useMemo(() => COUNTRY_CODES.map((c) => ({ code: c, name: countryName(c) })).sort((a, b) => a.name.localeCompare(b.name)), []);

  function onCountry(c: string) {
    setCountry(c);
    const d = COUNTRY_DEFAULTS[c];
    if (d) { setCurrency(d.currency); setTimezone(d.timezone); }
  }

  return (
    <form action={action} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="name">Company name</Label>
        <Input id="name" name="name" required minLength={2} maxLength={200} autoComplete="organization" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="industry">Industry</Label>
        <NativeSelect id="industry" name="industry" defaultValue="">
          <option value="">Choose (optional)</option>
          {INDUSTRIES.map((i) => <option key={i}>{i}</option>)}
        </NativeSelect>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="country">Country</Label>
          <NativeSelect id="country" name="country" value={country} onChange={(e) => onCountry(e.target.value)}>
            {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="currency">Base currency</Label>
          <NativeSelect id="currency" name="currency" value={currency} onChange={(e) => setCurrency(e.target.value)} aria-describedby="currency-hint">
            {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
          </NativeSelect>
        </div>
      </div>
      <p id="currency-hint" className="-mt-2 text-xs text-muted-foreground">Reports and reimbursements use this currency. It cannot change once expenses are submitted.</p>
      <div className="space-y-1.5">
        <Label htmlFor="timezone">Time zone</Label>
        <NativeSelect id="timezone" name="timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
          {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
        </NativeSelect>
      </div>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <SubmitButton className="w-full" size="lg" disabled={disabled} pendingText="Creating your workspace…">Create workspace</SubmitButton>
      <p className="text-center text-xs text-muted-foreground">Your 14-day trial includes every feature. You can invite your team next.</p>
    </form>
  );
}
