// Language: TypeScript (React) — platform overview: tenant counts, subscriptions by status and
// plan, trials ending soon and operational health (failed Stripe webhooks, dead emails).
// Counts only — no tenant expenses, receipts or amounts are ever loaded here.
import Link from "next/link";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { friendlyError } from "@/lib/errors";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Stat } from "@/components/ui/misc";
import { count, subStatus, type PlatformOverview } from "./_lib/labels";

export const metadata = { title: "Overview" };

/** Sorted [key, value] pairs, largest first, for small breakdown lists. */
function breakdown(obj: Record<string, number> | undefined) {
  return Object.entries(obj ?? {}).sort((a, b) => b[1] - a[1]);
}

export default async function PlatformOverviewPage() {
  await requirePlatformAdmin();
  const supabase = await createClient();
  const [{ data, error }, { data: plans }] = await Promise.all([
    supabase.rpc("platform_overview"),
    supabase.from("plans").select("code, name"),
  ]);
  const o = data as PlatformOverview | null;
  const planNames = new Map(((plans ?? []) as Array<{ code: string; name: string }>).map((p) => [p.code, p.name]));

  return (
    <div className="space-y-6">
      <PageHeader title="Platform overview" description="Health of Sanqo Expense across every company." />
      {(error || !o) ? (
        <Alert variant="destructive">We could not load the overview: {error ? friendlyError(error) : "no data returned"}. Please refresh the page.</Alert>
      ) : (
        <>
          <section aria-labelledby="orgs-h" className="space-y-3">
            <h2 id="orgs-h" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Companies</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
              <Stat label="Organisations" value={count(o.organisations)} href="/platform/organisations" />
              <Stat label="Active" value={count(o.active_organisations)} tone="mint" />
              <Stat label="Suspended or closed" value={count(o.suspended_organisations)} tone={o.suspended_organisations ? "warn" : "default"} />
              <Stat label="Sign-ups (30 days)" value={count(o.signups_30d)} />
              <Stat label="Active members" value={count(o.members)} hint="Across all companies" />
            </div>
          </section>

          <section aria-labelledby="ops-h" className="space-y-3">
            <h2 id="ops-h" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Needs attention</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Stat label="Trials ending in 7 days" value={count(o.trials_ending_7d)} tone={o.trials_ending_7d ? "warn" : "default"}
                hint="Companies that have not chosen a plan yet" />
              <Stat label="Failed Stripe webhooks" value={count(o.failed_webhooks)} tone={o.failed_webhooks ? "warn" : "default"}
                hint={o.failed_webhooks ? "Check the webhook logs and replay from Stripe" : "All processed"} />
              <Stat label="Undeliverable emails" value={count(o.dead_deliveries)} tone={o.dead_deliveries ? "warn" : "default"}
                hint={o.dead_deliveries ? "Gave up after the maximum retries" : "None"} />
            </div>
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Subscriptions by status</CardTitle>
                <CardDescription>Stripe is the source of truth for paid status.</CardDescription>
              </CardHeader>
              <CardContent>
                {breakdown(o.by_subscription_status).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No subscriptions yet.</p>
                ) : (
                  <ul className="divide-y text-sm">
                    {breakdown(o.by_subscription_status).map(([status, n]) => {
                      const s = subStatus(status);
                      return (
                        <li key={status} className="flex items-center justify-between py-2">
                          <Badge variant={s.tone}>{s.label}</Badge>
                          <span className="tabular font-semibold">{count(n)}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Subscriptions by plan</CardTitle>
                <CardDescription><Link href="/platform/plans" className="text-brand underline-offset-4 hover:underline">Manage plans</Link></CardDescription>
              </CardHeader>
              <CardContent>
                {breakdown(o.by_plan).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No subscriptions yet.</p>
                ) : (
                  <ul className="divide-y text-sm">
                    {breakdown(o.by_plan).map(([code, n]) => (
                      <li key={code} className="flex items-center justify-between py-2">
                        <span>{planNames.get(code) ?? code} <span className="text-xs text-muted-foreground">({code})</span></span>
                        <span className="tabular font-semibold">{count(n)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
