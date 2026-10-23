// Language: TypeScript — PDF report export (pdf-lib, landscape A4, paginated). Money cells use
// each cell's currency minor units (JPY 0, GBP 2, KWD 3 decimal places).
import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { formatCell } from "@/lib/exports/csv";
import type { ReportTable } from "@/lib/exports/table";

const GREEN = rgb(0x80 / 255, 0x00 / 255, 0x20 / 255); // Sanqo burgundy #800020
const GREY = rgb(0x5f / 255, 0x4b / 255, 0x4f / 255); // muted foreground #5F4B4F
const HEADER_BG = rgb(0xf8 / 255, 0xef / 255, 0xd2 / 255); // gold soft #F8EFD2
const RULE = rgb(0xea / 255, 0xdf / 255, 0xd2 / 255); // border #EADFD2

/** WinAnsi-safe text (standard PDF fonts cannot encode every Unicode character). */
function safe(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7E -ÿ€]/g, "?");
}

function fit(text: string, font: PDFFont, size: number, width: number): string {
  let t = safe(text);
  if (font.widthOfTextAtSize(t, size) <= width) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
  return `${t}...`;
}

export async function toPdf(table: ReportTable, meta: { generatedBy: string; generatedAt: string }): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(safe(table.title));
  doc.setCreator("Sanqo Expense");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 842, H = 595, M = 32, size = 7.5, rowH = 13;
  const usable = W - M * 2;
  // Weight text columns more heavily than numbers/dates
  const weights = table.columns.map((c) => (c.kind === "text" ? 3 : c.kind === "money" ? 1.4 : 1.2));
  const total = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => (w / total) * usable);
  const rightAligned = (kind: string) => kind === "money" || kind === "number";

  let page = doc.addPage([W, H]);
  let y = H - M;
  let pageNo = 1;

  const header = () => {
    page.drawText(safe(table.title), { x: M, y, size: 14, font: bold, color: GREEN });
    y -= 16;
    page.drawText(safe(`${table.subtitle ?? ""}   Generated ${meta.generatedAt} by ${meta.generatedBy}`), { x: M, y, size: 8, font, color: GREY });
    y -= 18;
    let x = M;
    page.drawRectangle({ x: M, y: y - 3, width: usable, height: rowH, color: HEADER_BG });
    table.columns.forEach((c, i) => {
      const t = fit(c.label, bold, size, widths[i] - 4);
      const tx = rightAligned(c.kind) ? x + widths[i] - 2 - bold.widthOfTextAtSize(t, size) : x + 2;
      page.drawText(t, { x: tx, y, size, font: bold, color: GREEN });
      x += widths[i];
    });
    y -= rowH;
  };
  const footer = () => page.drawText(`Sanqo Expense · page ${pageNo}`, { x: W - M - 80, y: 16, size: 7, font, color: GREY });
  const newPage = () => {
    footer();
    page = doc.addPage([W, H]);
    pageNo += 1;
    y = H - M;
  };

  header();
  const drawRow = (row: Record<string, unknown>, f: PDFFont) => {
    if (y < M + 20) { newPage(); header(); }
    let x = M;
    table.columns.forEach((c, i) => {
      // formatCell resolves the per-row or per-column currency for money cells
      const t = fit(formatCell(c, row[c.key] as never, row), f, size, widths[i] - 4);
      const tx = rightAligned(c.kind) ? x + widths[i] - 2 - f.widthOfTextAtSize(t, size) : x + 2;
      page.drawText(t, { x: tx, y, size, font: f });
      x += widths[i];
    });
    page.drawLine({ start: { x: M, y: y - 3 }, end: { x: M + usable, y: y - 3 }, thickness: 0.3, color: RULE });
    y -= rowH;
  };
  table.rows.forEach((r) => drawRow(r, font));
  if (table.totals) drawRow(table.totals, bold);
  if (table.rows.length === 0) { page.drawText("No records match these filters.", { x: M, y, size: 9, font }); y -= rowH; }
  for (const n of table.notes ?? []) {
    y -= 6;
    if (y < M + 20) newPage();
    page.drawText(safe(n).slice(0, 180), { x: M, y, size: 7, font, color: GREY });
    y -= 10;
  }
  footer();
  return Buffer.from(await doc.save());
}
