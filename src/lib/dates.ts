// Language: TypeScript
// Dates: calendar dates are "YYYY-MM-DD" strings (never shifted); timestamps are UTC
// and displayed in the organisation's IANA time zone.
export const DEFAULT_TZ = "Europe/London";

/** Format a calendar date ("YYYY-MM-DD") without timezone shifting, e.g. 05/04/2026 or 4/5/2026. */
export function formatDate(value: string | null | undefined, locale = "en-GB"): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return "—";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
}

export function formatDateTime(value: string | null | undefined, tz = DEFAULT_TZ, locale = "en-GB"): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, {
    timeZone: tz, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(d);
}

/** Today's calendar date in a time zone as YYYY-MM-DD. */
export function todayIn(tz = DEFAULT_TZ, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Accept DD/MM/YYYY or YYYY-MM-DD and return ISO YYYY-MM-DD, or null if invalid. */
export function parseDateInput(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = input.trim();
  let y: number, mo: number, d: number;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else {
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
    if (!m) return null;
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function iso(y: number, m: number, d: number): string {
  return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
}

export interface FinancialYear { startYear: number; start: string; end: string; label: string }

export function financialYear(startYear: number, startMonth: number, startDay: number): FinancialYear {
  const start = iso(startYear, startMonth, startDay);
  const endDate = new Date(Date.UTC(startYear + 1, startMonth - 1, startDay));
  endDate.setUTCDate(endDate.getUTCDate() - 1);
  const label = startMonth === 1 && startDay === 1
    ? `FY ${startYear}`
    : `FY ${startYear}/${String((startYear + 1) % 100).padStart(2, "0")}`;
  return { startYear, start, end: endDate.toISOString().slice(0, 10), label };
}

export function financialYearFor(dateIso: string, startMonth: number, startDay: number): FinancialYear {
  const [y] = dateIso.split("-").map(Number);
  return financialYear(dateIso < iso(y, startMonth, startDay) ? y - 1 : y, startMonth, startDay);
}

export function recentFinancialYears(count: number, startMonth: number, startDay: number, today: string): FinancialYear[] {
  const current = financialYearFor(today, startMonth, startDay);
  return Array.from({ length: count }, (_, i) => financialYear(current.startYear - i, startMonth, startDay));
}

/** Add days to a calendar date string. */
export function addDays(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function relativeDays(dateIso: string, today: string): number {
  const a = Date.parse(`${dateIso}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}
