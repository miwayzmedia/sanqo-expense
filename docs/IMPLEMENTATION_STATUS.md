# Sanqo Expense — Implementation status

Last updated: 23 October 2026. Everything below was verified on the local test stack
(PostgreSQL 16, Supabase Auth/PostgREST/Storage, Next.js production build). **Nothing has been
deployed to production yet.**

## 1. Module matrix

| # | Module | Status | Evidence |
|---|---|---|---|
| 1 | Multi-tenant foundation (organisations, memberships, roles, RLS, audit chain) | Implemented | Migrations 0001–0005; `01_tenancy_and_access.test.sql` |
| 2 | Expenses, categories, receipts, AI extraction with human confirmation, duplicate checks | Implemented | 0002, 0006; `02_expense_workflow.test.sql`; E2E journey 4 |
| 3 | Approvals (manager, threshold, multi-step, delegation), policies | Implemented | 0006, 0007; E2E journey 5 |
| 4 | Mileage, multi-currency with rate provenance | Implemented | 0007; `03_finance.test.sql`; unit `dates-and-fx` |
| 5 | Reimbursements, budgets, cost centres, reports, CSV/XLSX/PDF exports | Implemented | 0007; `03_finance.test.sql`; unit `exports` |
| 6 | Notifications (in-app + email outbox), billing (Stripe), trials, platform console | Implemented | 0008; `04_billing_and_operations.test.sql`; unit `stripe-webhook` |
| 7 | **Pre-spend requests & approvals** | **Implemented (new)** | 0011, 0013; `07_spend_requests.test.sql` (108 assertions); E2E `03-spend-and-subscriptions` |
| 8 | **Subscription & renewal manager** (the company's own suppliers) | **Implemented (new)** | 0012, 0013; `08_subscriptions.test.sql` (100 assertions); E2E `03-spend-and-subscriptions` |
| 9 | Brand colours #800020 (burgundy) and #E5C76B (gold) | Implemented | `src/app/globals.css`, icons, email templates, PDF/XLSX headers |

## 2. Pre-spend requests — what is in place

- **Lifecycle** (enforced by `app.valid_spend_request_transition` and a table trigger): Draft →
  Submitted → Pending Approval → Changes Requested / Approved / Rejected; Withdrawn; Approved →
  Partially Used → Fully Used; Approved/Partially Used → Expired (daily job).
- **Approvals** reuse the expense workflow engine: line manager by default, a Finance step above
  the configured threshold, an extra step when a budget would be exceeded, custom multi-step
  workflows (`applies_to = 'spend_request'`, needs Advanced approvals), delegation, comments,
  timeline, audit. Self-approval is blocked in the function and by a trigger.
- **Budget commitments**: on final approval one commitment is created (`unique(request_id)`,
  `on conflict do nothing`). Outstanding = approved − claimed by submitted/approved linked
  expenses, in the request currency, converted at the rate frozen at submission. Budget reports
  show Actual, Pre-approved (committed), Available and Forecast; a linked claim is never counted
  twice. Per-budget advisory locks serialise concurrent approvals against the same budget.
- **Create expense from request** pre-fills a normal expense draft that then follows the normal
  expense workflow. Multiple expenses per request are supported; tolerance and over-spend action
  (warn or block) are configurable; flags are raised for over pre-approval, after the validity
  period and coding that differs from the request.
- **Screens**: list, form, detail and timeline, edit (with quote uploads), manager queue (in
  Approvals), finance overview, commitments on the Budgets page, settings (Settings → Spending requests & renewals).

## 3. Subscription & renewal manager — what is in place

- Separate from Sanqo's own Stripe billing (different tables, permissions and routes).
- Register fields as specified; **card numbers, CVVs and expiry dates are rejected** by database
  check constraints and form validation.
- Dashboard totals per currency plus a reporting-currency total that excludes (and counts)
  anything without an exchange rate — currencies are never added without a rate.
- Renewal calendar (month and agenda views, filters, mobile layout) driven by real data
  (`vendor_subscription_calendar`, maximum 400 days per query).
- Reminders at 60/30/14/7/0 days by default, custom offsets per subscription, sent once per
  (subscription, kind, date, offset) thanks to a unique ledger; dates are computed in the
  organisation's time zone; one daily cron (Vercel Hobby compatible).
- Lifecycle Active / Trial / Pending Cancellation / Cancelled / Expired / Paused. Marking a
  subscription cancelled records the decision only — the app states clearly that the supplier
  must be told separately.
- Price history, duplicate detection with review/dismiss, rule-based renewal risk
  (`notice_passed`, `notice_soon`, `ending_soon`, `renewal_soon`, `no_owner`) — no AI.
- Expense and budget integration: approved expenses can be linked as actual payments; forecast is
  shown separately and no payments are invented.
- Screens: dashboard, register, new/edit, detail, calendar, upcoming renewals, supplier spending,
  insights (duplicates, price rises, risks).

## 4. Test matrix (results from the latest run)

| Suite | Command | Result |
|---|---|---|
| Type check | `npm run typecheck` | Pass (0 errors) |
| Lint | `npm run lint` | Pass (0 problems) |
| Unit tests (Vitest) | `npm test` | **70 passed** |
| Database tests (pgTAP-style, 8 files) | `npm run test:db` | **501 assertions passed**, 0 failing files |
| Production build | `npm run build` | Pass |
| E2E desktop (Playwright) | `npx playwright test --project=desktop` | **15 passed** (7 journeys, 3 accessibility, 5 new-module tests) |
| Accessibility on iPhone + Android viewports (axe) | `npx playwright test --project=iphone --project=android 02-` | **6 passed** |
| Visual tour | `npx tsx e2e/screenshots.ts` | "No problems found" (console errors, failed requests, horizontal overflow) |

New-module scenarios covered by the database tests include: state transitions (valid and invalid),
self-approval, delegation, finance threshold routing, budget over-run step, commitment creation,
release and consumption with no double counting, idempotent approval, concurrent approvals,
multi-currency conversion at the frozen rate, tolerance and block policy, expiry, cross-tenant
denial, module-off behaviour, read-only workspaces, card-number rejection, lifecycle rules,
anchor-based schedules (month-end), reminder idempotency and time zones, duplicate detection,
currency-aware totals, owner-only payment visibility and attachment rules.

## 5. Migrations and rollback

| File | Adds |
|---|---|
| `20261101000011_spend_requests.sql` | Spending requests, steps, decisions, comments, events, commitments; budget functions redefined to include commitments |
| `20261101000012_vendor_subscriptions.sql` | Supplier subscriptions, price changes, events, reminder ledger, duplicate reviews |
| `20261101000013_record_attachments.sql` | Quotes and contracts for the two modules (same validated upload path as receipts) |

The migrations are additive. `app.budget_committed`, `app.evaluate_budgets`, `app.select_workflow`,
`public.budget_status` and `public.upsert_workflow` are **redefined**; rolling back means restoring
those definitions from migrations 0007/0009/0010 and dropping the new tables. Take a backup before
applying and test the rollback on a copy first. Switching either module off (Settings → Features,
or plan entitlements) is the preferred "soft rollback": data is kept and actions are refused.

## 6. Known limitations

1. Two plain expenses submitted at the same instant against the same budget are not serialised
   (pre-existing behaviour; requests are serialised).
2. Approvers approve the requested amount or return/reject it; approving a lower partial amount
   is not supported.
3. The subscription forecast treats a payment within ±min(7 days, half the interval) of a due
   date as "already recorded" — a heuristic.
4. The `notifications` cron runs every 5 minutes, which needs Vercel Pro; on Hobby, change it to
   daily or use an external scheduler.
5. The Supabase CLI path (`supabase start`) was not run here (no Docker); `config.toml` was
   parse-checked only. All results above come from the Docker-free stack in `e2e/stack/`.
6. Custom request workflows require the Advanced approvals feature; without it requests use the
   default manager + finance-threshold routing.

## 7. Production readiness checklist

- [ ] Apply migrations 0001–0013 to a staging Supabase project and run `npm run test:db` against it.
- [ ] Set every environment variable in `docs/DEPLOYMENT.md` (including `CRON_SECRET`).
- [ ] Confirm the four Vercel cron jobs appear and return 200.
- [ ] Review plan entitlements for `spend_requests` and `subscriptions` in the platform console.
- [ ] Complete the manual test script in `docs/LOCAL_TESTING.md` §3C on staging.
- [ ] Configure backups and complete a restore test (`docs/OPERATIONS.md`).
- [ ] Legal and Finance review of terms, privacy notice, retention periods and reminder wording.
