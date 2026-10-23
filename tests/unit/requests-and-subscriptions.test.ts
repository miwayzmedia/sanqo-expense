// Language: TypeScript — calendar/schedule helpers and navigation for pre-spend requests and the
// Subscription & Renewal Manager (money maths and schedules are tested in SQL: supabase/tests/07, 08).
import { describe, expect, it } from "vitest";
import { isMonth, monthGrid, scheduleLabel, shiftMonth } from "@/lib/subscriptions";
import { NAV_ITEMS, canSeeNav } from "@/lib/permissions";

describe("renewal calendar grid", () => {
  it("covers whole Monday-first weeks", () => {
    const g = monthGrid("2026-10"); // 1 Oct 2026 is a Thursday, 31 Oct a Saturday
    expect(g.start).toBe("2026-09-28");
    expect(g.end).toBe("2026-11-01");
    expect(g.days.length % 7).toBe(0);
    expect(g.days).toContain("2026-10-31");
    expect(g.label).toBe("October 2026");
  });
  it("handles February in a leap year and months starting on Monday", () => {
    const g = monthGrid("2028-02"); // 1 Feb 2028 is a Tuesday; 29 days
    expect(g.days).toContain("2028-02-29");
    expect(monthGrid("2027-02").start).toBe("2027-02-01"); // 1 Feb 2027 is a Monday
  });
  it("moves between months and years", () => {
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-03", 12)).toBe("2027-03");
  });
  it("only accepts real months from the query string", () => {
    expect(isMonth("2026-10")).toBe(true);
    for (const bad of ["2026-13", "2026-1", "26-10", "2026-10-01", "<script>", null, 202610]) expect(isMonth(bad)).toBe(false);
  });
});

describe("billing schedule labels", () => {
  it("names presets and custom intervals", () => {
    expect(scheduleLabel("monthly", "month", 1)).toBe("Monthly");
    expect(scheduleLabel("semi_annual", "month", 6)).toBe("Every 6 months");
    expect(scheduleLabel("custom", "week", 2)).toBe("Every 2 weeks");
    expect(scheduleLabel("custom", "year", 1)).toBe("Every year");
  });
});

describe("navigation for the new modules", () => {
  const labels = (perms: string[], features: Record<string, boolean>) =>
    NAV_ITEMS.filter((i) => canSeeNav(i, new Set(perms), features)).map((i) => i.label);
  it("employees see Spending requests when the module is on", () => {
    expect(labels(["expenses.create_own", "spend_requests.create_own"], { spend_requests: true })).toContain("Spending requests");
    expect(labels(["expenses.create_own", "spend_requests.create_own"], { spend_requests: false })).not.toContain("Spending requests");
  });
  it("keeps Subscriptions & renewals out of employee navigation", () => {
    expect(labels(["expenses.create_own", "spend_requests.create_own"], { subscriptions: true })).not.toContain("Subscriptions & renewals");
    expect(labels(["subscriptions.view"], { subscriptions: true })).toContain("Subscriptions & renewals");
    expect(labels(["subscriptions.manage"], { subscriptions: false })).not.toContain("Subscriptions & renewals");
  });
  it("does not add anything to the four-item mobile bar", () => {
    expect(NAV_ITEMS.filter((i) => i.mobile).map((i) => i.href)).toEqual(["/dashboard", "/expenses/new", "/expenses", "/approvals"]);
  });
});
