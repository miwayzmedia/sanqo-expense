// Language: TypeScript (React) — renewal calendar from real database events: expected payments,
// renewals, notice deadlines and contract ends. Month grid on larger screens, agenda list on
// phones (and on request). Server-rendered; filters and navigation are plain links/forms.
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { loadFormOptions } from "@/lib/queries/options";
import { formatMoney } from "@/lib/money";
import { formatDate, todayIn } from "@/lib/dates";
import { EVENT_KIND, isMonth, monthGrid, shiftMonth } from "@/lib/subscriptions";
import type { CalendarEvent } from "@/lib/types";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label, NativeSelect } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import { SubscriptionsShell } from "../shell";

export const metadata = { title: "Renewal calendar" };

const KINDS = Object.keys(EVENT_KIND) as Array<CalendarEvent["kind"]>;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default async function CalendarPage({ searchParams }: PageProps<"/subscriptions/calendar">) {
  const session = await requirePermission("subscriptions.view", "subscriptions.manage");
  const sp = await searchParams;
  const today = todayIn(session.org.settings.timezone);
  const month = isMonth(sp.month) ? sp.month : today.slice(0, 7);
  const view = sp.view === "agenda" ? "agenda" : "month";
  const kind = KINDS.includes(sp.kind as CalendarEvent["kind"]) ? (sp.kind as CalendarEvent["kind"]) : "";
  const cat = typeof sp.category === "string" && /^[0-9a-f-]{36}$/.test(sp.category) ? sp.category : "";
  const owner = typeof sp.owner === "string" && /^[0-9a-f-]{36}$/.test(sp.owner) ? sp.owner : "";
  const grid = monthGrid(month);
  const supabase = await createClient();
  const [{ data, error }, options] = await Promise.all([
    supabase.rpc("vendor_subscription_calendar", { p_from: grid.start, p_to: grid.end }),
    loadFormOptions({ people: true }),
  ]);
  const events = ((data ?? []) as CalendarEvent[])
    .filter((e) => (!kind || e.kind === kind) && (!cat || e.category_id === cat) && (!owner || e.owner_user_id === owner));
  const byDay = new Map<string, CalendarEvent[]>();
  events.forEach((e) => byDay.set(e.event_date, [...(byDay.get(e.event_date) ?? []), e]));
  const inMonth = events.filter((e) => e.event_date.startsWith(month));
  const qs = (patch: Record<string, string>) => {
    const p = new URLSearchParams({ month, view, ...(kind ? { kind } : {}), ...(cat ? { category: cat } : {}), ...(owner ? { owner } : {}), ...patch });
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    return `/subscriptions/calendar?${p}`;
  };

  const chip = (e: CalendarEvent, i: number) => (
    <li key={`${e.subscription_id}-${e.kind}-${i}`}>
      <Link href={`/subscriptions/${e.subscription_id}`} title={`${EVENT_KIND[e.kind].label}: ${e.name}`}
        className={cn("block truncate rounded border px-1.5 py-0.5 text-[11px] leading-tight hover:underline", EVENT_KIND[e.kind].chip)}>
        <span className="sr-only">{EVENT_KIND[e.kind].label}: </span>{e.name}
      </Link>
    </li>
  );

  const agenda = (
    <ol className="space-y-4" aria-label={`Events in ${grid.label}`}>
      {[...new Set(inMonth.map((e) => e.event_date))].sort().map((d) => (
        <li key={d}>
          <h3 className={cn("mb-1 text-sm font-semibold", d === today && "text-brand")}>{formatDate(d)}{d === today ? " · today" : ""}</h3>
          <ul className="divide-y rounded-xl border bg-card">
            {(byDay.get(d) ?? []).map((e, i) => (
              <li key={i} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", EVENT_KIND[e.kind].dot)} aria-hidden />
                <Link href={`/subscriptions/${e.subscription_id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{e.name}
                  <span className="block text-xs font-normal text-muted-foreground">{EVENT_KIND[e.kind].label} · {e.supplier_name}</span></Link>
                {e.amount_minor !== null && <span className="tabular shrink-0">{formatMoney(e.amount_minor, e.currency)}</span>}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );

  return (
    <SubscriptionsShell session={session} title="Renewal calendar" description="Expected payments, renewals, notice deadlines and contract end dates.">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="icon" aria-label="Previous month"><Link href={qs({ month: shiftMonth(month, -1) })}><ChevronLeft /></Link></Button>
        <h2 className="min-w-40 text-center text-lg font-semibold" aria-live="polite">{grid.label}</h2>
        <Button asChild variant="outline" size="icon" aria-label="Next month"><Link href={qs({ month: shiftMonth(month, 1) })}><ChevronRight /></Link></Button>
        <Button asChild variant="ghost" size="sm"><Link href={qs({ month: today.slice(0, 7) })}>Today</Link></Button>
        <nav aria-label="Calendar view" className="ml-auto inline-flex rounded-lg border bg-card p-1 text-sm">
          {(["month", "agenda"] as const).map((v) => (
            <Link key={v} href={qs({ view: v })} aria-current={view === v ? "page" : undefined}
              className={cn("rounded-md px-3 py-1.5 font-medium", view === v ? "bg-brand text-white" : "text-muted-foreground hover:text-foreground")}>
              {v === "month" ? "Month" : "Agenda"}</Link>
          ))}
        </nav>
      </div>
      <form className="mb-4 grid gap-3 sm:grid-cols-[repeat(3,minmax(0,220px))_auto]">
        <input type="hidden" name="month" value={month} /><input type="hidden" name="view" value={view} />
        <div className="space-y-1"><Label htmlFor="c-kind">Show</Label>
          <NativeSelect id="c-kind" name="kind" defaultValue={kind}><option value="">Everything</option>
            {KINDS.map((k) => <option key={k} value={k}>{EVENT_KIND[k].label}s</option>)}</NativeSelect></div>
        <div className="space-y-1"><Label htmlFor="c-cat">Category</Label>
          <NativeSelect id="c-cat" name="category" defaultValue={cat}><option value="">Any</option>
            {options.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect></div>
        <div className="space-y-1"><Label htmlFor="c-owner">Owner</Label>
          <NativeSelect id="c-owner" name="owner" defaultValue={owner}><option value="">Anyone</option>
            {options.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</NativeSelect></div>
        <div className="flex items-end"><Button type="submit" variant="outline">Apply</Button></div>
      </form>
      <ul className="mb-4 flex flex-wrap gap-3 text-xs" aria-label="Key">
        {KINDS.map((k) => <li key={k} className="flex items-center gap-1.5"><span className={cn("h-2.5 w-2.5 rounded-full", EVENT_KIND[k].dot)} aria-hidden />{EVENT_KIND[k].label}</li>)}
      </ul>

      {error ? <Alert variant="destructive">We could not load the calendar. Please refresh.</Alert>
        : inMonth.length === 0 && view === "agenda" ? <EmptyState title="Nothing this month">No payments, renewals or deadlines match these filters.</EmptyState>
        : view === "agenda" ? agenda : (
          <>
            <div className="md:hidden">{inMonth.length ? agenda : <EmptyState title="Nothing this month">No payments, renewals or deadlines match these filters.</EmptyState>}</div>
            <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
              <div className="grid grid-cols-7 border-b bg-muted/50 text-xs font-semibold uppercase tracking-wide text-muted-foreground" aria-hidden>
                {WEEKDAYS.map((w) => <div key={w} className="px-2 py-2">{w}</div>)}
              </div>
              <ol className="grid grid-cols-7">
                {grid.days.map((d) => {
                  const list = byDay.get(d) ?? [];
                  const outside = !d.startsWith(month);
                  return (
                    <li key={d} className={cn("min-h-28 border-b border-r p-1.5 [&:nth-child(7n)]:border-r-0", outside && "bg-muted/30 text-muted-foreground")}
                      aria-label={`${formatDate(d)}: ${list.length ? list.map((e) => `${EVENT_KIND[e.kind].label} ${e.name}`).join(", ") : "nothing"}`}>
                      <p className={cn("mb-1 text-xs font-medium", d === today && "inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand text-white")}>{Number(d.slice(8))}</p>
                      <ul className="space-y-0.5">{list.slice(0, 4).map(chip)}</ul>
                      {list.length > 4 && <Link href={qs({ view: "agenda" })} className="mt-0.5 block text-[11px] text-brand hover:underline">+{list.length - 4} more</Link>}
                    </li>
                  );
                })}
              </ol>
            </div>
          </>
        )}
    </SubscriptionsShell>
  );
}
