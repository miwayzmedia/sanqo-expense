# Sanqo Expense — Implementation plan and architecture decisions

Status: living document. Last updated 22/10/2026.

## 0. Starting point (audit summary)

The supplied ZIP contained two folders:

| Folder | What it actually is |
|---|---|
| `sanqo-expense-starter/` | 26 lines of UI: a static marketing page. No auth, DB, API or tests. |
| `sanqo-expense/` | "NTS Flow" — a working **single-company** expense app built for NTS Group, with a partial Sanqo rebrand. Next.js 16.4.2 / React 19.3 / Supabase. 9 migrations, SQL tests, 93 unit tests, Playwright E2E harness, docs. |

Baseline checks run on `sanqo-expense/` before any change (22/10/2026, this environment):
typecheck ✅, lint ✅, 93/93 unit tests ✅, all SQL suites ✅ (PostgreSQL 16 + shim), `next build` ✅.

**Why NTS Flow cannot simply be extended:** `user_profiles.id = auth.users.id` with a single
`organisation_id`, so one login = one company. Every RLS policy and function keys off that. The role
model is NTS-specific (Head Office, Area Manager, regions/sites, exactly one Super Admin), there is no
feature control, billing, platform admin, multi-currency, mileage, budgets, multi-step workflow,
delegation or reimbursement batching, and provisioning seeds construction categories.

**Decision D1 — new migration baseline.** Sanqo Expense is a new product on a new Supabase project
(no production data to migrate). The NTS Flow migrations move to `supabase/legacy-nts-flow/` (kept for
reference, never applied) and a new multi-tenant baseline replaces them. Proven NTS Flow patterns are
kept deliberately: SECURITY DEFINER write functions as the only write path, read-only RLS for users,
integer minor units, append-only ledgers, immutable audit, server-validated uploads, Zod-validated AI.

## 1. Tenancy and identity

- `profiles` — one per auth user (global person: name, email, `active_organisation_id`).
- `memberships` — (organisation, user) with status, job title, department, manager, cost centre.
  A person may belong to many organisations; each membership is independent.
- `member_roles` — roles held *within one organisation*.

**D2 — active organisation is server-side state.** `switch_organisation(org)` stores
`profiles.active_organisation_id` after proving an *active* membership. `app.current_org()` re-checks the
membership on every call (suspended/removed members lose access immediately) and falls back to the
earliest active membership. No browser-supplied organisation ID is ever used for authorisation; IDs in
requests are only ever looked up *inside* `current_org()`.
Trade-off: the active company is per user, not per tab. A stale tab gets "not found", never another
tenant's data.

**D3 — RLS everywhere.** Every tenant table has `organisation_id`, composite foreign keys
`(id, organisation_id)` so a row can never reference another tenant's row, and SELECT policies scoped to
`app.current_org()`. `authenticated` has no INSERT/UPDATE/DELETE grants on any table.

## 2. Authorisation

- Permission codes (`permissions`) are granted to roles; system roles: **Company Admin** (Company Super
  Admin), **Finance Admin**, **Approver**, **Auditor** (read-only), **Employee**. Custom roles per company
  (optional module `custom_roles`).
- Privileged roles require MFA (aal2) when the company setting requires it (default on).
- `app.has_permission(code)` = active membership in current org AND a role grants the code AND MFA
  satisfied. Every write function calls `app.require_permission()`.
- **Platform Super Admin** (`platform_admins`) is a separate boundary: always requires aal2, can only call
  `platform_*` functions, which return tenant *metadata* (names, plan, status, counts) — never expenses,
  receipts or amounts. Every platform action is written to `platform_audit_events` and mirrored into the
  tenant's own audit log so the company can see what Sanqo changed.

## 3. Feature control hierarchy (server-enforced)

`effective(feature) = core OR (platform_enabled AND entitled AND tenant_enabled)` and the caller's role
must hold the permission for the action.

- `features` — catalogue. `is_core` features (expenses, receipts, approvals, audit, security, tenant
  isolation, in-app notifications, CSV export) are never toggleable.
- `platform_enabled` — global kill-switch, Platform Super Admin only.
- Entitlement — from the subscription's plan (`plan_features`), overridden per company by
  `organisation_entitlements` (grant/deny, optional expiry, reason).
- `organisation_feature_settings` — Company Admin preference, only for entitled, non-core features.
- Write functions call `app.require_feature(code)`. Reads are NOT feature-gated, so historical records
  stay visible (read-only) after a module is switched off. Per-module behaviour is in §8.

Optional modules: `ai_receipt_scanning`, `advanced_approvals` (multi-step + delegations),
`expense_policies`, `mileage`, `multi_currency`, `reimbursements`, `budgets`, `projects`,
`advanced_reports` (XLSX/PDF/evidence packs), `email_notifications`, `custom_roles`.

## 4. Subscription lifecycle

`trialing → active → past_due (grace) → canceled`, plus `incomplete` and `suspended` (platform).
`app.org_access_state()` → `full` | `read_only` | `suspended`:
- trial expired with no paid subscription, past_due beyond grace, or canceled → **read_only** (view,
  export, billing and settings only; no new expenses). Data is retained.
- platform suspension → **suspended** (sign-in shows an explanation; no tenant data access).
Every write function calls `app.require_writable()`. Stripe is the source of truth for paid state;
webhooks are verified (signature + timestamp tolerance) and idempotent (`stripe_events` primary key on
event id; processing is transactional; replays are no-ops).

## 5. Money, currency and time

- All amounts are `bigint` minor units of the stated currency. `currencies.minor_units` handles JPY (0),
  KWD/BHD (3). No floats anywhere in calculations.
- Every expense stores: original currency + amount, `base_currency`, `fx_rate` (base units per 1 unit
  of original, `numeric(24,12)`), `fx_rate_date`, `fx_source`, `fx_rate_id`, and `base_amount_minor`.
  Conversion is computed in PostgreSQL only: `round(amount × rate × 10^(base_exp − orig_exp))`
  (PostgreSQL `round(numeric)` = half away from zero). Base amounts are frozen at submission so reports
  never change when new rates arrive.
- Rates: company-entered rates first, then global ECB reference rates (cron), direct, inverse or via EUR
  cross. Employee-entered rates are allowed only if the company allows it and are flagged to approvers.
- Dates of expenses are calendar `date`s; timestamps are `timestamptz`; each company has an IANA
  `timezone` used for "today", deadlines and financial year boundaries.

## 6. Expense lifecycle

Statuses: `draft → submitted → approved | rejected | changes_requested(→ submitted)`, `draft →
archived`, `submitted → draft` (withdraw before any decision). Reimbursement status is separate:
`not_applicable` (company-paid) | `unpaid` | `scheduled` (in a batch) | `paid` (manually confirmed with a
payment reference — Sanqo never claims money moved without a banking integration).

Approval routing: on submission the highest-priority matching workflow (amount/category/department/
type) is copied into per-expense step instances. Step approver types: `manager`, `role`, `user`,
`cost_centre_owner`. Eligible approvers are resolved when the step opens; the submitter is never
eligible; empty steps escalate to Company/Finance Admins. Active delegations let a delegate act "on
behalf of" an eligible approver (recorded). Any rejection is final for that round; "changes requested"
returns the expense to the employee; resubmission starts a new round. With `advanced_approvals`
disabled, a single-step "any approver" workflow is used.

Policies (`expense_policies` module): per-category or global rules — max per expense, receipt required
over an amount, submission age limit, justification required. Each rule is `warn` or `block`. Results
are stored on the expense (`policy_flags`) and shown to approvers. Budgets (`budgets` module) can warn,
block, or add a Finance approval step when a submission would exceed a budget; threshold alerts fire
once per budget/threshold.

## 7. Platform services

- Distributed rate limiting: PostgreSQL-backed fixed-window counters (`app.rate_limit_hit`) shared by
  all app instances; called with the service role from route handlers and server actions.
- Notifications: in-app rows + an email outbox (`notification_deliveries`) processed by a cron
  endpoint with `FOR UPDATE SKIP LOCKED`, exponential backoff, max attempts → `dead`.
- AI extraction: server-side only, per-plan monthly quota (`usage_counters`), Zod-validated, results are
  suggestions the employee must confirm. Duplicate checks: same file hash, same merchant + receipt
  number, same merchant/date/amount (configurable date window).
- Audit: append-only, tamper-evident hash chain per organisation (`prev_hash`/`row_hash`).

## 8. Disabled-module behaviour

| Module | When disabled |
|---|---|
| ai_receipt_scanning | Upload still works; "Read receipt" hidden and API refuses. |
| advanced_approvals | New submissions use the single-step default; open multi-step expenses finish their current route. Delegations stop being honoured. |
| expense_policies | Rules not evaluated for new saves; existing flags remain visible. |
| mileage | New mileage claims refused; existing claims remain and continue through approval/reimbursement. |
| multi_currency | New expenses must be in the base currency; existing foreign-currency expenses keep their recorded rate. |
| reimbursements | No new batches; existing batches can still be viewed/exported; paid state preserved. |
| budgets | No new evaluation/alerts; budgets remain viewable. |
| projects | Project picker hidden and refused for new saves; historical tags remain. |
| advanced_reports | XLSX/PDF/evidence exports refused; CSV export (core) remains. |
| email_notifications | No new emails queued; in-app notifications continue. |
| custom_roles | Custom roles cannot be created/edited; existing assignments keep working (so access is never silently removed). |

## 9. Route map

Public: `/` (product page), `/signup`, `/login`, `/forgot-password`, `/auth/confirm`, `/auth/update-password`,
`/auth/mfa`, `/invite/[token]`, `/onboarding`.
Workspace: `/dashboard`, `/expenses`, `/expenses/new`, `/expenses/[id]`, `/expenses/[id]/edit`,
`/mileage/new`, `/approvals`, `/reimbursements`, `/reimbursements/[id]`, `/budgets`, `/reports`,
`/notifications`, `/profile`, `/select-organisation`.
Company admin: `/settings` (+ `/general`, `/members`, `/roles`, `/structure`, `/categories`,
`/policies`, `/workflows`, `/delegations`, `/mileage`, `/currency`, `/features`, `/billing`, `/audit`,
`/data`).
Platform: `/platform`, `/platform/organisations`, `/platform/organisations/[id]`, `/platform/features`,
`/platform/plans`, `/platform/audit`.
API: documents (upload-url, finalise, stream), extract, reports/export, billing (checkout, portal),
webhooks/stripe, cron (notifications, fx, trials), health, data-export.

## 10. Phases

1. Foundation: tenancy, identity, roles, features/entitlements, billing state, audit, RLS + tests.
2. Expense lifecycle, receipts, AI, duplicates, policies, approvals/delegations + tests.
3. Mileage, multi-currency, reimbursements, budgets + tests.
4. Reports, notifications/outbox, billing (Stripe), platform console + tests.
5. UI: branding, navigation, all screens, states, E2E journeys.
6. Hardening, documentation, runbook, readiness checklist.
