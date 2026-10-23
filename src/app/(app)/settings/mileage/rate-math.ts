// Language: TypeScript — exact conversion between mileage rates in major units ("0.45" GBP per
// mile) and the stored minor units, which may be fractional ("45", "25.5" pence). Pure string
// arithmetic (moving the decimal point), so no floating-point rounding can creep in.
import { minorUnits } from "@/lib/money";

/** Stored precision of mileage_rates.rate_minor: numeric(12, 4). */
const MINOR_DP = 4;
const MAX_INT_DIGITS = 8;

/** Remove redundant leading/trailing zeros: "045.2500" → "45.25", "0.000" → "0". */
export function normaliseDecimal(value: string): string {
  const m = /^(\d*)(?:\.(\d*))?$/.exec(value.trim());
  if (!m) return value.trim();
  const int = (m[1] || "0").replace(/^0+(?=\d)/, "");
  const frac = (m[2] ?? "").replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}

/**
 * "0.45" (major units of `currency`) → "45" (minor units). Throws a user-facing message on invalid
 * input, more precision than the database stores, zero, or an out-of-range value.
 */
export function majorRateToMinor(input: string, currency: string): string {
  const units = minorUnits(currency);
  const m = /^(\d+)(?:\.(\d+))?$/.exec(input.trim().replace(/,/g, ""));
  if (!m) throw new Error("Enter a rate such as 0.45");
  const frac = m[2] ?? "";
  if (frac.length > units + MINOR_DP) throw new Error(`Use at most ${units + MINOR_DP} decimal places`);
  // Shift the decimal point `units` places to the right.
  const padded = frac.padEnd(units, "0");
  const minor = normaliseDecimal(`${m[1]}${padded.slice(0, units)}.${padded.slice(units)}`);
  if (/^0(\.0*)?$/.test(minor)) throw new Error("The rate must be more than zero");
  if (minor.split(".")[0].length > MAX_INT_DIGITS) throw new Error("The rate is too large");
  return minor;
}

/** "45" / 45 (minor units) → "0.45" (major units), keeping at least the currency's decimals. */
export function minorRateToMajor(minor: string | number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined || minor === "") return "";
  const units = minorUnits(currency);
  const [int, frac = ""] = normaliseDecimal(String(minor)).split(".");
  if (units === 0) return frac ? `${int}.${frac}` : int;
  // Shift the decimal point `units` places to the left.
  const padded = int.padStart(units + 1, "0");
  const majorInt = padded.slice(0, -units).replace(/^0+(?=\d)/, "");
  const majorFrac = (padded.slice(-units) + frac).replace(/0+$/, "").padEnd(units, "0");
  return `${majorInt}.${majorFrac}`;
}
