// Language: TypeScript — pure helpers for the audit trail page: converting a calendar date in the
// organisation's time zone to a UTC instant (for date filters) and computing before/after diffs.

/** Offset (ms) of `tz` from UTC at the given instant, e.g. +3_600_000 for BST. */
function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - utcMs;
}

/** Midnight at the start of `dateIso` (YYYY-MM-DD) in `tz`, as an ISO UTC timestamp. */
export function zonedStartOfDay(dateIso: string, tz: string): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d);
  // Two passes so the offset used is the one in force at the resulting instant (DST changes).
  let ts = wall - tzOffsetMs(wall, tz);
  ts = wall - tzOffsetMs(ts, tz);
  return new Date(ts).toISOString();
}

export interface DiffRow { key: string; before: string; after: string }

type Json = unknown;

function asObject(v: Json): Record<string, Json> | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "object" && !Array.isArray(v)) return v as Record<string, Json>;
  return { value: v };
}

function show(v: Json): string {
  if (v === undefined) return "";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 400 ? `${s.slice(0, 400)}…` : s;
}

/**
 * Changed keys only. For a creation (no "before") or deletion (no "after"), the keys that carry
 * a value are listed so the entry still explains what was created or removed.
 */
export function changedKeys(before: Json, after: Json): DiffRow[] {
  const b = asObject(before);
  const a = asObject(after);
  const keys = [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])].sort();
  const rows: DiffRow[] = [];
  for (const k of keys) {
    const bv = b?.[k];
    const av = a?.[k];
    if (JSON.stringify(bv ?? null) === JSON.stringify(av ?? null)) continue;
    rows.push({ key: k, before: b ? show(bv ?? null) : "", after: a ? show(av ?? null) : "" });
  }
  return rows;
}
