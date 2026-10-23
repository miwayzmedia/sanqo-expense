// Language: TypeScript (React) — Currency & exchange rates (optional module multi_currency):
// base currency, how conversion works, the employee-entered-rate setting, a form to record a
// company rate (fx.manage_rates) and a paginated, filterable list of company and platform
// reference rates (newest first, 50 per page). Reads under RLS.
import Link from "next/link";
import { ArrowLeftRight } from "lucide-react";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatDateTime, todayIn } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label, NativeSelect } from "@/components/ui/input";
import { EmptyState, KeyValue } from "@/components/ui/misc";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RateForm } from "./rate-form";

export const metadata = { title: "Currency & exchange rates" };

const PAGE_SIZE = 50;
const SCOPES = { all: "Company and reference", company: "Company rates only", reference: "Reference rates only" } as const;
type Scope = keyof typeof SCOPES;

interface RateRow {
  id: string; organisation_id: string | null; from_currency: string; to_currency: string; rate: string | number;
  rate_date: string; source: string; created_at: string;
}

/** Human-readable source label: "manual" company rates and e.g. "ecb" reference rates. */
function sourceLabel(source: string): string {
  if (source === "manual") return "Entered by your company";
  if (source.toLowerCase() === "ecb") return "European Central Bank";
  return source;
}

export default async function CurrencyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("fx.manage_rates", "org.manage_settings");
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const settings = session.org.settings;
  const base = settings.base_currency;
  const orgId = session.org.organisation.id;

  // Validate filters; anything unexpected is ignored rather than passed to the query.
  const scope: Scope = one("scope") in SCOPES ? (one("scope") as Scope) : "all";
  const currency = /^[A-Z]{3}$/.test(one("currency").toUpperCase()) ? one("currency").toUpperCase() : "";
  const page = Math.min(Math.max(1, Number.parseInt(one("page"), 10) || 1), 10_000);

  const supabase = await createClient();
  let query = supabase.from("exchange_rates")
    .select("id, organisation_id, from_currency, to_currency, rate, rate_date, source, created_at")
    .order("rate_date", { ascending: false }).order("created_at", { ascending: false })
    // One extra row tells us whether there is a next page without an expensive count.
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (scope === "company") query = query.eq("organisation_id", orgId);
  if (scope === "reference") query = query.is("organisation_id", null);
  if (currency) query = query.or(`from_currency.eq.${currency},to_currency.eq.${currency}`);

  const [{ data, error }, { data: curs }] = await Promise.all([
    query,
    supabase.from("currencies").select("code, name").eq("is_active", true).order("code"),
  ]);
  const all = (data ?? []) as RateRow[];
  const rows = all.slice(0, PAGE_SIZE);
  const hasNext = all.length > PAGE_SIZE;
  const currencies = (curs ?? []) as Array<{ code: string; name: string }>;

  const moduleOn = featureOn(session, "multi_currency");
  const readOnly = session.org.access_state !== "full";
  const canManage = has(session, "fx.manage_rates");
  const canAdd = canManage && moduleOn && !readOnly;
  const canEditCompany = has(session, "org.manage_settings");
  const filtered = scope !== "all" || Boolean(currency);

  const pageHref = (p: number) => {
    const q = new URLSearchParams();
    if (scope !== "all") q.set("scope", scope);
    if (currency) q.set("currency", currency);
    if (p > 1) q.set("page", String(p));
    const s = q.toString();
    return s ? `/settings/currency?${s}` : "/settings/currency";
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Currency & exchange rates" description="Your base currency, how foreign-currency expenses are converted, and the rates used." />

      {readOnly && (
        <Alert variant="warning">
          Your company is in read-only mode because the subscription is not active, so exchange rates cannot be added.
          Renew under Plan &amp; billing to make changes again.
        </Alert>
      )}
      {!moduleOn && (
        <Alert variant="info">
          The Multi-currency module is switched off or not included in your plan. New expenses must be in {base}, and company rates
          cannot be added. Existing foreign-currency expenses keep the rate recorded when they were submitted.
          {has(session, "org.manage_features")
            ? <> Switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>
            : <> A Company Admin can switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>}
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Company currency settings</CardTitle>
            <CardDescription>Set under Company settings.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <KeyValue items={[
              ["Base currency", <span key="b" className="font-semibold">{base}</span>],
              ["Employees may enter their own rate", settings.allow_employee_fx_rates
                ? <Badge key="f" variant="warning">Allowed — flagged to approvers</Badge>
                : <Badge key="f" variant="secondary">Not allowed</Badge>],
            ]} />
            <p className="text-xs text-muted-foreground">
              Reports, budgets, policies and reimbursements all use the base currency.
              {canEditCompany
                ? <> Change these under <Link href="/settings/general" className="font-medium text-foreground underline">Company settings</Link>.</>
                : " A Company Admin can change these under Company settings."}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>How conversion works</CardTitle></CardHeader>
          <CardContent>
            <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
              <li>We use the <strong>most recent rate dated on or before the expense date</strong>. On the same date, a rate entered by your
                company is used in preference to the reference rate.</li>
              <li>Reference rates are published daily by the European Central Bank. If there is no direct rate for the pair, the inverse
                rate is used, or a cross rate via EUR.</li>
              <li>If no rate exists, the employee can enter one only if your company allows it; those expenses are flagged to approvers.
                Approvers also see a flag when the rate is more than 7 days older than the expense.</li>
              <li>The rate and the converted {base} amount are <strong>frozen when the expense is submitted</strong>, so reports never change
                when new rates arrive.</li>
            </ol>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Record a company rate</CardTitle>
          <CardDescription>
            For example the rate on your corporate card statement. Recording a rate for the same currencies and date again replaces it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canAdd ? <RateForm currencies={currencies} base={base} today={todayIn(settings.timezone)} />
            : (
              <p className="text-sm text-muted-foreground">
                {!canManage
                  ? "You can view rates. Recording company rates needs the “Manage exchange rates” permission (Finance Admins have it)."
                  : !moduleOn ? "Switch on the Multi-currency module to record company rates."
                    : "Rates cannot be recorded while your company is in read-only mode."}
              </p>
            )}
        </CardContent>
      </Card>

      <section aria-labelledby="rates-title" className="space-y-3">
        <h2 id="rates-title" className="text-lg font-semibold">Recorded rates</h2>
        <form method="get" className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3" aria-label="Filter rates">
          <div className="space-y-1.5">
            <Label htmlFor="f-scope">Show</Label>
            <NativeSelect id="f-scope" name="scope" defaultValue={scope} className="w-56">
              {Object.entries(SCOPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="f-currency">Currency</Label>
            <NativeSelect id="f-currency" name="currency" defaultValue={currency} className="w-40">
              <option value="">Any</option>
              {currencies.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
            </NativeSelect>
          </div>
          <Button type="submit" variant="outline">Apply</Button>
          {filtered && <Button asChild variant="ghost"><Link href="/settings/currency">Reset</Link></Button>}
        </form>

        {error && <Alert variant="destructive">We could not load exchange rates. Please refresh the page.</Alert>}
        {!error && rows.length === 0 ? (
          <EmptyState icon={ArrowLeftRight} title={filtered ? "No rates match these filters" : page > 1 ? "No more rates" : "No exchange rates yet"}>
            {filtered ? "Try another currency or show all rates."
              : "Reference rates appear here once they are imported each working day. You can also record your own company rates."}
          </EmptyState>
        ) : rows.length > 0 && (
          <Card>
            <Table>
              <caption className="sr-only">Exchange rates, newest first</caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Date</TableHead>
                  <TableHead scope="col">Pair</TableHead>
                  <TableHead scope="col" className="text-right">Rate</TableHead>
                  <TableHead scope="col">Source</TableHead>
                  <TableHead scope="col" className="hidden md:table-cell">Recorded</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap">{formatDate(r.rate_date)}</TableCell>
                    <TableCell className="whitespace-nowrap font-medium">1 {r.from_currency.trim()} → {r.to_currency.trim()}</TableCell>
                    <TableCell className="tabular text-right font-mono text-xs sm:text-sm">{String(r.rate)}</TableCell>
                    <TableCell>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {r.organisation_id ? <Badge variant="default">Company</Badge> : <Badge variant="secondary">Reference</Badge>}
                        <span className="text-xs text-muted-foreground">{sourceLabel(r.source)}</span>
                      </span>
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-xs text-muted-foreground md:table-cell">
                      {formatDateTime(r.created_at, settings.timezone)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}

        {(page > 1 || hasNext) && (
          <nav className="flex items-center justify-between gap-2" aria-label="Pagination">
            {page > 1 ? <Button asChild variant="outline" size="sm"><Link href={pageHref(page - 1)}>Newer</Link></Button> : <span />}
            <span className="text-sm text-muted-foreground">Page {page}</span>
            {hasNext ? <Button asChild variant="outline" size="sm"><Link href={pageHref(page + 1)}>Older</Link></Button> : <span />}
          </nav>
        )}
      </section>
    </div>
  );
}
