// Language: TypeScript (React) — Audit trail: newest-first, 50 per page, filterable by event,
// entity type, actor and date range (in the company's time zone). Each entry expands to show
// the changed fields. "Verify integrity" re-checks the tamper-evident hash chain in PostgreSQL.
import Link from "next/link";
import { ScrollText } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { addDays, formatDateTime } from "@/lib/dates";
import { UUID_RE } from "@/lib/actions";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { changedKeys, zonedStartOfDay } from "./helpers";
import { VerifyIntegrityButton } from "./verify-button";

export const metadata = { title: "Audit trail" };

const PAGE_SIZE = 50;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Entity types written by the audit triggers (table names) and by explicit audit calls.
const ENTITY_TYPES = ["organisations", "organisation_settings", "memberships", "member_roles", "roles", "invitations",
  "departments", "cost_centres", "projects", "organisation_entitlements", "organisation_feature_settings", "subscriptions",
  "expense_categories", "exchange_rates", "mileage_rates", "expense_policies", "approval_workflows", "approval_workflow_steps",
  "approval_delegations", "expenses", "mileage_details", "documents", "document_extractions", "duplicate_flags",
  "expense_comments", "approval_steps", "approval_decisions", "budgets", "reimbursement_batches", "reimbursement_items",
  "retention_policies", "spend_requests", "spend_request_steps", "spend_request_decisions", "spend_request_comments",
  "spend_commitments", "vendor_subscriptions", "vendor_subscription_price_changes", "vendor_subscription_duplicate_reviews",
  "record_attachments", "export", "platform"];

interface AuditRow {
  id: number; actor_id: string | null; actor_is_platform: boolean; event: string; entity_type: string; entity_id: string | null;
  reason: string | null; before_data: unknown; after_data: unknown; created_at: string;
}

const humanise = (s: string) => s.replace(/[._]/g, " ");

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("org.view_audit");
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const tz = session.org.settings.timezone;

  // Validate every filter; anything unexpected is ignored rather than passed to the query.
  const event = /^[\w.\- ]{1,80}$/.test(one("event")) ? one("event") : "";
  const entity = ENTITY_TYPES.includes(one("entity")) ? one("entity") : "";
  const actor = one("actor") === "system" || UUID_RE.test(one("actor")) ? one("actor") : "";
  const from = DATE_RE.test(one("from")) ? one("from") : "";
  const to = DATE_RE.test(one("to")) ? one("to") : "";
  const page = Math.min(Math.max(1, Number.parseInt(one("page"), 10) || 1), 10_000);

  const supabase = await createClient();
  let query = supabase.from("audit_logs")
    .select("id, actor_id, actor_is_platform, event, entity_type, entity_id, reason, before_data, after_data, created_at")
    .order("created_at", { ascending: false }).order("id", { ascending: false })
    // One extra row tells us whether there is a next page without an expensive count.
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  // Escape LIKE wildcards so the search is literal.
  if (event) query = query.ilike("event", `%${event.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  if (entity) query = query.eq("entity_type", entity);
  if (actor === "system") query = query.is("actor_id", null);
  else if (actor) query = query.eq("actor_id", actor);
  if (from) query = query.gte("created_at", zonedStartOfDay(from, tz));
  if (to) query = query.lt("created_at", zonedStartOfDay(addDays(to, 1), tz));

  const [{ data, error }, { data: people }] = await Promise.all([
    query,
    // Everyone who has ever been a member (any status), so former colleagues still have names.
    supabase.from("memberships").select("user_id, profiles!memberships_user_id_fkey(full_name, email)")
      .eq("organisation_id", session.org.organisation.id),
  ]);
  type P = { user_id: string; profiles: { full_name: string; email: string } | Array<{ full_name: string; email: string }> | null };
  const names = new Map(((people ?? []) as unknown as P[]).map((m) => {
    const p = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles;
    return [m.user_id, p?.full_name || p?.email || "Former member"] as const;
  }));
  const peopleOptions = [...names.entries()].sort((a, b) => a[1].localeCompare(b[1]));

  const all = (data ?? []) as AuditRow[];
  const rows = all.slice(0, PAGE_SIZE);
  const hasNext = all.length > PAGE_SIZE;
  const filtered = Boolean(event || entity || actor || from || to);

  const actorName = (r: AuditRow) => {
    if (r.actor_is_platform) return "Sanqo support/platform";
    if (!r.actor_id) return "System";
    return names.get(r.actor_id) ?? "Unknown user";
  };
  const pageHref = (p: number) => {
    const q = new URLSearchParams();
    if (event) q.set("event", event);
    if (entity) q.set("entity", entity);
    if (actor) q.set("actor", actor);
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    if (p > 1) q.set("page", String(p));
    const s = q.toString();
    return s ? `/settings/audit?${s}` : "/settings/audit";
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Audit trail" description="A tamper-evident record of every change in your company. Entries cannot be edited or deleted." />

      <Card>
        <CardHeader>
          <CardTitle>Integrity</CardTitle>
          <CardDescription>Each entry includes a hash of the one before it. Verifying recalculates the whole chain to prove nothing was altered.</CardDescription>
        </CardHeader>
        <CardContent><VerifyIntegrityButton /></CardContent>
      </Card>

      <form role="search" aria-label="Filter the audit trail" className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="space-y-1">
          <Label htmlFor="f-event" className="text-xs">Event contains</Label>
          <Input id="f-event" name="event" defaultValue={event} placeholder="e.g. member.roles" className="h-9" maxLength={80} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-entity" className="text-xs">Record type</Label>
          <NativeSelect id="f-entity" name="entity" defaultValue={entity} className="h-9">
            <option value="">All</option>
            {ENTITY_TYPES.map((t) => <option key={t} value={t}>{humanise(t)}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-actor" className="text-xs">Changed by</Label>
          <NativeSelect id="f-actor" name="actor" defaultValue={actor} className="h-9">
            <option value="">Anyone</option>
            <option value="system">System (automatic)</option>
            {peopleOptions.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-from" className="text-xs">From</Label>
          <Input id="f-from" name="from" type="date" defaultValue={from} className="h-9" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-to" className="text-xs">To (inclusive)</Label>
          <Input id="f-to" name="to" type="date" defaultValue={to} className="h-9" />
        </div>
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-5">
          <Button type="submit" size="sm">Apply filters</Button>
          <Button asChild size="sm" variant="ghost"><Link href="/settings/audit">Reset</Link></Button>
          <span className="ml-auto text-xs text-muted-foreground">Times shown in {tz.replace(/_/g, " ")}</span>
        </div>
      </form>

      {error && <Alert variant="destructive">We could not load the audit trail. Please refresh the page or adjust the filters.</Alert>}
      {!error && rows.length === 0 && (
        <EmptyState icon={ScrollText} title={filtered ? "No entries match these filters" : page > 1 ? "No more entries" : "No audit entries yet"}>
          {filtered ? "Try widening the date range or clearing a filter." : "Changes made in your company will appear here."}
        </EmptyState>
      )}

      {rows.length > 0 && (
        <ol className="space-y-2" aria-label="Audit entries, newest first">
          {rows.map((r) => {
            const diff = changedKeys(r.before_data, r.after_data);
            return (
              <li key={r.id} className="rounded-xl border bg-card text-sm shadow-sm">
                <details className="group">
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 p-3 sm:p-4 [&::-webkit-details-marker]:hidden">
                    <span className="font-medium text-brand-dark">{humanise(r.event)}</span>
                    <Badge variant="secondary">{humanise(r.entity_type)}</Badge>
                    <span className="text-muted-foreground">by <span className={r.actor_is_platform ? "font-medium text-orange-800" : "text-foreground"}>{actorName(r)}</span></span>
                    <time dateTime={r.created_at} className="ml-auto whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(r.created_at, tz)}</time>
                    {r.reason && <span className="w-full text-xs text-muted-foreground">Reason: <span className="text-foreground">{r.reason}</span></span>}
                    <span className="w-full text-xs font-medium text-brand group-open:hidden">Show {diff.length} changed {diff.length === 1 ? "field" : "fields"}</span>
                    <span className="hidden w-full text-xs font-medium text-brand group-open:inline">Hide details</span>
                  </summary>
                  <div className="space-y-2 border-t p-3 sm:p-4">
                    <p className="text-xs text-muted-foreground">Entry #{r.id}{r.entity_id ? ` · record ${r.entity_id}` : ""}</p>
                    {diff.length === 0 ? <p className="text-xs text-muted-foreground">No field changes recorded.</p> : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <caption className="sr-only">Changed fields</caption>
                          <thead>
                            <tr className="text-left text-muted-foreground">
                              <th scope="col" className="py-1 pr-3 font-semibold">Field</th>
                              <th scope="col" className="py-1 pr-3 font-semibold">Before</th>
                              <th scope="col" className="py-1 font-semibold">After</th>
                            </tr>
                          </thead>
                          <tbody>
                            {diff.map((d) => (
                              <tr key={d.key} className="border-t align-top">
                                <th scope="row" className="py-1 pr-3 font-mono font-normal">{d.key}</th>
                                <td className="max-w-[18rem] break-all py-1 pr-3 font-mono text-red-900">{d.before || <span className="text-muted-foreground">—</span>}</td>
                                <td className="max-w-[18rem] break-all py-1 font-mono text-green-900">{d.after || <span className="text-muted-foreground">—</span>}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ol>
      )}

      {(page > 1 || hasNext) && (
        <nav aria-label="Audit pages" className="flex items-center justify-between gap-2">
          {page > 1 ? <Button asChild variant="outline" size="sm"><Link href={pageHref(page - 1)}>Newer entries</Link></Button> : <span />}
          <span className="text-xs text-muted-foreground">Page {page}</span>
          {hasNext ? <Button asChild variant="outline" size="sm"><Link href={pageHref(page + 1)}>Older entries</Link></Button> : <span />}
        </nav>
      )}
    </div>
  );
}
