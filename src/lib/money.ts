// Language: TypeScript
// Money is integer minor units of a currency. No floating-point arithmetic: parsing is
// string-based, formatting composes integers, conversions happen in PostgreSQL.

/** Minor units per ISO 4217 (mirrors public.currencies; default 2). */
const MINOR_UNITS: Record<string, number> = { JPY: 0, KRW: 0, ISK: 0, KWD: 3, BHD: 3, OMR: 3 };

export function minorUnits(currency: string): number {
  return MINOR_UNITS[currency?.toUpperCase()] ?? 2;
}

const MAX_MINOR = 999_999_999_999;

/**
 * Parse a user-entered amount ("1,234.5", "£12", "0.99") into minor units of `currency`.
 * Returns null for blank input; throws for invalid input or too many decimals.
 */
export function parseMoneyToMinor(input: string | number | null | undefined, currency = "GBP"): number | null {
  if (input === null || input === undefined) return null;
  const units = minorUnits(currency);
  const raw = String(input).trim().replace(/[£$€¥,\s]/g, "");
  if (raw === "") return null;
  const m = /^(-)?(\d+)(?:\.(\d*))?$/.exec(raw);
  if (!m) throw new Error("Enter an amount like 12.50");
  const [, neg, whole, frac = ""] = m;
  if (frac.length > units) {
    throw new Error(units === 0 ? `${currency} amounts have no decimal places` : `Use at most ${units} decimal places`);
  }
  const scale = 10 ** units;
  const minor = Number(whole) * scale + (units ? Number((frac + "000").slice(0, units)) : 0);
  if (!Number.isSafeInteger(minor) || minor > MAX_MINOR) throw new Error("Amount is too large");
  return neg ? -minor : minor;
}

export function tryParseMoneyToMinor(input: string | null | undefined, currency = "GBP"): number | null | undefined {
  try {
    return parseMoneyToMinor(input, currency);
  } catch {
    return undefined;
  }
}

/** Minor units → plain decimal string ("1234.50"), for inputs and CSV. */
export function minorToDecimalString(minor: number | null | undefined, currency = "GBP"): string {
  if (minor === null || minor === undefined) return "";
  if (!Number.isSafeInteger(minor)) throw new Error("Invalid amount");
  const units = minorUnits(currency);
  const neg = minor < 0;
  const abs = Math.abs(minor);
  const scale = 10 ** units;
  const whole = Math.trunc(abs / scale);
  const frac = units ? "." + String(abs % scale).padStart(units, "0") : "";
  return `${neg ? "-" : ""}${whole}${frac}`;
}

const SYMBOLS: Record<string, string> = { GBP: "£", EUR: "€", USD: "$", JPY: "¥", AUD: "A$", CAD: "C$", NZD: "NZ$" };

/** Display format, e.g. 123456 GBP → "£1,234.56"; 5250 KWD → "5.250 KWD". */
export function formatMoney(minor: number | null | undefined, currency = "GBP", locale = "en-GB"): string {
  if (minor === null || minor === undefined) return "—";
  const units = minorUnits(currency);
  const neg = minor < 0;
  const abs = Math.abs(minor);
  const scale = 10 ** units;
  const grouped = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.trunc(abs / scale));
  const frac = units ? "." + String(abs % scale).padStart(units, "0") : "";
  const symbol = SYMBOLS[currency];
  const body = symbol ? `${symbol}${grouped}${frac}` : `${grouped}${frac} ${currency}`;
  return neg ? `-${body}` : body;
}

export function sumMinor(values: Array<number | null | undefined>): number {
  let total = 0;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    total += v;
    if (!Number.isSafeInteger(total)) throw new Error("Total exceeds safe range");
  }
  return total;
}

/**
 * Preview of a conversion for display only (the database computes the authoritative
 * value). rate = base units per 1 original unit, as a decimal string.
 * Uses BigInt fixed-point arithmetic and rounds half away from zero, matching PostgreSQL.
 */
export function previewConversion(amountMinor: number, from: string, to: string, rate: string): number | null {
  const m = /^(\d+)(?:\.(\d{1,12}))?$/.exec(rate.trim());
  if (!m) return null;
  const frac = (m[2] ?? "").padEnd(12, "0");
  const rateScaled = BigInt(m[1]) * 10n ** 12n + BigInt(frac); // rate × 10^12
  const shift = minorUnits(to) - minorUnits(from);
  let num = BigInt(Math.abs(amountMinor)) * rateScaled;
  let den = 10n ** 12n;
  if (shift >= 0) num *= 10n ** BigInt(shift);
  else den *= 10n ** BigInt(-shift);
  const q = num / den;
  const r = num % den;
  const rounded = r * 2n >= den ? q + 1n : q;
  const result = Number(rounded);
  return amountMinor < 0 ? -result : result;
}
