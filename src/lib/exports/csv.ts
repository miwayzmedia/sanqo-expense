// Language: TypeScript — RFC 4180 CSV with spreadsheet formula-injection protection (CWE-1236).
// Money cells are written as exact decimals using the cell's currency minor units.
import { minorToDecimalString } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { cellCurrency, type Cell, type ReportColumn, type ReportTable } from "@/lib/exports/table";

/** Neutralise values a spreadsheet would execute as a formula. */
export function neutraliseFormula(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

function quote(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * Format one cell as text. `row` is needed for money columns with a per-row currency
 * (`currencyKey`); without it the column's fixed currency (or 2 decimal places) is used.
 */
export function formatCell(c: ReportColumn, v: Cell, row?: Record<string, unknown>): string {
  if (v === null || v === undefined || v === "") return "";
  switch (c.kind) {
    case "money":
      // Exact integer → decimal conversion, no floating point; numbers are never formulas
      return minorToDecimalString(Number(v), cellCurrency(c, row));
    case "date":
      return formatDate(String(v));
    case "datetime":
      return formatDateTime(String(v));
    case "number":
      return String(v);
    default:
      return neutraliseFormula(String(v));
  }
}

export function toCsv(table: ReportTable): string {
  const line = (row: Record<string, Cell>) => table.columns.map((c) => quote(formatCell(c, row[c.key], row))).join(",");
  const lines = [table.columns.map((c) => quote(neutraliseFormula(c.label))).join(",")];
  for (const row of table.rows) lines.push(line(row));
  if (table.totals) lines.push(line(table.totals));
  // Byte-order mark so Excel opens UTF-8 (accented names, currency symbols) correctly
  return "﻿" + lines.join("\r\n") + "\r\n";
}
