// Language: TypeScript (React) — global feature availability (platform kill-switch). Pausing a
// module affects EVERY company at once, whatever their plan or overrides; core features are locked.
import { Lock } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionDialog } from "../_components/action-dialog";
import { setFeatureAvailability } from "../actions";

export const metadata = { title: "Features" };

interface FeatureRow {
  code: string; name: string; description: string; is_core: boolean; platform_enabled: boolean; updated_at: string;
}

export default async function PlatformFeaturesPage() {
  await requirePlatformAdmin();
  const supabase = await createClient();
  const { data, error } = await supabase.from("features")
    .select("code, name, description, is_core, platform_enabled, updated_at").order("sort_order");
  const features = (data ?? []) as FeatureRow[];
  const optional = features.filter((f) => !f.is_core);
  const core = features.filter((f) => f.is_core);

  return (
    <div className="space-y-6">
      <PageHeader title="Features" description="Global availability of optional modules." />
      <Alert variant="warning">
        <strong>This is a kill-switch affecting every company.</strong> Pausing a module stops it for all companies immediately,
        regardless of their plan, overrides or own settings. Historical records stay visible (read-only) and nothing is deleted.
        Use it for incidents (for example an AI provider outage); use per-company overrides on an organisation page for anything else.
      </Alert>
      {error && <Alert variant="destructive">We could not load the feature list. Please refresh the page.</Alert>}

      <Card>
        <CardHeader><CardTitle>Optional modules</CardTitle></CardHeader>
        <CardContent className="p-0 sm:p-0">
          {optional.length === 0 ? <p className="p-5 text-sm text-muted-foreground">No optional modules.</p> : (
            <ul className="divide-y">
              {optional.map((f) => (
                <li key={f.code} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:p-5">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      {f.name}
                      {f.platform_enabled ? <Badge variant="success">Available</Badge> : <Badge variant="warning">Paused for everyone</Badge>}
                    </p>
                    <p className="text-sm text-muted-foreground">{f.description}</p>
                    <p className="text-xs text-muted-foreground">{f.code} · last changed {formatDateTime(f.updated_at)}</p>
                  </div>
                  {f.platform_enabled ? (
                    <ActionDialog action={setFeatureAvailability} hidden={{ feature: f.code, enabled: "false" }}
                      title={`Pause ${f.name} for every company?`} triggerLabel="Pause" submitLabel="Pause for everyone"
                      triggerVariant="destructive" destructive triggerAriaLabel={`Pause ${f.name} for every company`}
                      description={<p>All companies lose new actions in this module straight away. Existing records stay visible. Companies see it as “temporarily unavailable”.</p>} />
                  ) : (
                    <ActionDialog action={setFeatureAvailability} hidden={{ feature: f.code, enabled: "true" }}
                      title={`Make ${f.name} available again?`} triggerLabel="Resume" submitLabel="Make available"
                      triggerVariant="default" triggerAriaLabel={`Resume ${f.name}`}
                      description={<p>Companies whose plan (or override) includes this module and who have it switched on get it back immediately.</p>} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Core features</CardTitle>
          <CardDescription>Part of every plan. They cannot be paused.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-3 sm:grid-cols-2">
            {core.map((f) => (
              <li key={f.code} className="flex gap-3 rounded-lg border bg-cream p-3 text-sm">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                <span><span className="font-medium">{f.name}</span> <Badge variant="success" className="ml-1">Always on</Badge>
                  <span className="block text-xs text-muted-foreground">{f.description}</span></span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
