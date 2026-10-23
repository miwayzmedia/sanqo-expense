// Language: TypeScript (React) — platform audit log: every platform action (and organisation
// view), newest first, 100 per page. Actor emails come from platform_list_admins(); events that
// target a company are also mirrored into that company's own audit trail.
import Link from "next/link";
import { ScrollText } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { friendlyError } from "@/lib/errors";
import { formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { humanise, pageParam, type PlatformAdminRow, type PlatformAuditRow } from "../_lib/labels";

export const metadata = { title: "Platform audit" };

const PAGE_SIZE = 100;

/** Whether the details payload is worth showing (non-empty object/array or scalar). */
function hasDetails(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}

export default async function PlatformAuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdmin();
  const page = pageParam((await searchParams).page);
  const supabase = await createClient();
  const [{ data, error }, { data: adminData }] = await Promise.all([
    // Fetch one extra row to know whether a next page exists without counting.
    supabase.rpc("platform_list_audit", { p_org: null, p_limit: PAGE_SIZE + 1, p_offset: (page - 1) * PAGE_SIZE }),
    supabase.rpc("platform_list_admins"),
  ]);
  const all = (data ?? []) as PlatformAuditRow[];
  const rows = all.slice(0, PAGE_SIZE);
  const hasNext = all.length > PAGE_SIZE;
  const actors = new Map(((adminData ?? []) as PlatformAdminRow[]).map((a) => [a.user_id, a.email]));
  const href = (p: number) => (p > 1 ? `/platform/audit?page=${p}` : "/platform/audit");

  return (
    <div className="space-y-5">
      <PageHeader title="Platform audit" description="Every action taken in the platform console, with its reason. Append-only." />
      {error ? (
        <Alert variant="destructive">We could not load the audit log: {friendlyError(error)}</Alert>
      ) : rows.length === 0 ? (
        <EmptyState icon={ScrollText} title={page > 1 ? "No more entries" : "No platform activity yet"}>
          {page > 1 && <Link href={href(1)} className="text-brand underline">Back to the newest entries</Link>}
        </EmptyState>
      ) : (
        <Card>
          <Table>
            <caption className="sr-only">Platform audit, page {page}</caption>
            <TableHeader>
              <TableRow>
                <TableHead>When (UK time)</TableHead>
                <TableHead>Event</TableHead>
                <TableHead>Company / target</TableHead>
                <TableHead>By</TableHead>
                <TableHead>Reason and details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((a) => (
                <TableRow key={a.id} className="align-top">
                  <TableCell className="whitespace-nowrap align-top text-xs">{formatDateTime(a.created_at)}</TableCell>
                  <TableCell className="align-top font-medium capitalize">{humanise(a.event)}</TableCell>
                  <TableCell className="max-w-56 align-top text-xs">
                    {a.organisation_id ? (
                      <Link href={`/platform/organisations/${a.organisation_id}`} className="text-brand hover:underline">Open company</Link>
                    ) : null}
                    {a.target && a.target !== a.organisation_id && <span className="block break-all text-muted-foreground">{a.target}</span>}
                    {!a.organisation_id && !a.target && "—"}
                  </TableCell>
                  <TableCell className="align-top text-xs break-all">{a.actor_id ? actors.get(a.actor_id) ?? "Unknown administrator" : "System"}</TableCell>
                  <TableCell className="min-w-56 align-top text-sm">
                    {a.reason ? <p>{a.reason}</p> : <p className="text-muted-foreground">—</p>}
                    {hasDetails(a.details) && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs text-brand">Details</summary>
                        <pre className="mt-1 max-h-60 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(a.details, null, 2)}</pre>
                      </details>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      {(page > 1 || hasNext) && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-2 text-sm">
          <p className="text-muted-foreground">Page {page}</p>
          <div className="flex gap-2">
            {page > 1 && <Button asChild variant="outline" size="sm"><Link href={href(page - 1)} rel="prev">Newer</Link></Button>}
            {hasNext && <Button asChild variant="outline" size="sm"><Link href={href(page + 1)} rel="next">Older</Link></Button>}
          </div>
        </nav>
      )}
    </div>
  );
}
