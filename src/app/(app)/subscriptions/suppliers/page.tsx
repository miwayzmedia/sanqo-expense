// Language: TypeScript (React) — supplier spending analysis: expected annual cost (reporting
// currency) against actual recorded payments over the last 12 months.
import { Building2 } from "lucide-react";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { Alert } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SubscriptionsShell } from "../shell";

export const metadata = { title: "Supplier spending" };

interface SupplierRow { supplier: string; subscriptions: number; active: number; annual_base_minor: number; unconverted: number;
  actual_12m_base_minor: number; last_payment: string | null; increases: number }

export default async function SuppliersPage() {
  const session = await requirePermission("subscriptions.view", "subscriptions.manage");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("vendor_supplier_analysis");
  const rows = (data ?? []) as SupplierRow[];
  const cur = session.org.settings.base_currency;
  const total = rows.reduce((s, r) => s + Number(r.annual_base_minor), 0);
  return (
    <SubscriptionsShell session={session} title="Supplier spending" description={`Expected annual cost and actual recorded payments by supplier, in ${cur}.`}>
      {error ? <Alert variant="destructive">We could not load supplier spending. Please refresh.</Alert>
        : rows.length === 0 ? <EmptyState icon={Building2} title="No suppliers yet">Suppliers appear once subscriptions are added.</EmptyState> : (
          <div className="overflow-hidden rounded-xl border bg-card">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Supplier</TableHead><TableHead className="text-right">Live / all</TableHead><TableHead className="text-right">Expected per year</TableHead>
                <TableHead className="text-right">Share</TableHead><TableHead className="text-right">Paid (last 12 months)</TableHead><TableHead>Last payment</TableHead><TableHead className="text-right">Price rises</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.supplier}>
                    <TableCell className="font-medium">{r.supplier}</TableCell>
                    <TableCell className="tabular text-right">{r.active} / {r.subscriptions}</TableCell>
                    <TableCell className="tabular text-right">{formatMoney(Number(r.annual_base_minor), cur)}
                      {r.unconverted > 0 && <span className="block text-xs text-amber-800">+{r.unconverted} without a rate</span>}</TableCell>
                    <TableCell className="tabular text-right">{total ? `${Math.round((Number(r.annual_base_minor) / total) * 100)}%` : "—"}</TableCell>
                    <TableCell className="tabular text-right">{formatMoney(Number(r.actual_12m_base_minor), cur)}</TableCell>
                    <TableCell>{formatDate(r.last_payment)}</TableCell>
                    <TableCell className="tabular text-right">{r.increases || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      <p className="mt-3 text-xs text-muted-foreground">Expected cost is the annual equivalent of live subscriptions converted at the latest rate. Paid is approved expenses recorded against
        the supplier&apos;s subscriptions; the two are shown separately and never added together.</p>
    </SubscriptionsShell>
  );
}
