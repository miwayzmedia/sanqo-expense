// Language: TypeScript (Node, run with tsx)
// DEMO/DEV ONLY — never run against production. Builds two fictional companies through the real
// API (Auth, PostgREST RPCs, Storage) exactly as users would, including MFA for privileged users.
// Writes logins and TOTP secrets to e2e/.state/credentials.json (git-ignored).
//   npx tsx --env-file=e2e/.state/env scripts/seed-demo.ts
import { writeFileSync, mkdirSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import sharp from "sharp";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { totp } from "./totp";

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const SERVICE = process.env.SUPABASE_SECRET_KEY!;
if (!URL_ || !ANON || !SERVICE) throw new Error("Missing Supabase env");
if (process.env.APP_ENV === "production") throw new Error("Refusing to seed a production environment");

const admin = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const PASSWORD = "Demo-Password-2026";
const creds: Record<string, { email: string; password: string; totp?: string }> = {};

async function rpc<T = unknown>(c: SupabaseClient, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await c.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function user(key: string, name: string, mfa = false): Promise<SupabaseClient> {
  const email = `${key}@demo.sanqo.test`;
  const { error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, user_metadata: { full_name: name } });
  if (error && !/already/i.test(error.message)) throw error;
  const c = createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: e2 } = await c.auth.signInWithPassword({ email, password: PASSWORD });
  if (e2) throw e2;
  creds[key] = { email, password: PASSWORD };
  if (mfa) {
    const { data: f, error: e3 } = await c.auth.mfa.enroll({ factorType: "totp", friendlyName: "demo" });
    if (e3 || !f) throw e3 ?? new Error("enroll failed");
    const secret = f.totp.secret;
    creds[key].totp = secret;
    const { error: e4 } = await c.auth.mfa.challengeAndVerify({ factorId: f.id, code: totp(secret) });
    if (e4) throw e4;
  }
  return c;
}

async function receiptPng(lines: string[]): Promise<Buffer> {
  const text = lines.map((l, i) => `<text x="40" y="${90 + i * 46}" font-size="${i === 0 ? 34 : 22}" font-family="monospace">${l.replace(/&/g, "&amp;")}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="${160 + lines.length * 46}"><rect width="100%" height="100%" fill="#fff"/>${text}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function attach(actorId: string, org: string, expenseId: string, png: Buffer) {
  const path = `${org}/${expenseId}/${randomUUID()}.png`;
  const { error } = await admin.storage.from("receipts").upload(path, png, { contentType: "image/png" });
  if (error) throw error;
  await rpc(admin, "register_document", { p_actor: actorId, p_org: org, p_expense_id: expenseId, p_storage_path: path,
    p_filename: "receipt.png", p_mime: "image/png", p_size: png.length, p_sha256: createHash("sha256").update(png).digest("hex"),
    p_page_count: null, p_kind: "receipt" });
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

async function main() {
  // Platform reference rates (as the daily ECB job would import them)
  for (const d of [1, 3, 6, 10, 20, 35]) {
    await rpc(admin, "import_reference_rates", { p_base: "EUR", p_rate_date: daysAgo(d), p_source: "ECB",
      p_rates: { GBP: 0.8571, USD: 1.0832, JPY: 162.4, CHF: 0.9461, SEK: 11.52, NOK: 11.71, DKK: 7.4605, PLN: 4.312, AUD: 1.6512 } });
  }

  // Sanqo platform administrator (bootstrap = what scripts/bootstrap-platform-admin.ts does in production)
  await user("platform", "Sam Sanqo (Platform)", true);
  await rpc(admin, "bootstrap_platform_admin", { p_email: "platform@demo.sanqo.test" });

  // Company 1: Northwind Studio (GBP) — owner signs up and onboards like a customer
  const olivia = await user("olivia", "Olivia Owens", false);
  const org = await rpc<string>(olivia, "register_organisation", { p_name: "Northwind Studio", p_industry: "Creative & media",
    p_country: "GB", p_base_currency: "GBP", p_timezone: "Europe/London" });
  // Admin roles need MFA: enrol now so the session is aal2.
  const { data: f } = await olivia.auth.mfa.enroll({ factorType: "totp", friendlyName: "demo" });
  creds.olivia.totp = f!.totp.secret;
  await olivia.auth.mfa.challengeAndVerify({ factorId: f!.id, code: totp(f!.totp.secret) });

  const ids: Record<string, string> = { olivia: (await olivia.auth.getUser()).data.user!.id };
  async function invite(key: string, name: string, roles: string[], manager?: string, mfa = false) {
    const inv = await rpc<{ token: string }>(olivia, "create_invitation", { p_email: `${key}@demo.sanqo.test`, p_full_name: name,
      p_role_codes: roles, p_department_id: null, p_manager_user_id: manager ? ids[manager] : null });
    const c = await user(key, name, mfa);
    await rpc(c, "accept_invitation", { p_token: inv.token });
    ids[key] = (await c.auth.getUser()).data.user!.id;
    return c;
  }
  const fiona = await invite("fiona", "Fiona Fairfax", ["finance_admin"], undefined, true);
  const marcus = await invite("marcus", "Marcus Reid", ["approver"]);
  const ella = await invite("ella", "Ella Brooks", ["employee"], "marcus");
  const tom = await invite("tom", "Tom Okafor", ["employee"], "marcus");
  const priya = await invite("priya", "Priya Shah", ["approver"], "olivia");
  await invite("nina", "Nina Petrov", ["employee"], "priya");

  // Structure, budgets, policies, workflow
  const dDesign = await rpc<string>(olivia, "upsert_department", { p_id: null, p_name: "Design", p_is_active: true });
  const dClient = await rpc<string>(olivia, "upsert_department", { p_id: null, p_name: "Client services", p_is_active: true });
  const ccStudio = await rpc<string>(olivia, "upsert_cost_centre", { p_id: null, p_code: "STU", p_name: "Studio", p_owner_user_id: ids.marcus, p_is_active: true });
  const ccSales = await rpc<string>(olivia, "upsert_cost_centre", { p_id: null, p_code: "BD", p_name: "Business development", p_owner_user_id: ids.priya, p_is_active: true });
  const pAtlas = await rpc<string>(olivia, "upsert_project", { p_id: null, p: { code: "ATL-01", name: "Atlas rebrand", client_name: "Atlas Partners", cost_centre_id: ccStudio, is_billable: true } });
  await rpc(olivia, "upsert_project", { p_id: null, p: { code: "INT", name: "Internal", is_billable: false } });
  for (const [u, dep, cc] of [["ella", dDesign, ccStudio], ["tom", dDesign, ccStudio], ["marcus", dDesign, ccStudio], ["priya", dClient, ccSales], ["nina", dClient, ccSales]] as const) {
    await rpc(olivia, "update_member", { p_user_id: ids[u], p_data: { department_id: dep, cost_centre_id: cc, job_title: u === "marcus" ? "Studio lead" : u === "priya" ? "Client director" : "Designer" } });
  }
  const cats = Object.fromEntries(((await olivia.from("expense_categories").select("id, name")).data ?? []).map((c: { id: string; name: string }) => [c.name, c.id]));
  await rpc(olivia, "upsert_policy", { p_id: null, p: { name: "Meals cap", rule_type: "max_amount", category_id: cats["Meals & subsistence"], threshold_minor: 6000, severity: "warn" } });
  await rpc(olivia, "upsert_policy", { p_id: null, p: { name: "Entertainment needs a reason", rule_type: "justification_required_over", category_id: cats["Client entertainment"], threshold_minor: 0, severity: "block" } });
  await rpc(olivia, "upsert_policy", { p_id: null, p: { name: "Submit within 60 days", rule_type: "max_age_days", threshold_days: 60, severity: "block" } });
  await rpc(olivia, "upsert_workflow", { p_id: null, p: { name: "Over £500", priority: 10, min_amount_minor: 50000, steps: [
    { name: "Line manager", approver_type: "manager" }, { name: "Finance", approver_type: "role", role_code: "finance_admin" }] } });
  const monthStart = new Date(); monthStart.setDate(1);
  const ms = monthStart.toISOString().slice(0, 10);
  const me = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).toISOString().slice(0, 10);
  await rpc(fiona, "upsert_budget", { p_id: null, p: { name: "Studio — this month", scope_type: "cost_centre", scope_id: ccStudio, period_start: ms, period_end: me, amount_minor: 120000, alert_threshold_pct: 75, over_budget_action: "extra_approval", owner_user_id: ids.marcus } });
  await rpc(fiona, "upsert_budget", { p_id: null, p: { name: "Atlas rebrand project", scope_type: "project", scope_id: pAtlas, period_start: daysAgo(60), period_end: daysAgo(-60), amount_minor: 250000, alert_threshold_pct: 80, over_budget_action: "warn" } });
  await rpc(fiona, "upsert_budget", { p_id: null, p: { name: "Company travel", scope_type: "category", scope_id: cats["Travel"], period_start: ms, period_end: me, amount_minor: 300000, alert_threshold_pct: 80, over_budget_action: "warn" } });

  // Expenses
  type E = { who: SupabaseClient; key: string; data: Record<string, unknown>; receipt?: string[]; submit?: boolean };
  async function expense(e: E): Promise<string> {
    const id = await rpc<string>(e.who, "save_expense_draft", { p_expense_id: null, p_data: e.data });
    if (e.receipt) await attach(ids[e.key], org, id, await receiptPng(e.receipt));
    if (e.submit) await rpc(e.who, "submit_expense", { p_expense_id: id, p_confirmed: true });
    return id;
  }
  const e1 = await expense({ who: ella, key: "ella", submit: true, receipt: ["GREAT WESTERN RAIL", `${daysAgo(12)}  Ticket 88213`, "London - Bristol rtn", "TOTAL  GBP 96.40"],
    data: { description: "Train to Bristol for the Atlas brand workshop", category_id: cats.Travel, merchant_name: "Great Western Railway", receipt_number: "88213", expense_date: daysAgo(12), amount_minor: 9640, project_id: pAtlas, is_billable: true } });
  const e2 = await expense({ who: tom, key: "tom", submit: true, receipt: ["NORTHERN OFFICE SUPPLIES", `${daysAgo(9)}  R-55021`, "Printer paper & toner", "VAT 20%   9.00", "TOTAL  54.00"],
    data: { description: "Printer paper and toner for the studio", category_id: cats["Office supplies"], merchant_name: "Northern Office Supplies", receipt_number: "R-55021", expense_date: daysAgo(9), amount_minor: 5400, tax_minor: 900 } });
  const e3 = await expense({ who: ella, key: "ella", submit: true, receipt: ["HOTEL DU NORD PARIS", `${daysAgo(6)}  Folio 4471`, "1 night", "TOTAL  EUR 184.00"],
    data: { description: "Hotel in Paris for the client pitch", category_id: cats.Accommodation, merchant_name: "Hôtel du Nord", receipt_number: "4471", expense_date: daysAgo(6), currency: "EUR", amount_minor: 18400, project_id: pAtlas, is_billable: true } });
  await expense({ who: tom, key: "tom", submit: true, receipt: ["THE GRANARY", `${daysAgo(4)}  Table 12`, "Dinner x4", "TOTAL  86.50"],
    data: { description: "Team dinner after the Atlas launch", category_id: cats["Meals & subsistence"], merchant_name: "The Granary", expense_date: daysAgo(4), amount_minor: 8650, justification: "Celebration for delivering the launch on time" } });
  const rate = ((await ella.from("mileage_rates").select("id").eq("vehicle_type", "car").single()).data as { id: string }).id;
  const e5 = await expense({ who: ella, key: "ella", submit: true, data: { expense_type: "mileage", description: "Client visit to Atlas Partners, Leeds", expense_date: daysAgo(3),
    mileage: { from_place: "Northwind Studio, Manchester", to_place: "Atlas Partners, Leeds", distance: 44, is_round_trip: true, rate_id: rate } } });
  await expense({ who: priya, key: "priya", submit: true, receipt: ["APPLE STORE", `${daysAgo(2)}  W99812`, "MacBook Air 15", "TOTAL  1,399.00"],
    data: { description: "Laptop for new designer starting Monday", category_id: cats.Equipment, merchant_name: "Apple", receipt_number: "W99812", expense_date: daysAgo(2), amount_minor: 139900, paid_with: "company_card" } });
  await expense({ who: tom, key: "tom", data: { description: "Font licence", category_id: cats["Software & subscriptions"], merchant_name: "Monotype", expense_date: daysAgo(1), amount_minor: 4900 } });
  await expense({ who: ella, key: "ella", submit: true, receipt: ["UBER", `${daysAgo(1)}`, "Trip to Atlas office", "TOTAL  18.20"],
    data: { description: "Taxi to Atlas office with presentation kit", category_id: cats.Travel, merchant_name: "Uber", expense_date: daysAgo(1), amount_minor: 1820, project_id: pAtlas } });

  // Decisions: approve a few, return one, then pay a batch
  await rpc(marcus, "decide_expense", { p_expense_id: e1, p_decision: "approved", p_comment: "Thanks Ella" });
  await rpc(marcus, "decide_expense", { p_expense_id: e2, p_decision: "approved", p_comment: null });
  await rpc(marcus, "decide_expense", { p_expense_id: e5, p_decision: "approved", p_comment: null });
  await rpc(marcus, "decide_expense", { p_expense_id: e3, p_decision: "changes_requested", p_comment: "Please add the city tax line from the folio." });
  await rpc(tom, "add_expense_comment", { p_expense_id: e2, p_body: "Toner was on offer, bought two." });
  const batch = await rpc<string>(fiona, "create_reimbursement_batch", { p_expense_ids: [e1, e2], p_notes: "Weekly reimbursements" });
  await rpc(fiona, "mark_batch_paid", { p_batch_id: batch, p_paid_on: daysAgo(0), p_method: "Faster Payments", p_reference: "FP-2210-001" });

  // Pre-spend requests: approved and partly claimed, awaiting approval, and a draft.
  async function approveRequest(id: string) {
    for (const approver of [marcus, fiona, olivia]) {
      const { data } = await approver.from("spend_requests").select("status").eq("id", id).maybeSingle();
      const status = (data as { status: string } | null)?.status;
      if (!status || !["submitted", "pending_approval"].includes(status)) return;
      const { error } = await approver.rpc("decide_spend_request", { p_id: id, p_decision: "approved", p_comment: "Approved — go ahead" });
      if (error && !/not an approver|already decided/i.test(error.message)) throw new Error(`decide_spend_request: ${error.message}`);
    }
  }
  const sr1 = await rpc<string>(ella, "save_spend_request", { p_id: null, p: { title: "Drawing tablet for the Atlas illustrations",
    justification: "The Atlas rebrand needs about 40 custom illustrations; the studio tablet is shared and booked solid.", amount_minor: 42000,
    category_id: cats.Equipment, expected_date: daysAgo(0), merchant_name: "Wacom", priority: "high", project_id: pAtlas } });
  await rpc(ella, "submit_spend_request", { p_id: sr1 });
  await approveRequest(sr1);
  const claim = await rpc<string>(ella, "create_expense_from_request", { p_id: sr1 });
  await rpc(ella, "save_expense_draft", { p_expense_id: claim, p_data: { description: "Wacom Intuos Pro (Atlas illustrations)", category_id: cats.Equipment,
    merchant_name: "Wacom", expense_date: daysAgo(0), amount_minor: 38999, project_id: pAtlas, is_billable: true } });
  await attach(ids.ella, org, claim, await receiptPng(["WACOM STORE", `${daysAgo(0)}  Order 77120`, "Intuos Pro M", "TOTAL  389.99"]));
  await rpc(ella, "submit_expense", { p_expense_id: claim, p_confirmed: true });
  const sr2 = await rpc<string>(tom, "save_spend_request", { p_id: null, p: { title: "Ticket for Design Matters London",
    justification: "Two-day conference with talks from three of our target clients; I will share notes with the studio.", amount_minor: 59500,
    category_id: cats["Training & development"], expected_date: daysAgo(-21), merchant_name: "Design Matters", priority: "normal" } });
  await rpc(tom, "submit_spend_request", { p_id: sr2 });
  await rpc(tom, "save_spend_request", { p_id: null, p: { title: "Standing desk", justification: "", amount_minor: 45000,
    category_id: cats.Equipment, expected_date: daysAgo(-30), priority: "low" } });

  // Subscriptions & renewals (the company's own supplier subscriptions).
  type S = Record<string, unknown>;
  const sub = (p: S) => rpc<string>(fiona, "upsert_vendor_subscription", { p_id: null, p });
  const adobe = await sub({ name: "Creative Cloud for Teams", supplier_name: "Adobe", category_id: cats["Software & subscriptions"], currency: "GBP",
    amount_minor: 22497, billing_frequency: "monthly", start_date: daysAgo(400), next_payment_date: daysAgo(-6), renewal_date: daysAgo(-45),
    renewal_term_months: 12, notice_period_days: 30, auto_renew: true, owner_user_id: ids.marcus, department_id: dDesign, cost_centre_id: ccStudio,
    payment_method_note: "Company Amex ending 1004", reminder_days: [] });
  await rpc(fiona, "record_vendor_price_change", { p_id: adobe, p_amount_minor: 24597, p_currency: "GBP", p_effective_date: daysAgo(10), p_reason: "Annual uplift and one extra seat" });
  await sub({ name: "Figma Organization", supplier_name: "Figma", category_id: cats["Software & subscriptions"], currency: "USD", amount_minor: 540000,
    billing_frequency: "annual", start_date: daysAgo(300), next_payment_date: daysAgo(-65), renewal_date: daysAgo(-65), notice_period_days: 30,
    auto_renew: true, owner_user_id: ids.marcus, reminder_days: [] });
  await sub({ name: "Microsoft 365 Business Standard", supplier_name: "Microsoft", category_id: cats["Software & subscriptions"], currency: "GBP",
    amount_minor: 16800, billing_frequency: "monthly", start_date: daysAgo(700), next_payment_date: daysAgo(-12), renewal_date: daysAgo(-160),
    notice_period_days: 0, auto_renew: true, owner_user_id: ids.olivia, payment_method_note: "Direct debit", reminder_days: [] });
  await sub({ name: "Zoom Pro (Studio)", supplier_name: "Zoom Video Communications", category_id: cats["Software & subscriptions"], currency: "GBP",
    amount_minor: 1399, billing_frequency: "monthly", start_date: daysAgo(200), next_payment_date: daysAgo(-3), owner_user_id: ids.marcus, reminder_days: [] });
  await sub({ name: "Zoom Pro (Client services)", supplier_name: "Zoom Video Communications", category_id: cats["Software & subscriptions"], currency: "GBP",
    amount_minor: 1399, billing_frequency: "monthly", start_date: daysAgo(90), next_payment_date: daysAgo(-17), owner_user_id: ids.priya, reminder_days: [] });
  await sub({ name: "Professional indemnity insurance", supplier_name: "Hiscox", category_id: cats.Other, currency: "GBP", amount_minor: 124000,
    billing_frequency: "annual", start_date: daysAgo(345), next_payment_date: daysAgo(-20), renewal_date: daysAgo(-20), notice_period_days: 14,
    auto_renew: true, owner_user_id: ids.olivia, reminder_days: [] });
  await sub({ name: "Office cleaning contract", supplier_name: "BrightClean Ltd", category_id: cats.Other, currency: "GBP", amount_minor: 32000,
    billing_frequency: "monthly", start_date: daysAgo(330), next_payment_date: daysAgo(-8), contract_end_date: daysAgo(-35), auto_renew: false,
    owner_user_id: ids.olivia, reminder_days: [] });
  const stock = await sub({ name: "Stock photo library", supplier_name: "Shutterstock", category_id: cats["Software & subscriptions"], currency: "GBP",
    amount_minor: 4900, billing_frequency: "monthly", start_date: daysAgo(500), next_payment_date: daysAgo(-9), reminder_days: [] });
  await rpc(fiona, "set_vendor_subscription_status", { p_id: stock, p_status: "pending_cancellation",
    p: { effective_date: daysAgo(-9), notice_date: daysAgo(2), supplier_confirmed: true, supplier_reference: "SS-CX-20441", reason: "Using Adobe Stock instead" } });
  await rpc(admin, "process_vendor_subscriptions");
  await rpc(admin, "process_spend_requests");

  // Company 2: Harbour Logistics (EUR) — Marcus is also a member there (multi-company user)
  const hugo = await user("hugo", "Hugo Lambert", false);
  const org2 = await rpc<string>(hugo, "register_organisation", { p_name: "Harbour Logistics", p_industry: "Logistics & transport",
    p_country: "IE", p_base_currency: "EUR", p_timezone: "Europe/Dublin" });
  const { data: f2 } = await hugo.auth.mfa.enroll({ factorType: "totp", friendlyName: "demo" });
  creds.hugo.totp = f2!.totp.secret;
  await hugo.auth.mfa.challengeAndVerify({ factorId: f2!.id, code: totp(f2!.totp.secret) });
  const inv2 = await rpc<{ token: string }>(hugo, "create_invitation", { p_email: "marcus@demo.sanqo.test", p_full_name: "Marcus Reid", p_role_codes: ["employee"], p_department_id: null, p_manager_user_id: null });
  await rpc(marcus, "accept_invitation", { p_token: inv2.token });
  await rpc(marcus, "switch_organisation", { p_org: org });
  void org2;

  mkdirSync("e2e/.state", { recursive: true });
  writeFileSync("e2e/.state/credentials.json", JSON.stringify({ password: PASSWORD, users: creds, org, org2 }, null, 2));
  console.log("Demo data ready:", Object.keys(creds).join(", "));
}

main().catch((e) => { console.error(e); process.exit(1); });
