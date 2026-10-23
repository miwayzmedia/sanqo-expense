// Language: TypeScript — end-to-end journeys for pre-spend requests and the Subscription &
// Renewal Manager through the real UI and the real Supabase stack (demo data from seed-demo):
// request → manager approval → expense from request (receipt, normal approval) → usage and
// budget commitment; subscription register → price change → calendar → notice; access rules.
import { expect, test } from "@playwright/test";
import path from "node:path";
import { demo, login, STATE } from "../helpers";

test.describe.configure({ mode: "serial" });
test.skip(({ isMobile }) => isMobile, "journeys run once on desktop");

const run = Date.now().toString(36);
const title = `Ergonomic mouse ${run}`;
let requestUrl = "";
const subName = `Project tracker ${run}`;

test("employee asks to spend; the line manager approves it", async ({ page, browser }) => {
  const d = demo();
  await login(page, d.users.tom.email, d.users.tom.password);
  await page.goto("/spending-requests/new");
  await page.getByLabel("Request title").fill(title);
  await page.getByLabel("Business justification").fill("Wrist strain from the current mouse; recommended by the workplace assessment.");
  await page.getByLabel("Estimated amount").fill("35.00");
  await page.getByLabel("Expense category").selectOption({ label: "Equipment" });
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await page.waitForURL(/\/spending-requests\/[0-9a-f-]{36}\?submitted=1/);
  await expect(page.getByText("Submitted", { exact: true }).first()).toBeVisible();
  requestUrl = page.url().split("?")[0];

  const ctx = await browser.newContext();
  const mgr = await ctx.newPage();
  await login(mgr, d.users.marcus.email, d.users.marcus.password);
  await mgr.goto("/approvals");
  await expect(mgr.getByRole("heading", { name: /Spending requests/ })).toBeVisible();
  await mgr.getByText(title).first().click();
  await mgr.waitForURL(/\/spending-requests\//);
  await mgr.getByRole("button", { name: "Approve" }).click();
  await expect(mgr.getByText("Approved", { exact: true }).first()).toBeVisible();
  await ctx.close();
});

test("the approved request becomes an expense with a receipt and normal approval", async ({ page }) => {
  const d = demo();
  await login(page, d.users.tom.email, d.users.tom.password);
  await page.goto(requestUrl);
  await expect(page.getByText("Approved amount and usage")).toBeVisible();
  await page.getByRole("button", { name: "Create expense from request" }).click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}\/edit\?from_request=1/);
  await expect(page.getByText(/Started from your approved request/)).toBeVisible();
  await expect(page.getByLabel(/Total paid/)).toHaveValue("35.00");
  await page.locator('input[type="file"][accept*="pdf"]').setInputFiles(path.join(STATE, "receipt-2.png"));
  await expect(page.getByText("receipt-2.png")).toBeVisible({ timeout: 30000 });
  await page.getByLabel("Date").fill(new Date().toISOString().slice(0, 10));
  await page.getByLabel(/I confirm these details/).check();
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}\?submitted=1/);
  await expect(page.getByText("Awaiting approval").first()).toBeVisible();
  await expect(page.getByText(/Pre-approved under/).first()).toBeVisible();
  await page.goto(requestUrl);
  await expect(page.getByText("Fully used").first()).toBeVisible();
});

test("Finance sees commitments in budgets and the company-wide request overview", async ({ page }) => {
  const d = demo();
  await login(page, d.users.fiona.email, d.users.fiona.password, d.users.fiona.totp);
  await page.goto("/budgets");
  // Each budget card (a list item) shows actual spend, pre-approved commitments and what is available.
  await expect(page.locator("li dt", { hasText: "Pre-approved (committed)" }).first()).toBeVisible();
  await expect(page.locator("li dt", { hasText: /^Available$/ }).first()).toBeVisible();
  await page.goto("/spending-requests?view=all");
  await expect(page.getByText("Reserved in budgets")).toBeVisible();
  await expect(page.locator("table").getByText(title)).toBeVisible();
});

test("Finance registers a subscription, records a price rise and gives notice", async ({ page }) => {
  const d = demo();
  await login(page, d.users.fiona.email, d.users.fiona.password, d.users.fiona.totp);
  await page.goto("/subscriptions/new");
  await page.getByLabel("Name", { exact: true }).fill(subName);
  await page.getByLabel("Supplier / vendor").fill("Trackly Ltd");
  await page.getByLabel("Amount per payment").fill("12.00");
  await page.getByLabel("Billing frequency").selectOption("monthly");
  const next = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const renew = new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10);
  await page.getByLabel("Next payment date").fill(next);
  await page.getByLabel("Renewal date").fill(renew);
  await page.getByLabel("Notice period (days)").fill("30");
  await page.getByLabel(/Payment method/).fill("Card 4242 4242 4242 4242");
  await page.getByRole("button", { name: "Add subscription" }).click();
  await expect(page.getByText(/Never enter card numbers/).first()).toBeVisible();
  await page.getByLabel(/Payment method/).fill("Company card ending 1004");
  await page.getByRole("button", { name: "Add subscription" }).click();
  await page.waitForURL(/\/subscriptions\/[0-9a-f-]{36}\?saved=1/);
  await expect(page.getByRole("heading", { name: subName })).toBeVisible();
  await expect(page.getByText("Notice deadline soon").first()).toBeVisible();

  await page.getByRole("button", { name: "Record price change" }).click();
  await page.getByLabel("New amount per payment").fill("15.00");
  await page.getByLabel("Reason").fill("Plan change");
  await page.getByRole("button", { name: "Record change" }).click();
  await expect(page.getByText("+£3.00 (+25.00%)")).toBeVisible();

  await page.getByRole("button", { name: "Notice given" }).click();
  await page.getByLabel("Takes effect on").fill(renew);
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("Pending cancellation").first()).toBeVisible();
  await expect(page.getByText(/Supplier confirmation not yet recorded/)).toBeVisible();

  await page.goto(`/subscriptions/calendar?view=agenda&month=${next.slice(0, 7)}`);
  await expect(page.getByText(subName).first()).toBeVisible();
  await page.goto("/subscriptions/insights");
  await expect(page.getByText("Possible duplicate services")).toBeVisible();
  await expect(page.getByText(/Zoom Pro \(Studio\)/).first()).toBeVisible();
});

test("employees and other companies cannot reach these records", async ({ page }) => {
  const d = demo();
  await login(page, d.users.tom.email, d.users.tom.password);
  await page.goto("/subscriptions");
  await page.waitForURL(/\/dashboard\?denied=1/);
  await expect(page.getByRole("link", { name: "Subscriptions & renewals" })).toHaveCount(0);
  await page.context().clearCookies();
  await login(page, d.users.hugo.email, d.users.hugo.password, d.users.hugo.totp);
  await page.goto(requestUrl);
  await expect(page.getByText(/doesn.t exist, or you don.t have permission/)).toBeVisible();
});
