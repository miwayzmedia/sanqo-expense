// Language: TypeScript (React) — one report breakdown: bar list of the top entries plus an
// expandable full table (count and base-currency total). Values are integer minor units.
import { BarList } from "@/components/charts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMoney } from "@/lib/money";

export interface BreakdownRow { label: string; count: number; total_minor: number }

export function Breakdown({ title, description, rows, currency, top = 8 }: {
  title: string; description?: string; rows: BreakdownRow[]; currency: string; top?: number;
}) {
  // "By cost centre" → "Cost centre" for the table's first column header
  const dim = title.replace(/^By /, "");
  const column = dim.charAt(0).toUpperCase() + dim.slice(1);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-3">
        <BarList currency={currency} items={rows.slice(0, top).map((r) => ({ label: r.label, value: r.total_minor }))} />
        {rows.length > 0 && (
          <details>
            <summary className="cursor-pointer text-sm font-medium text-brand">Show table ({rows.length} row{rows.length === 1 ? "" : "s"})</summary>
            <Table className="mt-2">
              <TableHeader><TableRow>
                <TableHead>{column}</TableHead><TableHead className="text-right">Expenses</TableHead><TableHead className="text-right">Total ({currency})</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {rows.map((r, i) => (
                  <TableRow key={`${r.label}-${i}`}>
                    <TableCell>{r.label}</TableCell>
                    <TableCell className="tabular text-right">{r.count}</TableCell>
                    <TableCell className="tabular whitespace-nowrap text-right">{formatMoney(r.total_minor, currency)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
