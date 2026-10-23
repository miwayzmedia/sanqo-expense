// Language: TypeScript (Node, run with tsx)
// Visual tour + smoke test: signs in as each demo persona (completing real TOTP two-step
// verification for privileged roles), opens every key page on desktop and phone viewports,
// fails on server errors / error boundaries, and saves screenshots to e2e/.state/shots.
//   npx tsx e2e/screenshots.ts   (requires the local stack, demo seed and app on :3000)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "@playwright/test";
import { Client } from "pg";
import { totp } from "../scripts/totp";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const OUT = "e2e/.state/shots";
const creds = JSON.parse(readFileSync("e2e/.state/credentials.json", "utf8")) as {
  password: string; users: Record<string, { email: string; password: string; totp?: string }>; org: string;
};
const problems: string[] = [];
const manifest: Array<{ file: string; title: string; persona: string; viewport: string }> = [];

async function ids() {
  const env = Object.fromEntries(readFileSync("e2e/.state/env", "utf8").split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
  const db = new Client({ connectionString: env.E2E_DATABASE_URL });
  await db.connect();
  const q = async (sql: string) => (await db.query(sql)).rows[0]?.id as string;
  const r = {
    returned: await q("select id from expenses where status = 'changes_requested' limit 1"),
    mileage: await q("select id from expenses where expense_type = 'mileage' limit 1"),
    pending: await q("select e.id from expenses e join approval_steps s on s.expense_id = e.id and s.status = 'open' where e.merchant_name = 'The Granary' limit 1"),
    paid: await q("select id from expenses where reimbursement_status = 'paid' and merchant_name = 'Great Western Railway' limit 1"),
    batch: await q("select id from reimbursement_batches limit 1"),
    draft: await q("select id from expenses where status = 'draft' limit 1"),
    request: await q("select id from spend_requests where reference = 'SR-000001'"),
    requestPending: await q("select id from spend_requests where status = 'submitted' limit 1"),
    adobe: await q("select id from vendor_subscriptions where name = 'Creative Cloud for Teams'"),
  };
  await db.end();
  return r;
}

async function signIn(page: Page, key: string) {
  const u = creds.users[key];
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Work email").fill(u.email);
  await page.getByLabel("Password").fill(u.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30000 });
  await page.waitForLoadState("networkidle");
  if (page.url().includes("/auth/mfa") || u.totp) {
    if (!page.url().includes("/auth/mfa")) await page.waitForURL(/\/auth\/mfa/, { timeout: 15000 });
    if (!u.totp) throw new Error(`${key} needs MFA but has no secret`);
    await page.getByLabel("6-digit code").fill(totp(u.totp));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/auth/mfa"), { timeout: 30000 });
  }
}

async function shot(page: Page, persona: string, viewport: string, path: string, title: string, name: string, extra?: (p: Page) => Promise<void>) {
  const res = await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  const status = res?.status() ?? 0;
  if (status >= 500) problems.push(`${persona} ${path}: HTTP ${status}`);
  if (extra) await extra(page);
  const body = await page.locator("body").innerText();
  if (/Something went wrong|Application error|Unhandled Runtime Error/i.test(body)) problems.push(`${persona} ${path}: error boundary shown`);
  if (/Two-step verification\n/.test(body) && path !== "/" && !path.startsWith("/profile")) problems.push(`${persona} ${path}: stuck at MFA`);
  if (/permission to open that page/i.test(body) && !path.startsWith("/dashboard")) problems.push(`${persona} ${path}: denied`);
  const file = `${viewport}-${name}.png`;
  await page.screenshot({ path: `${OUT}/${file}`, fullPage: viewport === "desktop" });
  manifest.push({ file, title, persona, viewport });
  console.log(`✓ ${viewport} ${persona} ${path}`);
}

async function session(browser: Browser, key: string, mobile: boolean, run: (page: Page) => Promise<void>) {
  const ctx = await browser.newContext(mobile
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push(`${key}: page error ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource: the server responded with a status of 40[134]/.test(m.text())) problems.push(`${key}: console ${m.text().slice(0, 200)}`); });
  if (key !== "public") await signIn(page, key);
  await run(page);
  await ctx.close();
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const id = await ids();
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH || undefined });

  await session(browser, "public", false, async (p) => {
    await shot(p, "Visitor", "desktop", "/", "Product page", "01-landing");
    await shot(p, "Visitor", "desktop", "/signup", "Start a free trial", "02-signup");
  });
  await session(browser, "olivia", false, async (p) => {
    await shot(p, "Olivia — Company Admin", "desktop", "/dashboard", "Admin home with company snapshot", "10-admin-dashboard");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings", "Company settings", "11-settings");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/members", "People and invitations", "12-members");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/workflows", "Approval workflows", "13-workflows");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/policies", "Expense policies", "14-policies");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/features", "Feature switches", "15-features");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/billing", "Plan and billing", "16-billing");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/audit", "Tamper-evident audit trail", "17-audit");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/general", "Company details and rules", "18-general");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/structure", "Departments, cost centres, projects", "19-structure");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/mileage", "Mileage rates", "19b-mileage-rates");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/currency", "Exchange rates", "19c-currency");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/data", "Data, retention and email", "19d-data");
    await shot(p, "Olivia — Company Admin", "desktop", "/settings/spending", "Spending request rules and renewal reminders", "19e-spending");
  });
  await session(browser, "ella", false, async (p) => {
    await shot(p, "Ella — Employee", "desktop", "/dashboard", "Employee home", "20-employee-dashboard");
    await shot(p, "Ella — Employee", "desktop", "/expenses", "My expenses", "21-my-expenses");
    await shot(p, "Ella — Employee", "desktop", "/expenses/new", "New expense", "22-new-expense");
    await shot(p, "Ella — Employee", "desktop", `/expenses/${id.returned}/edit`, "Fixing an expense returned for changes (foreign currency)", "23-edit-returned");
    await shot(p, "Ella — Employee", "desktop", `/expenses/${id.mileage}`, "Mileage claim with calculation evidence", "24-mileage");
    await shot(p, "Ella — Employee", "desktop", `/expenses/${id.paid}`, "Reimbursed expense with full trail", "25-reimbursed");
    await shot(p, "Ella — Employee", "desktop", "/expenses/new/mileage", "New mileage claim", "26-new-mileage");
    await shot(p, "Ella — Employee", "desktop", "/spending-requests", "My spending requests", "27-spending-requests");
    await shot(p, "Ella — Employee", "desktop", "/spending-requests/new", "Ask to spend (new request)", "28-new-request");
    await shot(p, "Ella — Employee", "desktop", `/spending-requests/${id.request}`, "Approved request: usage, commitment and timeline", "29-request");
  });
  await session(browser, "marcus", false, async (p) => {
    await shot(p, "Marcus — Manager", "desktop", "/approvals", "Approval queue", "30-approvals");
    await shot(p, "Marcus — Manager", "desktop", `/expenses/${id.pending}`, "Reviewing an expense with policy checks", "31-review");
    await shot(p, "Marcus — Manager", "desktop", "/team-expenses", "Team expenses", "32-team");
    await shot(p, "Marcus — Manager", "desktop", `/spending-requests/${id.requestPending}`, "Deciding on a spending request", "33-request-decision");
  });
  await session(browser, "fiona", false, async (p) => {
    await shot(p, "Fiona — Finance Admin", "desktop", "/reimbursements", "Reimbursement queue", "40-reimbursements");
    await shot(p, "Fiona — Finance Admin", "desktop", `/reimbursements/${id.batch}`, "Payment batch recorded as paid", "41-batch");
    await shot(p, "Fiona — Finance Admin", "desktop", "/budgets", "Budgets vs actual", "42-budgets");
    await shot(p, "Fiona — Finance Admin", "desktop", "/reports", "Reports and exports", "43-reports");
    await shot(p, "Fiona — Finance Admin", "desktop", "/spending-requests?view=all", "Spending requests: Finance overview", "44-requests-all");
    await shot(p, "Fiona — Finance Admin", "desktop", "/subscriptions", "Subscriptions dashboard", "45-subscriptions");
    await shot(p, "Fiona — Finance Admin", "desktop", "/subscriptions/list", "Subscription register", "46-subscription-list");
    await shot(p, "Fiona — Finance Admin", "desktop", `/subscriptions/${id.adobe}`, "Subscription detail with price history", "47-subscription");
    await shot(p, "Fiona — Finance Admin", "desktop", "/subscriptions/calendar", "Renewal calendar", "48-calendar");
    await shot(p, "Fiona — Finance Admin", "desktop", "/subscriptions/upcoming", "Upcoming renewals and notice deadlines", "49-upcoming");
    await shot(p, "Fiona — Finance Admin", "desktop", "/subscriptions/insights", "Insights: duplicates, risk and price changes", "49b-insights");
    await shot(p, "Fiona — Finance Admin", "desktop", "/subscriptions/suppliers", "Supplier spending analysis", "49c-suppliers");
    await shot(p, "Fiona — Finance Admin", "desktop", "/subscriptions/new", "Add a subscription", "49d-new-subscription");
  });
  await session(browser, "platform", false, async (p) => {
    await shot(p, "Sanqo Platform Admin", "desktop", "/platform", "Platform overview", "50-platform");
    await shot(p, "Sanqo Platform Admin", "desktop", "/platform/organisations", "Tenants", "51-tenants");
    await shot(p, "Sanqo Platform Admin", "desktop", `/platform/organisations/${creds.org}`, "Tenant plan, status and entitlements", "52-tenant");
    await shot(p, "Sanqo Platform Admin", "desktop", "/platform/plans", "Plans", "53-plans");
  });
  await session(browser, "ella", true, async (p) => {
    await shot(p, "Ella — Employee", "mobile", "/dashboard", "Phone: home", "60-m-dashboard");
    await shot(p, "Ella — Employee", "mobile", `/expenses/${id.returned}/edit`, "Phone: edit expense", "61-m-edit");
    await shot(p, "Ella — Employee", "mobile", "/expenses", "Phone: my expenses", "62-m-expenses");
    await shot(p, "Ella — Employee", "mobile", `/spending-requests/${id.request}`, "Phone: spending request", "62b-m-request");
  });
  await session(browser, "marcus", true, async (p) => {
    await shot(p, "Marcus — Manager", "mobile", "/approvals", "Phone: approvals", "63-m-approvals");
    await shot(p, "Marcus — Manager", "mobile", `/expenses/${id.pending}`, "Phone: review", "64-m-review");
  });
  await session(browser, "fiona", true, async (p) => {
    await shot(p, "Fiona — Finance Admin", "mobile", "/subscriptions/calendar", "Phone: renewal calendar (agenda)", "65-m-calendar");
    await shot(p, "Fiona — Finance Admin", "mobile", "/subscriptions", "Phone: subscriptions dashboard", "66-m-subscriptions");
  });
  await browser.close();
  writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 2));
  if (problems.length) { console.log("PROBLEMS:\n" + [...new Set(problems)].join("\n")); process.exitCode = 1; }
  else console.log("No problems found.");
}

main().catch((e) => { console.error(e); process.exit(1); });
