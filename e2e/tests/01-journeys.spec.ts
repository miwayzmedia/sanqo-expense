// Language: TypeScript — end-to-end journeys through the real UI and the real Supabase stack:
// public sign-up → email confirmation → company onboarding → MFA → invite → employee
// expense with receipt upload + AI read → submission → approval → email outbox; plus
// cross-tenant denial and endpoint protections.
import { expect, test } from "@playwright/test";
import path from "node:path";
import { completeMfa, demo, firstLink, login, STATE, waitForEmail } from "../helpers";

test.describe.configure({ mode: "serial" });
test.skip(({ isMobile }) => isMobile, "journeys run once on desktop");

const run = Date.now().toString(36);
const owner = { email: `owner-${run}@e2e.test`, password: "Owner-Pass-2026x", name: "Avery Owner" };
const staff = { email: `staff-${run}@e2e.test`, password: "Staff-Pass-2026x", name: "Sam Staff" };
let expenseUrl = "";
const confirmLink = /https?:\/\/[^"'\s<>]+\/verify\?[^"'\s<>]+/;

test("public sign-up, email confirmation and onboarding create an isolated workspace", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill(owner.name);
  await page.getByLabel("Work email").fill(owner.email);
  await page.getByLabel("Password").fill(owner.password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText(/Check .* for a confirmation link/)).toBeVisible();

  const mail = await waitForEmail(owner.email, /Confirm/i);
  await page.goto(firstLink(mail, confirmLink));
  await page.waitForURL(/\/onboarding/);
  await page.getByLabel("Company name").fill(`E2E Bakery ${run}`);
  await page.getByLabel("Country").selectOption("GB");
  await page.getByRole("button", { name: "Create workspace" }).click();
  // Company Admin is a privileged role: two-step verification is enrolled before the dashboard opens.
  await page.waitForURL(/\/auth\/mfa/);
  await completeMfa(page, owner.email);
  await expect(page.getByRole("heading", { name: /^Hello, Avery/ })).toBeVisible();
  await expect(page.getByText(`E2E Bakery ${run}`).first()).toBeVisible();
});

test("company admin invites an employee who accepts with a new login", async ({ page, browser }) => {
  await login(page, owner.email, owner.password);
  await page.goto("/settings/members");
  await page.getByRole("button", { name: /Invite people/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/email/i).fill(staff.email);
  await dialog.getByLabel(/name/i).first().fill(staff.name);
  await dialog.getByRole("button", { name: /send|invite/i }).last().click();
  const link = dialog.getByLabel(/Invitation link/);
  await expect(link).toBeVisible();
  const inviteLink = (await link.inputValue()).match(/https?:\/\/\S+\/invite\/[a-f0-9]{64}/)![0];

  const ctx = await browser.newContext();
  const p2 = await ctx.newPage();
  await p2.goto(inviteLink);
  await expect(p2.getByText(/Join E2E Bakery/).first()).toBeVisible();
  await p2.getByRole("link", { name: "Create your login" }).click();
  await p2.getByLabel("Your name").fill(staff.name);
  await p2.getByLabel("Work email").fill(staff.email);
  await p2.getByLabel("Password").fill(staff.password);
  await p2.getByRole("checkbox").check();
  await p2.getByRole("button", { name: "Create account" }).click();
  const mail = await waitForEmail(staff.email, /Confirm/i);
  await p2.goto(firstLink(mail, confirmLink));
  await p2.waitForURL(/\/invite\//);
  await p2.getByRole("button", { name: /^Join E2E Bakery/ }).click();
  await p2.waitForURL(/\/dashboard/);
  await expect(p2.getByRole("heading", { name: /^Hello, Sam/ })).toBeVisible();
  await ctx.close();
});

test("employee uploads a receipt, AI fills the fields, then submits", async ({ page }) => {
  await login(page, staff.email, staff.password);
  await page.goto("/expenses/new");
  await page.getByRole("button", { name: /Receipt or invoice/ }).click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}\/edit/);
  await page.locator('input[type="file"][accept*="pdf"]').setInputFiles(path.join(STATE, "receipt-1.png"));
  await expect(page.getByText("receipt-1.png")).toBeVisible({ timeout: 30000 });
  await expect(page.getByText("Suggestions from your receipt")).toBeVisible({ timeout: 30000 });
  await expect(page.getByLabel("Merchant")).toHaveValue("Northern Office Supplies");
  await expect(page.getByLabel(/Total paid/)).toHaveValue("48.00");
  await page.getByLabel("What was it for?").fill("Printer paper and toner for the bakery office");
  await page.getByLabel("Date").fill(new Date(Date.now() - 86400000).toISOString().slice(0, 10));
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Draft saved").first()).toBeVisible();
  await page.getByLabel(/I confirm these details/).check();
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}\?submitted=1/);
  await expect(page.getByText("Awaiting approval").first()).toBeVisible();
  expenseUrl = page.url().split("?")[0];
});

test("with no line manager the expense escalates to the Company Admin, who approves it", async ({ page }) => {
  await login(page, owner.email, owner.password);
  await page.goto("/approvals");
  await expect(page.getByText(/Printer paper and toner for the bakery office/)).toBeVisible();
  await page.goto(expenseUrl);
  await expect(page.getByText(/escalated/i)).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved").first()).toBeVisible();
});

test("employee sees the decision and the email outbox delivers it", async ({ page, request }) => {
  await login(page, staff.email, staff.password);
  await page.goto("/notifications");
  await expect(page.getByText(/approved/).first()).toBeVisible();
  const cron = await request.get("/api/cron/notifications", {
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET ?? "local-e2e-cron-secret-0123456789"}` },
  });
  expect(cron.ok()).toBeTruthy();
  await waitForEmail(staff.email, /approved/i);
});

test("another company's people cannot open this company's records", async ({ page, request }) => {
  const d = demo();
  await login(page, d.users.ella.email, d.users.ella.password);
  // RLS hides the record entirely, so the page renders "not found" (status may be 200 when streamed).
  await page.goto(expenseUrl);
  await expect(page.getByText(/doesn.t exist, or you don.t have permission/)).toBeVisible();
  const doc = await request.get("/api/documents/00000000-0000-0000-0000-000000000000");
  expect([401, 404]).toContain(doc.status());
});

test("cron, webhook and API endpoints refuse unauthenticated or cross-site calls", async ({ request }) => {
  expect((await request.get("/api/cron/notifications")).status()).toBe(401);
  expect((await request.post("/api/webhooks/stripe", { data: "{}" })).status()).toBeGreaterThanOrEqual(400);
  const cross = await request.post("/api/documents/upload-url", { data: {}, headers: { Origin: "https://evil.example" } });
  expect(cross.status()).toBe(403);
  const home = await request.get("/");
  expect(home.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(home.headers()["x-content-type-options"]).toBe("nosniff");
});
