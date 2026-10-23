# Pre-spend requests and the Subscription & Renewal Manager: design

These two modules extend Sanqo Expense. They follow the existing conventions:

- Users have SELECT only, and every write goes through a `SECURITY DEFINER` function with `search_path=''`.
- Every table has Row Level Security (RLS) and composite `(id, organisation_id)` foreign keys.
- Money is stored as integer minor units, and FX goes through `app.find_fx_rate` and `app.convert_minor`.
- Notifications go through `app.notify`, which feeds the in-app list and the email outbox.
- The audit trail goes through `app.audit_row` and the per-tenant hash chain.
- Each module is controlled by the feature hierarchy: platform setting ∧ plan entitlement ∧ company preference ∧ role permission.

## Migrations

| File | Contents |
|---|---|
| `20261101000011_spend_requests.sql` | Feature, permissions and roles; settings; tables; state machine; routing; decisions; commitments; links to expenses; budget integration; views; grants |
| `20261101000012_vendor_subscriptions.sql` | Feature and permissions; tables; lifecycle; price history; occurrences; reminders; duplicates; expense and budget integration; views; grants |
| `20261101000013_attachments.sql` | Shared `record_attachments` table for quotations and contracts, with check and register functions |

## 1. Pre-spend requests

### Data

| Table | Purpose |
|---|---|
| `spend_requests` | One row per request. Reference `SR-000001`. Holds the estimate in its own currency, plus a base-currency amount, rate, date and source that are frozen on submission. Also holds the approved amount and `valid_until`. |
| `spend_request_steps` / `spend_request_decisions` | Approval instances, mirroring `approval_steps` and `approval_decisions`. They are per round and append-only, with one decision per principal. |
| `spend_request_comments`, `spend_request_events` | Append-only timeline. |
| `spend_commitments` | One row per approved request (`unique (request_id)`), so a commitment can't be created twice. Status is `open` or `released`. |
| `expenses.spend_request_id` | Links an expense to the request it draws on. |

### State machine

The allowed transitions are enforced by a trigger, so neither clients nor buggy functions can bypass them:

```
draft → submitted | withdrawn
submitted → pending_approval | approved | rejected | changes_requested | withdrawn
pending_approval → approved | rejected | changes_requested | withdrawn
changes_requested → submitted | withdrawn
approved → partially_used | fully_used | withdrawn (only if unused) | expired
partially_used ↔ fully_used ↔ approved (system: recalculated from linked expenses) ; → expired
```

- `submitted` means no decision has been made yet. `pending_approval` means at least one approval is recorded and more are needed.
- `expired` is set by the daily job once `valid_until` has passed. The requester or Finance can also end an approval early, with a reason.

### Routing

Routing reuses the approval infrastructure:

1. With **Multi-step approvals** on, the first active workflow with `applies_to = 'spend_request'` whose conditions match is used. It is matched on the base amount, the category, and the requester's own department.
2. Otherwise, the request goes to the **line manager**. A **Finance** step is added when the base amount reaches the company's "Finance approval from" threshold.
3. A budget set to *extra approval* adds a Finance step. A budget set to *block* stops the submission, and the check is repeated at final approval.

Eligible approvers hold `expenses.approve` and are never the requester. If nobody is eligible, the step escalates to Finance and Company Admins, as it does for expenses. Delegation and the one-decision-per-principal rule work as they do for expenses. A trigger also blocks self-approval.

### Commitments, usage and budgets

- **At final approval:** a commitment is inserted with `on conflict do nothing`, and the request row is locked.
- **Usage:** usage is the total of linked expenses that are submitted or approved, measured in the request currency. Expenses in the same currency count at face value. Expenses in other currencies are converted from their base amount at the request's frozen rate.
- **Outstanding commitment:** `max(approved − used, 0)`, converted to base at the request's rate. It is zero once the commitment is released.
- **Budgets:** *actual spend* is submitted plus approved expenses, exactly as before. *Committed* is the outstanding request commitments. *Available* is budget − actual − committed.
- **No double counting:** when a linked expense is submitted, it adds to actual spend and reduces the commitment by the same amount. Budget checks on that expense subtract the request's share for the same reason.
- **Over-spend:** linked submissions are checked against approved × (1 + tolerance %), while the request row is locked. Over the limit, the company policy decides whether the expense is blocked or flagged to approvers. Approval thresholds are never skipped, because linked expenses still go through normal expense approval.

### Permissions

| Permission | Purpose | Privileged (needs MFA)? |
|---|---|---|
| `spend_requests.create_own` | Create and track your own requests | No (all built-in roles) |
| `expenses.approve` | Approve requests when assigned (reused) | — |
| `spend_requests.view_all` | Finance overview | Yes (Finance, Company Admin, Auditor) |
| `spend_requests.manage` | End any approval early; configure | Yes (Finance, Company Admin) |

Read access to a request is granted to:

- the requester;
- anyone with view-all;
- managers with `expenses.view_team`, for their direct reports;
- approvers, including delegates;
- approvers of any expense linked to the request.

## 2. Subscription & Renewal Manager

These tables are separate from Sanqo's own billing (`public.subscriptions` and Stripe). Every name uses the `vendor_` prefix.

| Table | Purpose |
|---|---|
| `vendor_subscriptions` | Register entries. They hold a billing anchor and interval (week, month or year × N), with month-end-safe occurrences calculated from a fixed anchor. They also hold renewal and contract dates, the notice period, auto-renewal, owner, structure, budget, a non-sensitive payment note (card-like digit runs are rejected) and the status. |
| `vendor_subscription_price_changes` | Append-only history of previous and new prices, with the difference and percentage. |
| `vendor_subscription_events` | Append-only lifecycle history. |
| `vendor_subscription_reminders` | Idempotency ledger, `unique (subscription, kind, event_date, offset)`. |
| `vendor_subscription_duplicate_reviews` | Duplicate pairs dismissed by a person. |
| `expenses.vendor_subscription_id` | Approved expenses recorded against a subscription. |

**Lifecycle:** active, trial, pending cancellation, cancelled, expired, paused. Statuses change only through functions, with explicit transitions. "Cancelled" is labelled as *recorded in Sanqo*, and confirmation from the supplier is a separate, optional field.

**Daily job** (one Vercel cron call, `/api/cron/renewals`):

- Advances expected payment dates. It never records payments.
- Rolls auto-renewing terms forward.
- Applies due cancellations and expiries.
- Sends reminders at 60, 30, 14, 7 and 0 days, or at custom offsets, for renewals, notice deadlines and contract ends. Dates use the company's time zone.
- Is idempotent. Missed days catch up with a single reminder: the closest offset is sent and the larger ones are marked as skipped.

**Calculations:** annual equivalent = amount × occurrences per year (weekly 52.18, monthly 12, quarterly 4, and so on). Totals are converted to the company's base currency, which is the explicit reporting currency, using the newest available rate. Records with no rate are listed as unconverted and are never added in. Forecasts include future occurrences only. An occurrence that already has a linked expense nearby (± half an interval, up to 7 days) is treated as already recorded.

**Duplicates:** the same normalised supplier, plus a similar name (trigram similarity of 0.35 or more) or the same category, plus an amount within 15% after conversion. Matches are flagged only and never changed automatically.

**Permissions:**

| Permission | Granted to | Privileged? |
|---|---|---|
| `subscriptions.view` | Finance, Company Admin, Auditor | Yes |
| `subscriptions.manage` | Finance, Company Admin | Yes |

Owners can always read their own records and receive the reminders for them.

## Regression risks and how they are handled

| Risk | Mitigation |
|---|---|
| `app.select_workflow` (expenses) must ignore request workflows | Redefined with `applies_to = 'expense'`. The existing expense routing tests stay green. |
| `app.budget_committed` / `evaluate_budgets` now include commitments | Without requests the formula reduces to the old one. Existing budget tests are unchanged, and new tests cover linked expenses. |
| `budget_status()` return type changes | Dropped and recreated with the new columns added after the old ones, and the budgets page is updated. |
| Base currency change after requests | A trigger blocks it once requests have been submitted. |
| Expense submission | A new `BEFORE UPDATE` trigger only acts when `spend_request_id` is set. |
