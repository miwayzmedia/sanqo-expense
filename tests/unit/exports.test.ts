// Language: TypeScript — export correctness (currency-aware decimals) and spreadsheet-injection protection
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { formatCell, neutraliseFormula, toCsv } from "@/lib/exports/csv";
import { moneyNumberFormat, toXlsx } from "@/lib/exports/xlsx";
import { toPdf } from "@/lib/exports/pdf";
import { cellCurrency, plainNumberFormat, type ReportTable } from "@/lib/exports/table";

const meta = { generatedBy: "Test", generatedAt: "18/10/2026" };

// Single-currency table (GBP base currency, 2 decimal places)
const table: ReportTable = {
  title: "Expense register",
  columns: [
    { key: "reference", label: "Reference", kind: "text" },
    { key: "description", label: "Description", kind: "text" },
    { key: "date", label: "Date", kind: "date" },
    { key: "amount", label: "Amount", kind: "money", currency: "GBP" },
  ],
  rows: [
    { reference: "SQ-EXP-000001", description: "=HYPERLINK(\"http://evil\")", date: "2026-04-05", amount: 123456 },
    { reference: "SQ-EXP-000002", description: "Lunch, \"client\"\nmeeting", date: "2026-04-06", amount: -2500 },
  ],
  totals: { reference: "TOTAL", amount: 120956 },
};

// Mixed currencies: original amounts carry a per-row currency, base amounts are in GBP
const mixed: ReportTable = {
  title: "Mixed currencies",
  columns: [
    { key: "reference", label: "Reference", kind: "text" },
    { key: "currency", label: "Currency", kind: "text" },
    { key: "amount", label: "Original amount", kind: "money", currencyKey: "currency" },
    { key: "base", label: "Base amount (GBP)", kind: "money", currency: "GBP" },
  ],
  rows: [
    { reference: "JPY-1", currency: "JPY", amount: 1235, base: 650 },       // ¥1,235 (0 dp)
    { reference: "KWD-1", currency: "KWD", amount: 5250, base: 1366 },      // 5.250 KWD (3 dp)
    { reference: "GBP-1", currency: "GBP", amount: 1999, base: 1999 },      // £19.99 (2 dp)
  ],
  totals: { reference: "TOTAL", base: 4015 },
};

describe("currency resolution", () => {
  it("prefers the row currency, then the column currency, then 2 dp", () => {
    expect(cellCurrency(mixed.columns[2], mixed.rows[0])).toBe("JPY");
    expect(cellCurrency(mixed.columns[3], mixed.rows[0])).toBe("GBP");
    expect(cellCurrency({ key: "a", label: "a", kind: "money" })).toBe("XXX");
    expect(cellCurrency({ key: "a", label: "a", kind: "money", currencyKey: "c", currency: "EUR" }, { c: null })).toBe("EUR");
  });
  it("plain number formats follow minor units", () => {
    expect(plainNumberFormat("JPY")).toBe("#,##0");
    expect(plainNumberFormat("GBP")).toBe("#,##0.00");
    expect(plainNumberFormat("KWD")).toBe("#,##0.000");
  });
});

describe("CSV", () => {
  it("neutralises formula injection", () => {
    expect(neutraliseFormula("=1+1")).toBe("'=1+1");
    expect(neutraliseFormula("+44 123")).toBe("'+44 123");
    expect(neutraliseFormula("@SUM")).toBe("'@SUM");
    expect(neutraliseFormula("-2+3")).toBe("'-2+3");
    expect(neutraliseFormula("Normal")).toBe("Normal");
  });
  it("writes exact decimals, UK dates, quoting and totals", () => {
    const csv = toCsv(table);
    expect(csv.startsWith("﻿Reference,Description,Date,Amount\r\n")).toBe(true);
    expect(csv).toContain(`SQ-EXP-000001,"'=HYPERLINK(""http://evil"")",05/04/2026,1234.56`);
    expect(csv).toContain(`"Lunch, ""client""\nmeeting",06/04/2026,-25.00`);
    expect(csv).toContain("TOTAL,,,1209.56");
  });
  it("uses each currency's minor units (JPY 0 dp, KWD 3 dp, GBP 2 dp)", () => {
    const csv = toCsv(mixed);
    expect(csv).toContain("JPY-1,JPY,1235,6.50\r\n");
    expect(csv).toContain("KWD-1,KWD,5.250,13.66\r\n");
    expect(csv).toContain("GBP-1,GBP,19.99,19.99\r\n");
    expect(csv).toContain("TOTAL,,,40.15\r\n");
  });
  it("money columns are never treated as formulas even when negative", () => {
    expect(formatCell({ key: "a", label: "a", kind: "money" }, -1)).toBe("-0.01");
    expect(formatCell({ key: "a", label: "a", kind: "money", currency: "JPY" }, -1)).toBe("-1");
    expect(formatCell({ key: "a", label: "a", kind: "money", currency: "KWD" }, -1)).toBe("-0.001");
  });
  it("rejects non-integer minor units rather than guessing", () => {
    expect(() => formatCell({ key: "a", label: "a", kind: "money" }, 1.5)).toThrow();
  });
});

describe("Excel", () => {
  it("builds a workbook with the base currency format and Sanqo header colour", async () => {
    const buf = await toXlsx([table], meta);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Expense register")!;
    expect(ws.getRow(4).getCell(1).value).toBe("Reference");
    const fill = ws.getRow(4).getCell(1).fill as ExcelJS.FillPattern;
    expect(fill.fgColor?.argb).toBe("FF800020"); // Sanqo burgundy
    expect(ws.getRow(5).getCell(4).value).toBe(1234.56);
    expect(ws.getRow(5).getCell(2).value).toBe("'=HYPERLINK(\"http://evil\")");
    expect(ws.getRow(5).getCell(4).numFmt).toContain("GBP");
    expect(ws.getRow(5).getCell(4).numFmt).toContain("#,##0.00");
    expect(ws.getRow(5).getCell(4).numFmt).not.toContain("£");
  });
  it("formats mixed-currency cells with the right decimals per row", async () => {
    const buf = await toXlsx([mixed], meta);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Mixed currencies")!;
    // JPY 0 dp
    expect(ws.getRow(5).getCell(3).value).toBe(1235);
    expect(ws.getRow(5).getCell(3).numFmt).toBe("#,##0");
    // KWD 3 dp
    expect(ws.getRow(6).getCell(3).value).toBe(5.25);
    expect(ws.getRow(6).getCell(3).numFmt).toBe("#,##0.000");
    // GBP 2 dp
    expect(ws.getRow(7).getCell(3).value).toBe(19.99);
    expect(ws.getRow(7).getCell(3).numFmt).toBe("#,##0.00");
    // Base column and totals in the base currency
    expect(ws.getRow(8).getCell(4).value).toBe(40.15);
    expect(ws.getRow(8).getCell(4).numFmt).toContain("GBP");
  });
  it("number formats name fixed currencies only", () => {
    expect(moneyNumberFormat({ key: "a", label: "a", kind: "money", currency: "KWD" }, "KWD")).toBe('#,##0.000" KWD";-#,##0.000" KWD"');
    expect(moneyNumberFormat({ key: "a", label: "a", kind: "money", currencyKey: "c" }, "JPY")).toBe("#,##0");
  });
});

/** Concatenate every decoded content stream so drawn text can be searched (hex-encoded by pdf-lib). */
async function pdfText(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  let out = "";
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      try { out += Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1"); } catch { /* not a content stream */ }
    }
  }
  return out.toUpperCase();
}
const hex = (s: string) => `<${Buffer.from(s, "latin1").toString("hex").toUpperCase()}>`;

describe("PDF", () => {
  it("builds a paginated PDF", async () => {
    const many: ReportTable = { ...table, rows: Array.from({ length: 120 }, (_, i) => ({ ...table.rows[0], reference: `R${i}` })) };
    const bytes = await toPdf(many, meta);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });
  it("shows the correct decimals for each currency", async () => {
    const text = await pdfText(await toPdf(mixed, meta));
    expect(text).toContain(hex("1235"));   // JPY, no decimals
    expect(text).toContain(hex("5.250"));  // KWD, 3 decimals
    expect(text).toContain(hex("19.99"));  // GBP, 2 decimals
    expect(text).toContain(hex("40.15"));  // base-currency total
  });
});
