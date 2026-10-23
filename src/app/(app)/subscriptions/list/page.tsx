// Language: TypeScript (React) — the subscription register with status, category, owner and text filters
import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadFormOptions } from "@/lib/queries/options";
import type { VendorSubscriptionRow, VendorSubscriptionStatus } from "@/lib/types";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { SubscriptionTable } from "@/components/subscriptions/subscription-table";
import { SubscriptionsShell, canManageSubscriptions } from "../shell";

export const metadata = { title: "All subscriptions" };

const STATUS: Array<{ value: string; label: string; statuses: VendorSubscriptionStatus[] }> = [
  { value: "live", label: "Live (active, trial, pending, paused)", statuses: ["active", "trial", "pending_cancellation", "paused"] },
  { value: "active", label: "Active", statuses: ["active"] },
  { value: "trial", label: "Trial", statuses: ["trial"] },
  { value: "pending_cancellation", label: "Pending cancellation", statuses: ["pending_cancellation"] },
  { value: "paused", label: "Paused", statuses: ["paused"] },
  { value: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
  { value: "expired", label: "Expired", statuses: ["expired"] },
  { value: "all", label: "All", statuses: [] },
];

export default async function SubscriptionListPage({ searchParams }: PageProps<"/subscriptions/list">) {
  const session = await requirePermission("subscriptions.view", "subscriptions.manage");
  const sp = await searchParams;
  const status = STATUS.find((x) => x.value === sp.status) ?? STATUS[0];
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100).replace(/[%,()]/g, "") : "";
  const cat = typeof sp.category === "string" && /^[0-9a-f-]{36}$/.test(sp.category) ? sp.category : "";
  const owner = typeof sp.owner === "string" && /^[0-9a-f-]{36}$/.test(sp.owner) ? sp.owner : "";
  const supabase = await createClient();
  let query = supabase.from("vendor_subscription_register").select("*").order("name").limit(500);
  if (status.statuses.length) query = query.in("status", status.statuses);
  if (q) query = query.or(`name.ilike.%${q}%,supplier_name.ilike.%${q}%,description.ilike.%${q}%`);
  if (cat) query = query.eq("category_id", cat);
  if (owner) query = query.eq("owner_user_id", owner);
  const [{ data, error }, options] = await Promise.all([query, loadFormOptions({ people: true })]);
  const rows = (data ?? []) as VendorSubscriptionRow[];
  return (
    <SubscriptionsShell session={session} title="All subscriptions" description="Every recurring cost your company tracks.">
      <form className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_200px_200px_200px_auto]" role="search">
        <div className="space-y-1"><Label htmlFor="f-q">Search</Label>
          <Input id="f-q" name="q" type="search" defaultValue={q} placeholder="Name, supplier or description" /></div>
        <div className="space-y-1"><Label htmlFor="f-status">Status</Label>
          <NativeSelect id="f-status" name="status" defaultValue={status.value}>{STATUS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</NativeSelect></div>
        <div className="space-y-1"><Label htmlFor="f-cat">Category</Label>
          <NativeSelect id="f-cat" name="category" defaultValue={cat}><option value="">Any</option>
            {options.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect></div>
        <div className="space-y-1"><Label htmlFor="f-owner">Owner</Label>
          <NativeSelect id="f-owner" name="owner" defaultValue={owner}><option value="">Anyone</option>
            {options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</NativeSelect></div>
        <div className="flex items-end"><Button type="submit" variant="outline">Filter</Button></div>
      </form>
      {error ? <Alert variant="destructive">We could not load subscriptions. Please refresh.</Alert>
        : rows.length === 0 ? (
          <EmptyState icon={CalendarClock} title={q || cat || owner || status.value !== "live" ? "No matches" : "No subscriptions yet"}
            action={canManageSubscriptions(session) && !q ? <Button asChild><Link href="/subscriptions/new">Add a subscription</Link></Button> : undefined}>
            {q || cat || owner ? "Try different filters." : "Track software, contracts, memberships and insurance renewals in one place."}
          </EmptyState>
        ) : <>
          <p className="mb-2 text-sm text-muted-foreground">{rows.length} subscription{rows.length === 1 ? "" : "s"}</p>
          <SubscriptionTable rows={rows} />
        </>}
    </SubscriptionsShell>
  );
}
