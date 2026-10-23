# Sanqo Expense — Security controls

| Area | Control | Where |
|---|---|---|
| Authentication | Supabase Auth email/password with confirmation; password policy; rate-limited sign-in and reset | `src/app/(auth)`, Supabase settings |
| MFA | TOTP. Privileged permissions (admin, finance, subscriptions, `spend_requests.view_all/manage`) only apply with an `aal2` session — enforced in PostgreSQL | `app.require_permission`, `/auth/mfa` |
| Tenant isolation | `organisation_id` on every row; RLS on every table; composite foreign keys `(id, organisation_id)` stop cross-tenant references; `app.current_org()` never trusts client input | migrations 0001–0013 |
| Authorisation | Users have SELECT only. Every write is a `SECURITY DEFINER` function (`search_path = ''`) that checks membership, permission, ownership, state, feature access and that the workspace is writable | all `public.*` functions |
| Feature access | platform enabled ∧ plan entitlement ∧ company preference ∧ permission, checked server-side; switching off keeps data and refuses actions | `app.feature_enabled`, `app.require_feature` |
| Self-approval | Blocked in the decision functions and by triggers, for expenses and spending requests | `decide_spend_request`, triggers |
| Budget integrity | Commitments created once per request (`unique`), released or consumed atomically; advisory locks per budget; linked claims never counted twice | migration 0011 |
| Race protection | Row locks on requests (`app.lock_request`); unique reminder ledger; idempotent approval and finalise | 0011, 0012, 0013 |
| Payment data | Supplier subscriptions reject card numbers, CVV/CVC and expiry dates (database check constraints and form validation). No payment credentials are stored | migration 0012, `src/app/(app)/subscriptions/actions.ts` |
| Information leakage | Records the caller cannot see return "not found", never "you cannot edit" | functions, tests |
| File uploads | Server-chosen path and one-time signed URL; bytes validated (magic bytes, size, active PDF content rejected); SHA-256 recorded; registered by a service-role-only function that re-checks actor, MFA level and record; registered files are never deleted by a failed retry | `/api/documents/*`, `/api/attachments/*` |
| Document access | Streamed after RLS checks with `no-store`; quotes visible only to people who can see the request; contracts only to subscription viewers | `/api/attachments/[id]` |
| Audit | Append-only, hash-chained row audit with actor and before/after; request and subscription timelines | `app.audit_row`, `*_events` |
| Secrets | Service, Stripe and AI keys only in `server-only` modules; never `NEXT_PUBLIC_` | `src/lib/server-env.ts` |
| Cron | Constant-time comparison of `Authorization: Bearer <CRON_SECRET>`; refused when unset | `src/lib/cron.ts` |
| CSRF | Server Actions check Origin; mutating route handlers require same origin | `src/lib/security/request.ts` |
| Rate limiting | Shared PostgreSQL counters (works across instances) | `src/lib/security/rate-limit.ts` |
| Headers | CSP, HSTS, frame-ancestors none, nosniff, Referrer-Policy, Permissions-Policy | `next.config.ts` |
| Exports | Formula injection neutralised; exports audited | `src/lib/exports/*` |
| Billing | Stripe webhooks signature-verified and idempotent; no simulated settlement | `/api/webhooks/stripe` |

Report suspected vulnerabilities privately to the Sanqo team; do not open a public issue.
