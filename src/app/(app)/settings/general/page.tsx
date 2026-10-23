// Language: TypeScript (React) — company settings page: details, currency/time/financial year,
// expense rules and the MFA requirement. Reads current values under RLS; saving goes through
// public.update_organisation_settings via a Server Action.
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { COUNTRY_CODES, INDUSTRIES, countryName } from "@/lib/geo/countries";
import { minorToDecimalString } from "@/lib/money";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/card";
import { SettingsForm, type SettingsValues } from "./form";

export const metadata = { title: "Company settings" };

// Locales offered for date and number formatting (must match ^[a-z]{2}(-[A-Z]{2})?$ in the database).
const LOCALES = ["en-GB", "en-IE", "en-US", "en-CA", "en-AU", "en-NZ", "en-ZA", "en-IN", "en-SG", "de-DE", "de-AT", "de-CH",
  "fr-FR", "fr-BE", "fr-CA", "es-ES", "es-MX", "it-IT", "nl-NL", "nl-BE", "pt-PT", "pt-BR", "sv-SE", "nb-NO", "da-DK",
  "fi-FI", "pl-PL", "cs-CZ", "ja-JP"];

function localeLabel(code: string): string {
  try {
    return new Intl.DisplayNames(["en-GB"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

export default async function GeneralSettingsPage() {
  const session = await requirePermission("org.manage_settings");
  const supabase = await createClient();
  const orgId = session.org.organisation.id;

  const [{ data: org }, { data: settings }, { data: currencies }, { count: submitted }] = await Promise.all([
    supabase.from("organisations").select("name, industry, country_code").eq("id", orgId).maybeSingle(),
    supabase.from("organisation_settings").select("*").eq("organisation_id", orgId).maybeSingle(),
    supabase.from("currencies").select("code, name").eq("is_active", true).order("code"),
    // Only a hint for the UI: the database refuses a currency change after any submission,
    // even ones this user cannot see.
    supabase.from("expenses").select("id", { count: "exact", head: true }).neq("status", "draft"),
  ]);

  if (!org || !settings) {
    return (
      <>
        <PageHeader title="Company" />
        <Alert variant="destructive">We could not load your company settings. Please refresh the page or try again later.</Alert>
      </>
    );
  }

  const s = settings as typeof session.org.settings;
  const values: SettingsValues = {
    name: org.name as string,
    industry: (org.industry as string | null) ?? "",
    country_code: (org.country_code as string | null) ?? "",
    base_currency: s.base_currency,
    timezone: s.timezone,
    locale: s.locale,
    financial_year_start_month: s.financial_year_start_month,
    financial_year_start_day: s.financial_year_start_day,
    expense_reference_prefix: s.expense_reference_prefix,
    max_upload_mb: s.max_upload_mb,
    mfa_required_for_privileged: s.mfa_required_for_privileged,
    receipt_required_over: minorToDecimalString(Number(s.receipt_required_over_minor), s.base_currency),
    duplicate_date_window_days: s.duplicate_date_window_days,
    submission_window_days: s.submission_window_days,
    allow_employee_fx_rates: s.allow_employee_fx_rates,
    mileage_unit: s.mileage_unit,
  };

  // Option labels are computed on the server so server and client render identical text.
  const countries = COUNTRY_CODES.map((c) => ({ value: c, label: countryName(c) })).sort((a, b) => a.label.localeCompare(b.label));
  const locales = (LOCALES.includes(s.locale) ? LOCALES : [s.locale, ...LOCALES]).map((l) => ({ value: l, label: `${localeLabel(l)} (${l})` }));
  const currencyOptions = ((currencies ?? []) as Array<{ code: string; name: string }>).map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` }));
  const readOnly = session.org.access_state !== "full";

  return (
    <>
      <PageHeader title="Company" description="Company details, currency, time zone, financial year and company-wide expense rules." />
      {readOnly && (
        <Alert variant="warning" className="mb-6">
          Your company is in read-only mode because the subscription is not active, so settings cannot be changed.
          Renew under Plan &amp; billing to make changes again.
        </Alert>
      )}
      <SettingsForm values={values} countries={countries} currencies={currencyOptions} locales={locales}
        industries={[...INDUSTRIES]} currencyLocked={(submitted ?? 0) > 0} readOnly={readOnly} aal2={session.aal === "aal2"} />
    </>
  );
}
