// Language: TypeScript (React) — searchable, paginated list of every company (tenant metadata
// only: plan, subscription status, access state, member and expense COUNTS, created date).
import Link from "next/link";
import { Building2, Search } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { friendlyError } from "@/lib/errors";
import { formatDate } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { accessState, count, escapeLike, orgStatus, pageParam, subStatus, type OrgListRow } from "../_lib/labels";

export const metadata = { title: "Organisations" };

const PAGE_SIZE = 25;

export default async function OrganisationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const page = pageParam(sp.page);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_list_organisations", {
    p_search: q ? escapeLike(q) : null, p_limit: PAGE_SIZE, p_offset: (page - 1) * PAGE_SIZE,
  });
  const rows = (data ?? []) as OrgListRow[];
  const total = rows[0]?.total_count ?? 0;
  const pages = Math.max(1, Math.ceil(Number(total) / PAGE_SIZE));

  // Build a link to another page while keeping the search term.
  const href = (p: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (p > 1) params.set("page", String(p));
    const s = params.toString();
    return `/platform/organisations${s ? `?${s}` : ""}`;
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Organisations" description="Every company on Sanqo Expense. Open one to support it, change its plan or adjust features." />

      <form role="search" method="get" className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-1.5">
          <Label htmlFor="q">Search by company name or slug</Label>
          <Input id="q" name="q" type="search" defaultValue={q} maxLength={100} placeholder="e.g. Acme" />
        </div>
        <div className="flex gap-2">
          <Button type="submit"><Search /> Search</Button>
          {q && <Button asChild variant="ghost"><Link href="/platform/organisations">Clear</Link></Button>}
        </div>
      </form>

      {error ? (
        <Alert variant="destructive">We could not load organisations: {friendlyError(error)}</Alert>
      ) : rows.length === 0 ? (
        <EmptyState icon={Building2} title={q ? "No companies match your search" : page > 1 ? "No more companies" : "No companies yet"}>
          {q ? "Try part of the name or the slug." : page > 1 ? <Link href={href(1)} className="text-brand underline">Back to the first page</Link> : "Companies appear here as soon as they sign up."}
        </EmptyState>
      ) : (
        <Card>
          <Table>
            <caption className="sr-only">Organisations, page {page} of {pages}</caption>
            <TableHeader>
              <TableRow>
                <TableHead>Company</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Subscription</TableHead>
                <TableHead>Access</TableHead>
                <TableHead className="text-right">Members</TableHead>
                <TableHead className="text-right">Expenses</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((o) => {
                const st = orgStatus(o.status);
                const sub = subStatus(o.subscription_status);
                const acc = accessState(o.access_state);
                return (
                  <TableRow key={o.id}>
                    <TableCell className="min-w-48">
                      <Link href={`/platform/organisations/${o.id}`} className="font-medium text-brand hover:underline">{o.name}</Link>
                      <span className="block text-xs text-muted-foreground">{o.slug}{o.country_code ? ` · ${o.country_code}` : ""}</span>
                      {o.status !== "active" && <Badge variant={st.tone} className="mt-1">{st.label}</Badge>}
                    </TableCell>
                    <TableCell>{o.plan_code ?? "—"}</TableCell>
                    <TableCell>
                      <Badge variant={sub.tone}>{sub.label}</Badge>
                      {o.subscription_status === "trialing" && o.trial_ends_at && (
                        <span className="block text-xs text-muted-foreground">Ends {formatDate(o.trial_ends_at.slice(0, 10))}</span>
                      )}
                    </TableCell>
                    <TableCell><Badge variant={acc.tone}>{acc.label}</Badge></TableCell>
                    <TableCell className="tabular text-right">{count(o.member_count)}</TableCell>
                    <TableCell className="tabular text-right">{count(o.expense_count)}</TableCell>
                    <TableCell className="whitespace-nowrap">{formatDate(o.created_at.slice(0, 10))}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      {rows.length > 0 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-2 text-sm">
          <p className="text-muted-foreground">{count(total)} compan{Number(total) === 1 ? "y" : "ies"} · page {page} of {pages}</p>
          <div className="flex gap-2">
            {page > 1 && <Button asChild variant="outline" size="sm"><Link href={href(page - 1)} rel="prev">Previous</Link></Button>}
            {page < pages && <Button asChild variant="outline" size="sm"><Link href={href(page + 1)} rel="next">Next</Link></Button>}
          </div>
        </nav>
      )}
    </div>
  );
}
