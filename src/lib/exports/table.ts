// Language: TypeScript — report table model shared by the CSV, Excel and PDF exporters.
// Money is carried as integer minor units of its currency and only converted to a decimal
// representation at output time, using that currency's minor units (JPY 0, GBP 2, KWD 3).
import { minorUnits } from "@/lib/money";

export type ColumnKind = "text" | "money" | "date" | "datetime" | "number";

export interface ReportColumn {
  key: string;
  label: string;
  kind: ColumnKind;
  /** Money columns: fixed ISO 4217 currency for every cell in this column (e.g. the base currency). */
  currency?: string;
  /**
   * Money columns: key of the row field holding each row's ISO currency (e.g. "currency" for an
   * original-amount column). Takes precedence over `currency` when the row has a value.
   */
  currencyKey?: string;
}

export type Cell = string | number | null | undefined;

export interface ReportTable {
  title: string;
  subtitle?: string;
  columns: ReportColumn[];
  rows: Array<Record<string, Cell>>;
  /** Totals row (money columns in minor units; only meaningful for single-currency columns) */
  totals?: Record<string, Cell>;
  notes?: string[];
}

/** ISO code used when a money column has no currency at all: formats with 2 decimal places. */
export const NO_CURRENCY = "XXX";

/** Resolve the currency for a money cell: per-row currency first, then the column's fixed currency. */
export function cellCurrency(column: ReportColumn, row?: Record<string, unknown>): string {
  if (column.currencyKey && row) {
    const v = row[column.currencyKey];
    if (typeof v === "string" && /^[A-Za-z]{3}$/.test(v.trim())) return v.trim().toUpperCase();
  }
  return column.currency?.toUpperCase() ?? NO_CURRENCY;
}

/** Plain spreadsheet number format for a number of minor units: #,##0 / #,##0.00 / #,##0.000. */
export function plainNumberFormat(currency: string): string {
  const units = minorUnits(currency);
  return units > 0 ? `#,##0.${"0".repeat(units)}` : "#,##0";
}
