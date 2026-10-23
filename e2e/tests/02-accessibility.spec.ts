// Language: TypeScript — automated accessibility checks (axe-core, WCAG 2.1 AA rules) on key pages
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { demo, login } from "../helpers";

const pages: Record<string, string[]> = {
  public: ["/", "/login", "/signup"],
  ella: ["/dashboard", "/expenses", "/expenses/new", "/expenses/new/mileage", "/profile", "/notifications", "/spending-requests",
    "/spending-requests/new"],
  olivia: ["/approvals", "/team-expenses", "/reports", "/budgets", "/reimbursements", "/settings/members", "/settings/workflows", "/settings/billing",
    "/settings/spending", "/spending-requests?view=all", "/subscriptions", "/subscriptions/list", "/subscriptions/calendar",
    "/subscriptions/calendar?view=agenda", "/subscriptions/upcoming", "/subscriptions/suppliers", "/subscriptions/insights", "/subscriptions/new"],
};

for (const [who, paths] of Object.entries(pages)) {
  test(`no serious accessibility violations — ${who}`, async ({ page }) => {
    if (who !== "public") {
      const u = demo().users[who];
      await login(page, u.email, u.password, u.totp);
    }
    for (const p of paths) {
      await page.goto(p, { waitUntil: "networkidle" });
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(serious.map((v) => `${p}: ${v.id} — ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
    }
  });
}
