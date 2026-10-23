// Language: TypeScript (React) — upcoming renewals, notice deadlines and contract ends, soonest first
import Link from "next/link";
import { CalendarCheck } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import { addDays, formatDate, relativeDays, todayIn } from "@/lib/dates";
import { EVENT_KIND } from "@/lib/subscriptions";
import type { CalendarEvent } from "@/lib/types";
import { Alert, Badge } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import { SubscriptionsShell } from "../shell";

export const metadata = { title: "Upcoming renewals" };

const WINDOWS = [30, 60, 90, 180, 365];

export default async function UpcomingPage({ searchParams }: PageProps<"/subscriptions/upcoming">) {
  const session = await requirePermission("subscriptions.view", "subscriptions.manage");
  const sp = await searchParams;
  const days = WINDOWS.includes(Number(sp.days)) ? Number(sp.days) : 90;
  const today = todayIn(session.org.settings.timezone);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("vendor_subscription_calendar", { p_from: today, p_to: addDays(today, days) });
  const events = ((data ?? []) as CalendarEvent[]).filter((e) => e.kind !== "payment");
  return (
    <SubscriptionsShell session={session} title="Upcoming renewals" description="What renews or needs a decision soon. Notice deadlines are the last day to cancel before a renewal.">
      <nav aria-label="Time window" className="mb-4 flex flex-wrap gap-1">
        {WINDOWS.map((w) => (
          <Link key={w} href={`/subscriptions/upcoming?days=${w}`} aria-current={w === days ? "page" : undefined}
            className={w === days ? "rounded-full bg-brand px-3 py-1.5 text-sm font-medium text-white" : "rounded-full border bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"}>
            Next {w} days</Link>
        ))}
      </nav>
      {error ? <Alert variant="destructive">We could not load upcoming renewals. Please refresh.</Alert>
        : events.length === 0 ? <EmptyState icon={CalendarCheck} title="Nothing coming up">No renewals, notice deadlines or contract ends in the next {days} days.</EmptyState> : (
          <ul className="divide-y rounded-xl border bg-card">
            {events.map((e, i) => {
              const d = relativeDays(e.event_date, today);
              const urgent = e.kind === "notice_deadline" && d <= 14;
              return (
                <li key={`${e.subscription_id}-${e.kind}-${i}`} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                  <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", EVENT_KIND[e.kind].dot)} aria-hidden />
                  <Link href={`/subscriptions/${e.subscription_id}`} className="min-w-0 flex-1 font-medium hover:underline">{e.name}
                    <span className="block text-xs font-normal text-muted-foreground">{e.supplier_name}</span></Link>
                  <Badge variant={urgent ? "danger" : e.kind === "notice_deadline" ? "orange" : "secondary"}>{EVENT_KIND[e.kind].label}</Badge>
                  {e.amount_minor !== null && <span className="tabular w-28 text-right">{formatMoney(e.amount_minor, e.currency)}</span>}
                  <span className="w-36 text-right"><span className="tabular font-medium">{formatDate(e.event_date)}</span>
                    <span className="block text-xs text-muted-foreground">{d === 0 ? "today" : `in ${d} day${d === 1 ? "" : "s"}`}</span></span>
                </li>
              );
            })}
          </ul>
        )}
    </SubscriptionsShell>
  );
}
