// Language: TypeScript (React) — responsive spending request list (cards on mobile, table on desktop)
import Link from "next/link";
import { Paperclip } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import type { SpendRequestRow } from "@/lib/types";
import { RequestStatusBadge } from "@/components/status";
import { Badge } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const PRIORITY: Record<string, string> = { high: "High priority", urgent: "Urgent" };

/** "£300.00 of £1,500.00 left" for approved requests; the estimate otherwise. */
function AmountCell({ r }: { r: SpendRequestRow }) {
  const open = ["approved", "partially_used", "fully_used"].includes(r.status) && r.approved_amount_minor !== null;
  return (
    <>
      <span className="tabular font-semibold">{formatMoney(open ? r.approved_amount_minor : r.amount_minor, r.currency)}</span>
      {open && r.remaining_minor !== null && (
        <span className="block text-xs text-muted-foreground">{formatMoney(Math.max(0, r.remaining_minor), r.currency)} left</span>
      )}
      {!open && r.currency !== r.base_currency && r.base_amount_minor !== null && (
        <span className="block text-xs text-muted-foreground">{formatMoney(r.base_amount_minor, r.base_currency)}</span>
      )}
    </>
  );
}

export function RequestList({ rows, showRequester = false }: { rows: SpendRequestRow[]; showRequester?: boolean }) {
  return (
    <>
      <ul className="space-y-2 md:hidden">
        {rows.map((r) => (
          <li key={r.id}>
            <Link href={`/spending-requests/${r.id}`} className="block rounded-xl border bg-card p-3 shadow-sm active:bg-muted">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{r.title || "Untitled draft"}</p>
                  <p className="text-xs text-muted-foreground">{r.reference} · needed {formatDate(r.expected_date)}{showRequester ? ` · ${r.requester_name}` : ""}</p>
                </div>
                <p className="shrink-0 text-right"><AmountCell r={r} /></p>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <RequestStatusBadge status={r.status} />
                {PRIORITY[r.priority] && <Badge variant="orange">{PRIORITY[r.priority]}</Badge>}
              </div>
            </Link>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Reference</TableHead>{showRequester && <TableHead>Requested by</TableHead>}<TableHead>Title</TableHead>
            <TableHead>Category</TableHead><TableHead>Needed</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="whitespace-nowrap font-medium"><Link href={`/spending-requests/${r.id}`} className="text-brand hover:underline">{r.reference}</Link></TableCell>
                {showRequester && <TableCell className="whitespace-nowrap">{r.requester_name}</TableCell>}
                <TableCell className="max-w-[280px]"><span className="line-clamp-1">{r.title || "Untitled draft"}</span>
                  {r.linked_count ? <Paperclip className="ml-1 inline h-3 w-3 text-muted-foreground" aria-label={`${r.linked_count} linked expenses`} /> : null}</TableCell>
                <TableCell className="whitespace-nowrap">{r.category_name ?? "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{formatDate(r.expected_date)}</TableCell>
                <TableCell className="whitespace-nowrap text-right"><AmountCell r={r} /></TableCell>
                <TableCell><div className="flex flex-wrap gap-1"><RequestStatusBadge status={r.status} />
                  {PRIORITY[r.priority] && <Badge variant="orange">{PRIORITY[r.priority]}</Badge>}</div>
                  {r.current_step_name && <span className="mt-1 block text-xs text-muted-foreground">With: {r.current_step_name}</span>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
