// Language: TypeScript — explains the company's subscription state in plain English, following
// docs/PLAN.md §4: trialing → active → past_due (grace) → canceled, plus incomplete/unpaid/paused.
// The access state itself is computed in PostgreSQL (app.org_access_state); this only explains it.
import { formatDate, relativeDays, todayIn } from "@/lib/dates";

export type Tone = "default" | "success" | "warning" | "danger" | "secondary";

export interface SubscriptionInfo {
  plan_code: string; plan_name: string; status: string; trial_ends_at: string | null;
  current_period_end: string | null; cancel_at_period_end: boolean;
}

export interface StatusExplanation {
  label: string;
  tone: Tone;
  /** One or two sentences on what this means for the company right now */
  summary: string;
  /** Shown as a warning call-to-action when something needs doing */
  action?: string;
}

const READ_ONLY = "The workspace is read-only: everyone can still view and export records, and admins can manage billing and settings, but no new expenses can be created. Nothing is deleted.";

/** Calendar date (YYYY-MM-DD) of a timestamp in the company's time zone. */
const dateIn = (ts: string, tz: string) => todayIn(tz, new Date(ts));

/** "in 3 days" / "tomorrow" / "today" for a non-negative day count. */
function inDays(n: number): string {
  if (n <= 0) return "today";
  if (n === 1) return "tomorrow";
  return `in ${n} days`;
}

export function explainSubscription(opts: {
  sub: SubscriptionInfo | null;
  accessState: "full" | "read_only" | "suspended";
  manualOverride: boolean;
  pastDueSince: string | null;
  graceDays: number | null;
  tz: string;
  now?: Date;
}): StatusExplanation {
  const { sub, accessState, manualOverride, pastDueSince, graceDays, tz } = opts;
  const today = todayIn(tz, opts.now ?? new Date());

  if (!sub) {
    return { label: "No plan", tone: "danger", summary: READ_ONLY, action: "Choose a plan below to restore full access." };
  }
  if (manualOverride) {
    return { label: "Managed by Sanqo", tone: "success",
      summary: "Your plan is managed by Sanqo (for example a partner or complimentary account), so you have full access without online payment." };
  }

  switch (sub.status) {
    case "trialing": {
      if (!sub.trial_ends_at) return { label: "Free trial", tone: "default", summary: "You are on a free trial with every feature." };
      const end = dateIn(sub.trial_ends_at, tz);
      const left = relativeDays(end, today);
      if (accessState !== "full" || left < 0) {
        return { label: "Trial ended", tone: "danger", summary: `Your free trial ended on ${formatDate(end)}. ${READ_ONLY}`,
          action: "Choose a plan to restore full access." };
      }
      return {
        label: left <= 0 ? "Trial ends today" : `Trial: ${left} day${left === 1 ? "" : "s"} left`,
        tone: left <= 7 ? "warning" : "default",
        summary: `Your free trial ends ${inDays(left)} (${formatDate(end)}). If no plan is chosen by then, the workspace becomes read-only — your data is kept.`,
        action: left <= 7 ? "Choose a plan to keep full access." : undefined,
      };
    }
    case "active": {
      const end = sub.current_period_end ? formatDate(dateIn(sub.current_period_end, tz)) : null;
      if (sub.cancel_at_period_end) {
        return { label: "Cancels at period end", tone: "warning",
          summary: `Your subscription has been cancelled and ends${end ? ` on ${end}` : " at the end of the current period"}. Until then you have full access; afterwards the workspace becomes read-only and your data is kept.`,
          action: "To keep your subscription, reactivate it under Manage payment details & invoices." };
      }
      return { label: "Active", tone: "success", summary: `Your subscription is active${end ? ` and renews on ${end}` : ""}.` };
    }
    case "past_due": {
      // Grace period: full access until past_due_since + grace days (platform setting).
      const graceEnd = pastDueSince && graceDays !== null ? new Date(Date.parse(pastDueSince) + graceDays * 86_400_000).toISOString() : null;
      if (accessState === "full") {
        const endDate = graceEnd ? dateIn(graceEnd, tz) : null;
        const left = endDate ? relativeDays(endDate, today) : null;
        return { label: "Payment failed", tone: "warning",
          summary: `We could not take your last payment. You keep full access during a grace period${endDate ? ` until ${formatDate(endDate)} (${inDays(Math.max(0, left ?? 0))})` : ""}; after that the workspace becomes read-only.`,
          action: "Update your payment details to avoid interruption." };
      }
      return { label: "Payment overdue", tone: "danger", summary: `Your payment is overdue and the grace period has ended. ${READ_ONLY}`,
        action: "Update your payment details to restore full access." };
    }
    case "unpaid":
      return { label: "Unpaid", tone: "danger", summary: `Payment attempts have failed. ${READ_ONLY}`, action: "Update your payment details to restore full access." };
    case "canceled":
      return { label: "Cancelled", tone: "secondary", summary: `Your subscription has ended. ${READ_ONLY}`, action: "Choose a plan to resubscribe at any time." };
    case "incomplete":
      return { label: "Payment incomplete", tone: "warning",
        summary: `Checkout was started but the first payment has not gone through yet. ${accessState === "full" ? "" : READ_ONLY}`.trim(),
        action: "Complete the payment, or update your payment details." };
    case "incomplete_expired":
      return { label: "Checkout expired", tone: "secondary", summary: `The first payment was not completed in time. ${READ_ONLY}`, action: "Choose a plan to try again." };
    case "paused":
      return { label: "Paused", tone: "secondary", summary: `Your subscription is paused. ${READ_ONLY}`, action: "Resume it under Manage payment details & invoices." };
    default:
      return { label: sub.status, tone: "secondary", summary: accessState === "full" ? "You have full access." : READ_ONLY };
  }
}

/** First day of the current month (UTC) — usage counters are per UTC calendar month (app.consume_quota). */
export function currentUsagePeriod(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

/** Current time as ISO, kept out of render for purity. */
export const nowIso = () => new Date().toISOString();
