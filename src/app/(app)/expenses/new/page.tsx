// Language: TypeScript (React) — choose what to claim
import Link from "next/link";
import { Car, HandCoins, Receipt } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import type { SpendRequestRow } from "@/lib/types";
import { requirePermission, featureOn } from "@/lib/auth/session";
import { createDraft } from "../actions";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/card";

export const metadata = { title: "New expense" };

export default async function NewExpensePage({ searchParams }: PageProps<"/expenses/new">) {
  const session = await requirePermission("expenses.create_own");
  const sp = await searchParams;
  const readOnly = session.org.access_state !== "full";
  const mileage = featureOn(session, "mileage");
  // Approved spending requests with money left: claiming one pre-fills the expense.
  let openRequests: SpendRequestRow[] = [];
  if (featureOn(session, "spend_requests")) {
    const supabase = await createClient();
    const { data } = await supabase.from("spend_request_register").select("*").eq("requester_id", session.userId)
      .in("status", ["approved", "partially_used"]).order("valid_until").limit(10);
    openRequests = (data ?? []) as SpendRequestRow[];
  }
  const tile = "flex w-full items-start gap-4 rounded-2xl border bg-card p-5 text-left shadow-sm transition hover:border-brand hover:shadow-md disabled:opacity-50";
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="New expense" description="What would you like to claim?" />
      {typeof sp.error === "string" && <Alert variant="destructive" className="mb-4">{sp.error}</Alert>}
      {readOnly && <Alert variant="warning" className="mb-4">This workspace is read-only, so new expenses are paused.</Alert>}
      <form action={createDraft} className="grid gap-4">
        <button type="submit" name="type" value="standard" className={tile} disabled={readOnly}>
          <span className="rounded-xl bg-mint-soft p-3 text-brand"><Receipt className="h-6 w-6" aria-hidden /></span>
          <span><span className="block text-lg font-semibold text-brand-dark">Receipt or invoice</span>
            <span className="text-sm text-muted-foreground">Snap or upload a receipt. Sanqo reads it for you and you check the details.</span></span>
        </button>
        {mileage && (
          <button type="submit" name="type" value="mileage" className={tile} disabled={readOnly}>
            <span className="rounded-xl bg-mint-soft p-3 text-brand"><Car className="h-6 w-6" aria-hidden /></span>
            <span><span className="block text-lg font-semibold text-brand-dark">Mileage</span>
              <span className="text-sm text-muted-foreground">Business journeys in your own vehicle, at your company&apos;s approved rates.</span></span>
          </button>
        )}
      </form>
      {openRequests.length > 0 && (
        <section aria-labelledby="claim-h" className="mt-8">
          <h2 id="claim-h" className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            <HandCoins className="h-4 w-4" aria-hidden /> Claim an approved spending request</h2>
          <ul className="space-y-2">
            {openRequests.map((r) => (
              <li key={r.id}>
                <Link href={`/spending-requests/${r.id}`} className="flex items-center justify-between gap-3 rounded-xl border bg-card p-4 text-sm shadow-sm hover:border-brand">
                  <span className="min-w-0"><span className="block truncate font-medium">{r.title}</span>
                    <span className="text-xs text-muted-foreground">{r.reference} · approved until {formatDate(r.valid_until)}</span></span>
                  <span className="tabular shrink-0 font-semibold">{formatMoney(Math.max(0, r.remaining_minor ?? 0), r.currency)} left</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
