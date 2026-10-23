// Language: TypeScript (React) — responsive subscription register (cards on mobile, table on desktop)
import Link from "next/link";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { scheduleLabel } from "@/lib/subscriptions";
import type { VendorSubscriptionRow } from "@/lib/types";
import { RiskBadge, SubscriptionStatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

function Cost({ r }: { r: VendorSubscriptionRow }) {
  return (
    <>
      <span className="tabular font-semibold">{formatMoney(r.amount_minor, r.currency)}</span>
      <span className="block text-xs text-muted-foreground">{scheduleLabel(r.billing_frequency, r.interval_unit, r.interval_count)}
        {r.currency !== r.base_currency && (r.monthly_base_minor !== null ? ` · ≈ ${formatMoney(r.monthly_base_minor, r.base_currency)}/mo` : " · no rate")}</span>
    </>
  );
}

export function SubscriptionTable({ rows }: { rows: VendorSubscriptionRow[] }) {
  return (
    <>
      <ul className="space-y-2 md:hidden">
        {rows.map((r) => (
          <li key={r.id}>
            <Link href={`/subscriptions/${r.id}`} className="block rounded-xl border bg-card p-3 shadow-sm active:bg-muted">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{r.name}</p>
                  <p className="text-xs text-muted-foreground">{r.supplier_name}{r.renewal_date ? ` · renews ${formatDate(r.renewal_date)}` : ""}</p>
                </div>
                <p className="shrink-0 text-right"><Cost r={r} /></p>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5"><SubscriptionStatusBadge status={r.status} /><RiskBadge code={r.risk_code} /></div>
            </Link>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Subscription</TableHead><TableHead>Owner</TableHead><TableHead>Next payment</TableHead><TableHead>Renewal</TableHead>
            <TableHead className="text-right">Cost</TableHead><TableHead>Status</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="max-w-[260px]"><Link href={`/subscriptions/${r.id}`} className="font-medium text-brand hover:underline">{r.name}</Link>
                  <span className="block truncate text-xs text-muted-foreground">{r.supplier_name}{r.category_name ? ` · ${r.category_name}` : ""}</span></TableCell>
                <TableCell className="whitespace-nowrap">{r.owner_name ?? <span className="text-muted-foreground">No owner</span>}</TableCell>
                <TableCell className="whitespace-nowrap">{["cancelled", "expired", "paused"].includes(r.status) ? "—" : formatDate(r.next_payment_date)}</TableCell>
                <TableCell className="whitespace-nowrap">{formatDate(r.renewal_date)}
                  {r.notice_deadline && r.notice_period_days > 0 && <span className="block text-xs text-muted-foreground">Notice by {formatDate(r.notice_deadline)}</span>}</TableCell>
                <TableCell className="whitespace-nowrap text-right"><Cost r={r} /></TableCell>
                <TableCell><div className="flex flex-wrap gap-1"><SubscriptionStatusBadge status={r.status} /><RiskBadge code={r.risk_code} /></div></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
