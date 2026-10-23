// Language: TypeScript — Excel export (exceljs). Money cells are numbers formatted with the
// right number of decimals for their currency; text is neutralised against formula injection.
import "server-only";
import ExcelJS from "exceljs";
import { minorToDecimalString, minorUnits } from "@/lib/money";
import { neutraliseFormula } from "@/lib/exports/csv";
import { cellCurrency, NO_CURRENCY, plainNumberFormat, type ReportColumn, type ReportTable } from "@/lib/exports/table";

/** Sanqo burgundy (brand token --sanqo-burgundy-700) for header rows. */
const HEADER_FILL = "FF800020";

/** Convert a "YYYY-MM-DD" string to a UTC date for Excel without timezone drift. */
function excelDate(v: string): Date | string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : v;
}

/**
 * Number format for a money cell. Columns with one fixed currency show its ISO code
 * (e.g. `#,##0.000" KWD"`); per-row currency columns use a plain format by minor units and
 * rely on the adjacent currency column.
 */
export function moneyNumberFormat(column: ReportColumn, currency: string): string {
  const plain = plainNumberFormat(currency);
  if (column.currencyKey || currency === NO_CURRENCY || !/^[A-Z]{3}$/.test(currency)) return plain;
  return `${plain}" ${currency}";-${plain}" ${currency}"`;
}

export async function toXlsx(tables: ReportTable[], meta: { generatedBy: string; generatedAt: string }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Sanqo Expense";
  wb.created = new Date();
  for (const table of tables) {
    const ws = wb.addWorksheet(table.title.slice(0, 31).replace(/[\\/*?:[\]]/g, "-"), { views: [{ state: "frozen", ySplit: 4 }] });
    ws.addRow([neutraliseFormula(table.title)]).font = { bold: true, size: 14, color: { argb: HEADER_FILL } };
    ws.addRow([neutraliseFormula(table.subtitle ?? ""), "", neutraliseFormula(`Generated ${meta.generatedAt} by ${meta.generatedBy}`)]);
    ws.addRow([]);
    const header = ws.addRow(table.columns.map((c) => neutraliseFormula(c.label)));
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } }; });

    const addData = (row: Record<string, unknown>, bold = false) => {
      const r = ws.addRow(table.columns.map((c) => {
        const v = row[c.key];
        if (v === null || v === undefined || v === "") return null;
        // Exact decimal string first, then a number for Excel (display only; minor units stay the source of truth)
        if (c.kind === "money") return Number(minorToDecimalString(Number(v), cellCurrency(c, row)));
        if (c.kind === "number") return Number(v);
        if (c.kind === "date") return excelDate(String(v));
        if (c.kind === "datetime") return new Date(String(v));
        return neutraliseFormula(String(v));
      }));
      // Per-cell number formats so mixed-currency columns show the right decimals on every row
      table.columns.forEach((c, i) => {
        if (c.kind === "money") r.getCell(i + 1).numFmt = moneyNumberFormat(c, cellCurrency(c, row));
      });
      if (bold) r.font = { bold: true };
    };
    table.rows.forEach((row) => addData(row));
    if (table.totals) addData(table.totals, true);

    table.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      col.width = c.kind === "text" ? 28 : c.kind === "money" ? Math.max(14, 10 + minorUnits(cellCurrency(c))) : 14;
      if (c.kind === "date") col.numFmt = "dd/mm/yyyy";
      if (c.kind === "datetime") col.numFmt = "dd/mm/yyyy hh:mm";
    });
    if (table.notes?.length) {
      ws.addRow([]);
      table.notes.forEach((n) => (ws.addRow([neutraliseFormula(n)]).font = { italic: true, color: { argb: "FF4B5D55" } }));
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
