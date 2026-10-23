// Language: TypeScript — generates realistic test receipts (PNG) for the end-to-end suite
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

export default async function globalSetup() {
  const dir = path.join(__dirname, ".state");
  mkdirSync(dir, { recursive: true });
  const svg = (n: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="100%" height="100%" fill="#fff"/>
    <text x="40" y="80" font-size="30" font-family="monospace">NORTHERN OFFICE SUPPLIES</text>
    <text x="40" y="140" font-size="20" font-family="monospace">14/10/2026  Receipt R-55021</text>
    <text x="40" y="220" font-size="22" font-family="monospace">Printer paper/toner   40.00</text>
    <text x="40" y="270" font-size="22" font-family="monospace">VAT 20%                8.00</text>
    <text x="40" y="340" font-size="28" font-family="monospace">TOTAL                48.00</text>
    <text x="40" y="410" font-size="20" font-family="monospace">VISA ****4242   #${n}</text></svg>`;
  for (let i = 1; i <= 3; i++) writeFileSync(path.join(dir, `receipt-${i}.png`), await sharp(Buffer.from(svg(i))).png().toBuffer());
}
