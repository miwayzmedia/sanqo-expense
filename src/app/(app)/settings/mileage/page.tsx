// Language: TypeScript (React) — Mileage rates (optional module mileage): rate per mile/km per
// vehicle type, with an optional lower rate after a yearly distance threshold and validity dates.
// Reads under RLS; saving goes through public.upsert_mileage_rate via a Server Action.
import Link from "next/link";
import { Car } from "lucide-react";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDate, todayIn } from "@/lib/dates";
import type { MileageRate } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { MileageRateDialog, type EditableRate } from "./rate-editor";
import { VEHICLE_LABELS, type VehicleType } from "./labels";
import { minorRateToMajor } from "./rate-math";

export const metadata = { title: "Mileage rates" };

const UNIT = { mile: "mile", km: "km" } as const;

export default async function MileageRatesPage() {
  const session = await requirePermission("mileage.manage_rates");
  const supabase = await createClient();
  const settings = session.org.settings;
  const today = todayIn(settings.timezone);

  const [{ data, error }, { data: curs }] = await Promise.all([
    supabase.from("mileage_rates").select("*")
      .order("is_active", { ascending: false }).order("vehicle_type").order("valid_from", { ascending: false }),
    supabase.from("currencies").select("code, name").eq("is_active", true).order("code"),
  ]);
  const rates = (data ?? []) as MileageRate[];

  const moduleOn = featureOn(session, "mileage");
  const readOnly = session.org.access_state !== "full";
  const canEdit = moduleOn && !readOnly;
  // Without multi-currency, expenses must be in the base currency, so only offer that.
  const currencies = featureOn(session, "multi_currency")
    ? ((curs ?? []) as Array<{ code: string; name: string }>).map((c) => c.code)
    : [settings.base_currency];
  const hasHmrcDefaults = rates.some((r) => r.notes?.startsWith("HMRC AMAP default"));

  const toEditable = (r: MileageRate): EditableRate => ({
    id: r.id, name: r.name, vehicle_type: r.vehicle_type as VehicleType, unit: r.unit, currency: r.currency.trim(),
    rate: minorRateToMajor(r.rate_minor, r.currency.trim()), threshold_units: r.threshold_units === null ? "" : String(r.threshold_units),
    rate_after: minorRateToMajor(r.rate_after_threshold_minor, r.currency.trim()),
    valid_from: r.valid_from, valid_to: r.valid_to ?? "", is_active: r.is_active, notes: r.notes ?? "",
  });
  const showRate = (minor: string | number | null, currency: string) => `${minorRateToMajor(minor, currency)} ${currency}`;

  return (
    <div className="space-y-6">
      <PageHeader title="Mileage rates" description="What people are paid per mile or kilometre, by vehicle type."
        actions={canEdit ? (
          <MileageRateDialog rate={null} currencies={currencies} defaults={{ unit: settings.mileage_unit, currency: settings.base_currency, valid_from: today }} />
        ) : undefined} />

      {readOnly && (
        <Alert variant="warning">
          Your company is in read-only mode because the subscription is not active, so mileage rates cannot be changed.
          Renew under Plan &amp; billing to make changes again.
        </Alert>
      )}
      {!moduleOn && (
        <Alert variant="info">
          The Mileage claims module is switched off or not included in your plan. New mileage claims are refused and rates cannot be
          changed; existing claims keep their rates and continue through approval and reimbursement.
          {has(session, "org.manage_features")
            ? <> Switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>
            : <> A Company Admin can switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>}
        </Alert>
      )}
      {error && <Alert variant="destructive">We could not load your mileage rates. Please refresh the page.</Alert>}

      {settings.base_currency === "GBP" && hasHmrcDefaults && (
        <Alert variant="warning">
          <strong>Please verify the pre-filled rates.</strong> When your company was created we added the UK HMRC approved mileage
          allowance payment (AMAP) rates as a starting point: cars and vans 45p per mile for the first 10,000 business miles and 25p
          after, motorcycles 24p and bicycles 20p. Check them against current HMRC guidance before relying on them.
        </Alert>
      )}

      <Card>
        <CardHeader><CardTitle>How rates work</CardTitle></CardHeader>
        <CardContent>
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>A claim uses the rate the employee picks, which must be active and valid on the journey date.</li>
            <li>With a threshold, the first rate applies until the person&rsquo;s claimed distance for that vehicle type reaches the threshold in
              your company&rsquo;s <strong>financial year</strong> (set under Company settings), then the second rate applies. To follow the UK tax
              year, start your financial year on 6 April.</li>
            <li>Once a rate has been used on a submitted claim its price, unit, currency, vehicle and start date are fixed so past claims
              stay correct — you can still change its end date, status and notes. <strong>For a price change, end the old rate and add a new
              one</strong> starting the next day.</li>
          </ul>
        </CardContent>
      </Card>

      {rates.length === 0 ? (
        <EmptyState icon={Car} title="No mileage rates yet">
          {canEdit ? "Add a rate so people can claim mileage." : "No mileage rates have been set up."}
        </EmptyState>
      ) : (
        <Card>
          <ul className="divide-y" aria-label="Mileage rates">
            {rates.map((r) => {
              const cur = r.currency.trim();
              const current = r.is_active && r.valid_from <= today && (!r.valid_to || r.valid_to >= today);
              return (
                <li key={r.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-start">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {r.name}
                      <Badge variant="outline">{VEHICLE_LABELS[r.vehicle_type as VehicleType] ?? r.vehicle_type}</Badge>
                      {!r.is_active ? <Badge variant="secondary">Inactive</Badge>
                        : current ? <Badge variant="success">In use</Badge>
                          : r.valid_from > today ? <Badge variant="warning">Starts {formatDate(r.valid_from)}</Badge>
                            : <Badge variant="secondary">Expired</Badge>}
                    </p>
                    <p className="text-sm">
                      <span className="tabular font-semibold">{showRate(r.rate_minor, cur)}</span> per {UNIT[r.unit]}
                      {r.threshold_units !== null && r.rate_after_threshold_minor !== null && (
                        <> for the first {String(r.threshold_units)} {r.unit === "mile" ? "miles" : "km"} a year, then{" "}
                          <span className="tabular font-semibold">{showRate(r.rate_after_threshold_minor, cur)}</span> per {UNIT[r.unit]}</>
                      )}
                      <span className="ml-1 text-xs text-muted-foreground">({String(r.rate_minor)} minor units)</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Valid from {formatDate(r.valid_from)}{r.valid_to ? ` to ${formatDate(r.valid_to)}` : " with no end date"}
                    </p>
                    {r.notes && <p className="text-xs text-muted-foreground">Notes: {r.notes}</p>}
                  </div>
                  {canEdit && <MileageRateDialog rate={toEditable(r)} currencies={currencies.includes(cur) ? currencies : [cur, ...currencies]}
                    defaults={{ unit: settings.mileage_unit, currency: settings.base_currency, valid_from: today }} />}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
