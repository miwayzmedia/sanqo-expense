// Language: TypeScript
// Parse the European Central Bank daily reference rates XML (1 EUR = rate × currency).
export interface EcbRates { date: string; rates: Record<string, number> }

export function parseEcbDaily(xml: string): EcbRates {
  const date = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  if (!date) throw new Error("ECB feed: no date");
  const rates: Record<string, number> = {};
  for (const m of xml.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]\s*\/>/g)) {
    const v = Number(m[2]);
    if (Number.isFinite(v) && v > 0) rates[m[1]] = v;
  }
  if (Object.keys(rates).length < 5) throw new Error("ECB feed: too few rates");
  return { date, rates };
}
