# Sanqo Expense

**Smarter expenses. Less paperwork.** Multi-tenant expense management for companies in any industry. Employees capture receipts and mileage and ask for approval before spending; managers approve; finance reimburses, reports, controls budgets and tracks supplier subscriptions and renewals. Each company is an isolated tenant with its own people, roles, settings, workflows and feature choices.

- **Try it on your Mac:** [docs/LOCAL_TESTING.md](docs/LOCAL_TESTING.md). Run `./scripts/local.sh start` and everything runs locally in Docker.
- **Deploy it:** [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) covers Supabase, Vercel, Stripe, Anthropic, email, DNS for `expense.sanqo.com`, cron, monitoring and backups.
- **Where it stands:** [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) lists each module with evidence, the test matrix and the readiness checklist.
- **Design:** [docs/PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md) (requirements) and [docs/PLAN.md](docs/PLAN.md) (architecture decisions, feature hierarchy, route map).

## Stack

Next.js 16 (App Router, React 19, TypeScript strict, Tailwind v4) on Vercel, and Supabase (PostgreSQL 17, Auth, Storage). The other services are optional and are switched off cleanly when not configured:

- Stripe for billing.
- Anthropic for AI receipt reading.
- Resend or SMTP for email.

## Security model (summary)

- **Tenant isolation is enforced in PostgreSQL.** Row Level Security is on every table, and composite foreign keys stop rows referencing another tenant's records. Users only have SELECT; every write goes through a `SECURITY DEFINER` function that re-checks membership, permission, MFA, feature access and the subscription state.
- **Feature access is decided server-side:** platform enabled ∧ plan entitlement ∧ company preference ∧ role permission. Switching a module off keeps its historical records.
- **Core security is never optional.** Isolation, audit, MFA for privileged roles, rate limiting and upload validation cannot be switched off.
- **Audit trail.** It is append-only and tamper-evident, with a per-tenant hash chain. Platform Super Admin actions are recorded separately and require a reason.
- **Secrets stay on the server.** Service, Stripe and AI keys are server-only and never reach the browser. Stripe webhooks are signature-verified and idempotent.
- **Money** is stored as integer minor units with explicit currencies and time zones. "Paid" reimbursements are confirmed manually with a bank reference; no payment settlement is simulated.

## Commands

| Command | Purpose |
|---|---|
| `./scripts/local.sh start` | Run everything locally (Docker + app) |
| `npm run check` | Typecheck, lint, unit tests and production build |
| `npm run test:db` | 501 database assertions (RLS, workflows, finance, billing, security, spending requests, subscriptions) against PostgreSQL |
| `npm run test:e2e` | Browser journeys and accessibility checks (see `e2e/README.md`) |
| `npm run db:apply` | Apply migrations to a database URL (deployment) |

`supabase/legacy-nts-flow/` holds the original single-company starter's migrations for reference only. They are not applied.
