// Language: TypeScript
// Display helpers for the Subscription & Renewal Manager (no money maths: annualisation and
// currency conversion happen in PostgreSQL). Calendar dates are YYYY-MM-DD strings.
import type { BillingFrequency, CalendarEvent, IntervalUnit } from "@/lib/types";

export const FREQUENCY_LABEL: Record<BillingFrequency, string> = {
  weekly: "Weekly", monthly: "Monthly", quarterly: "Quarterly", semi_annual: "Every 6 months", annual: "Annually", custom: "Custom",
};

const UNIT_LABEL: Record<IntervalUnit, [string, string]> = {
  day: ["day", "days"], week: ["week", "weeks"], month: ["month", "months"], year: ["year", "years"],
};

/** "Monthly", "Every 2 weeks", "Every 18 months". */
export function scheduleLabel(freq: BillingFrequency, unit: IntervalUnit, count: number): string {
  if (freq !== "custom") return FREQUENCY_LABEL[freq];
  const [one, many] = UNIT_LABEL[unit];
  return count === 1 ? `Every ${one}` : `Every ${count} ${many}`;
}

export const EVENT_KIND: Record<CalendarEvent["kind"], { label: string; dot: string; chip: string }> = {
  payment: { label: "Expected payment", dot: "bg-brand", chip: "border-mint bg-mint-soft text-brand-deep" },
  renewal: { label: "Renewal", dot: "bg-amber-500", chip: "border-amber-200 bg-amber-50 text-amber-950" },
  notice_deadline: { label: "Notice deadline", dot: "bg-red-600", chip: "border-red-200 bg-red-50 text-red-950" },
  contract_end: { label: "Contract ends", dot: "bg-slate-600", chip: "border-slate-200 bg-slate-100 text-slate-900" },
  cancellation_effective: { label: "Cancellation takes effect", dot: "bg-slate-400", chip: "border-slate-200 bg-slate-50 text-slate-800" },
};

export const HISTORY_LABEL: Record<string, string> = {
  created: "Added to the register", updated: "Details updated", price_changed: "Price changed", status_changed: "Status changed",
  renewed: "Renewal date rolled forward", expired: "Contract ended", cancellation_effective: "Cancellation took effect",
  reminder_sent: "Reminder sent", payment_linked: "Payment recorded", payment_unlinked: "Payment unlinked",
  document_added: "Document added", document_removed: "Document removed",
};

/** First and last day of a "YYYY-MM" month, plus the Monday-first grid that covers it. */
export function monthGrid(month: string): { start: string; end: string; days: string[]; label: string } {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const gridStart = new Date(first); gridStart.setUTCDate(first.getUTCDate() - lead);
  const trail = 6 - ((last.getUTCDay() + 6) % 7);
  const gridEnd = new Date(last); gridEnd.setUTCDate(last.getUTCDate() + trail);
  const days: string[] = [];
  for (const d = new Date(gridStart); d <= gridEnd; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
  const label = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(first);
  return { start: days[0], end: days[days.length - 1], days, label };
}

/** Shift a "YYYY-MM" month by n months. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

export function isMonth(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}
