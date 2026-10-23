// Language: TypeScript (React) — spending requests: the employee's own requests, and for Finance
// (spend_requests.view_all) a company-wide overview of requests and budget commitments.
import Link from "next/link";
import { HandCoins, PlusCircle } from "lucide-react";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import type { SpendRequestRow, SpendRequestStatus } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, SectionTitle, Stat } from "@/components/ui/misc";
import { BarList } from "@/components/charts";
import { RequestList } from "@/components/spend-requests/request-list";
import { cn } from "@/lib/utils";

export const metadata = { title: "Spending requests" };

const TABS: Array<{ key: string; label: string; statuses?: SpendRequestStatus[] }> = [
  { key: "all", label: "All" },
  { key: "drafts", label: "Drafts", statuses: ["draft"] },
  { key: "action", label: "Needs changes", statuses: ["changes_requested"] },
  { key: "pending", label: "Awaiting approval", statuses: ["submitted", "pending_approval"] },
  { key: "open", label: "Approved to spend", statuses: ["approved", "partially_used"] },
  { key: "closed", label: "Closed", statuses: ["fully_used", "rejected", "withdrawn", "expired"] },
];

interface Overview {
  currency: string; awaiting_count: number; awaiting_base_minor: number; open_count: number; outstanding_base_minor: number;
  approved_fy_base_minor: number; expiring_14_count: number; by_category: Array<{ label: string; outstanding_minor: number }>;
}

export default async function SpendingRequestsPage({ searchParams }: PageProps<"/spending-requests">) {
  const session = await requirePermission("spend_requests.create_own", "spend_requests.view_all");
  const sp = await searchParams;
  const canAll = has(session, "spend_requests.view_all");
  const canOwn = has(session, "spend_requests.create_own");
  const view = canAll && (sp.view === "all" || !canOwn) ? "all" : "mine";
  const tab = TABS.find((t) => t.key === sp.tab) ?? TABS[0];
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100).replace(/[%,()]/g, "") : "";
  const moduleOn = featureOn(session, "spend_requests");
  const writable = session.org.access_state === "full";

  const supabase = await createClient();
  let query = supabase.from("spend_request_register").select("*").order("created_at", { ascending: false }).limit(300);
  if (view === "mine") query = query.eq("requester_id", session.userId);
  if (view === "mine" && tab.key === "all") query = query.neq("status", "withdrawn");
  if (view === "all") query = query.neq("status", "draft");
  if (tab.statuses) query = query.in("status", tab.statuses);
  if (q) query = query.or(`title.ilike.%${q}%,reference.ilike.%${q}%,merchant_name.ilike.%${q}%,requester_name.ilike.%${q}%`);
  const [{ data, error }, overviewRes] = await Promise.all([
    query,
    view === "all" ? supabase.rpc("spend_request_overview") : Promise.resolve({ data: null }),
  ]);
  const rows = (data ?? []) as SpendRequestRow[];
  const o = overviewRes.data as Overview | null;
  const href = (v: string, t?: string) => `/spending-requests?${new URLSearchParams({ ...(v === "all" ? { view: "all" } : {}), ...(t && t !== "all" ? { tab: t } : {}) })}`;

  return (
    <>
      <PageHeader title="Spending requests"
        description={view === "all" ? "Every request in the company and the money reserved against budgets." : "Ask before you spend. Approved amounts are reserved for you and claimed with a normal expense."}
        actions={canOwn && moduleOn && writable ? <Button asChild><Link href="/spending-requests/new"><PlusCircle /> New request</Link></Button> : undefined} />

      {!moduleOn && <Alert variant="info" className="mb-4">Pre-spend requests are switched off for your company. Existing requests are shown read-only.</Alert>}
      {sp.withdrawn === "1" && <Alert variant="success" className="mb-4">Request withdrawn.</Alert>}

      {canAll && canOwn && (
        <nav aria-label="Whose requests" className="mb-4 inline-flex rounded-lg border bg-card p-1 text-sm">
          {(["mine", "all"] as const).map((v) => (
            <Link key={v} href={href(v)} aria-current={view === v ? "page" : undefined}
              className={cn("rounded-md px-3 py-1.5 font-medium", view === v ? "bg-brand text-white" : "text-muted-foreground hover:text-foreground")}>
              {v === "mine" ? "My requests" : "All requests (Finance)"}
            </Link>
          ))}
        </nav>
      )}

      {view === "all" && o && (
        <section aria-labelledby="ov-h" className="mb-6 space-y-4">
          <h2 id="ov-h" className="sr-only">Overview</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Awaiting approval" value={o.awaiting_count} hint={formatMoney(o.awaiting_base_minor, o.currency)} href={href("all", "pending")} />
            <Stat label="Reserved in budgets" value={formatMoney(o.outstanding_base_minor, o.currency)} hint={`${o.open_count} open approvals`} tone="mint" />
            <Stat label="Approved this financial year" value={formatMoney(o.approved_fy_base_minor, o.currency)} />
            <Stat label="Ending within 14 days" value={o.expiring_14_count} hint="Unclaimed money is released at the end" tone={o.expiring_14_count ? "warn" : "default"} />
          </div>
          {o.by_category.length > 0 && (
            <div className="rounded-xl border bg-card p-4">
              <SectionTitle>Reserved by category</SectionTitle>
              <BarList currency={o.currency} items={o.by_category.map((c) => ({ label: c.label, value: Number(c.outstanding_minor) }))} />
            </div>
          )}
        </section>
      )}

      <nav aria-label="Filter" className="-mx-1 mb-4 flex gap-1 overflow-x-auto px-1 pb-1">
        {TABS.filter((t) => view === "mine" || t.key !== "drafts").map((t) => (
          <Link key={t.key} href={href(view, t.key)} aria-current={tab.key === t.key ? "page" : undefined}
            className={tab.key === t.key ? "whitespace-nowrap rounded-full bg-brand px-3 py-1.5 text-sm font-medium text-white"
              : "whitespace-nowrap rounded-full border bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"}>{t.label}</Link>
        ))}
      </nav>
      <form className="mb-4 max-w-sm" role="search">
        {view === "all" && <input type="hidden" name="view" value="all" />}
        {tab.key !== "all" && <input type="hidden" name="tab" value={tab.key} />}
        <Input name="q" type="search" defaultValue={q} placeholder={view === "all" ? "Search title, reference, supplier or person" : "Search title, reference or supplier"} aria-label="Search spending requests" />
      </form>

      {error ? <Alert variant="destructive">We could not load spending requests. Please refresh.</Alert>
        : rows.length === 0 ? (
          <EmptyState icon={HandCoins} title={q ? "No matches" : view === "all" ? "No requests yet" : "No spending requests yet"}
            action={!q && view === "mine" && canOwn && moduleOn && writable ? <Button asChild><Link href="/spending-requests/new">Ask to spend</Link></Button> : undefined}>
            {q ? "Try a different search." : view === "all" ? "Submitted requests from across the company appear here."
              : "Planning a purchase? Ask first: once approved, the money is reserved and you claim it with a normal expense."}
          </EmptyState>
        ) : <RequestList rows={rows} showRequester={view === "all"} />}
    </>
  );
}
