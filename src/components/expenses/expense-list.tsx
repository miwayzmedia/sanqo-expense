// Language: TypeScript (React) — responsive expense list (cards on mobile, table on desktop)
import Link from "next/link";
import { Paperclip, TriangleAlert } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import type { ExpenseRow } from "@/lib/types";
import { ReimbursementBadge, StatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function ExpenseList({ rows, showEmployee = false, extra }: { rows: ExpenseRow[]; showEmployee?: boolean; extra?: (r: ExpenseRow) => React.ReactNode }) {
  return (
    <>
      <ul className="space-y-2 md:hidden">
        {rows.map((r) => (
          <li key={r.id}>
            <Link href={`/expenses/${r.id}`} className="block rounded-xl border bg-card p-3 shadow-sm active:bg-muted">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{r.description || r.merchant_name || "Untitled draft"}</p>
                  <p className="text-xs text-muted-foreground">{r.reference} · {formatDate(r.expense_date)}{showEmployee ? ` · ${r.employee_name}` : ""}</p>
                </div>
                <p className="tabular shrink-0 font-semibold">{formatMoney(r.amount_minor, r.currency)}</p>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <StatusBadge status={r.status} /><ReimbursementBadge status={r.reimbursement_status} approved={r.status === "approved"} />
                {r.flag_count > 0 && r.status === "submitted" && <span className="inline-flex items-center gap-1 text-xs text-warning"><TriangleAlert className="h-3 w-3" />{r.flag_count} check{r.flag_count > 1 ? "s" : ""}</span>}
              </div>
            </Link>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Reference</TableHead>{showEmployee && <TableHead>Employee</TableHead>}<TableHead>Date</TableHead>
            <TableHead>Description</TableHead><TableHead>Category</TableHead><TableHead className="text-right">Amount</TableHead>
            <TableHead>Status</TableHead>{extra && <TableHead><span className="sr-only">Actions</span></TableHead>}
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="whitespace-nowrap font-medium"><Link href={`/expenses/${r.id}`} className="text-brand hover:underline">{r.reference}</Link></TableCell>
                {showEmployee && <TableCell className="whitespace-nowrap">{r.employee_name}</TableCell>}
                <TableCell className="whitespace-nowrap">{formatDate(r.expense_date)}</TableCell>
                <TableCell className="max-w-[280px]"><span className="line-clamp-1">{r.description || r.merchant_name || "Untitled draft"}</span>
                  {r.document_count > 0 && <Paperclip className="ml-1 inline h-3 w-3 text-muted-foreground" aria-label={`${r.document_count} files`} />}</TableCell>
                <TableCell className="whitespace-nowrap">{r.category_name ?? "—"}</TableCell>
                <TableCell className="tabular whitespace-nowrap text-right">{formatMoney(r.amount_minor, r.currency)}
                  {r.currency !== r.base_currency && r.base_amount_minor !== null && <span className="block text-xs text-muted-foreground">{formatMoney(r.base_amount_minor, r.base_currency)}</span>}</TableCell>
                <TableCell><div className="flex flex-wrap gap-1"><StatusBadge status={r.status} /><ReimbursementBadge status={r.reimbursement_status} approved={r.status === "approved"} />
                  {r.flag_count > 0 && r.status === "submitted" && <span className="inline-flex items-center gap-1 text-xs text-warning"><TriangleAlert className="h-3 w-3" />{r.flag_count}</span>}</div></TableCell>
                {extra && <TableCell className="text-right">{extra(r)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

export function Tabs({ tabs, active, base }: { tabs: Array<{ key: string; label: string; count?: number }>; active: string; base: string }) {
  return (
    <nav aria-label="Filter" className="-mx-1 mb-4 flex gap-1 overflow-x-auto px-1 pb-1">
      {tabs.map((t) => (
        <Link key={t.key} href={t.key === "all" ? base : `${base}?tab=${t.key}`} aria-current={active === t.key ? "page" : undefined}
          className={active === t.key ? "whitespace-nowrap rounded-full bg-brand px-3 py-1.5 text-sm font-medium text-white"
            : "whitespace-nowrap rounded-full border bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"}>
          {t.label}{t.count ? <span className="ml-1">({t.count})</span> : null}
        </Link>
      ))}
    </nav>
  );
}
