# Sanqo Expense — Product specification

## Goal
Build a commercial, multi-tenant expense management SaaS for any industry, beginning with NTS Group as an initial customer. NTS Group must be an ordinary tenant, not hard-coded into the product.

## Launch modules
1. Organisation sign-up, onboarding, separate company workspaces, organisation settings.
2. Authentication, employee invitations, departments, managers, roles and fine-grained permissions.
3. Expense draft/submission/editing, categories, merchants, projects, attachments, statuses and history.
4. Secure receipt storage, AI receipt extraction with human confirmation, validation and duplicate detection.
5. Configurable one-step/multi-step approvals, delegations, limits, rejection reasons and notifications.
6. Company expense policies: limits, receipts, categories, exceptions and enforcement.
7. Mileage and travel claims, configurable rates and evidence.
8. Multi-currency expenses with recorded exchange rate, date, source and base-currency amount.
9. Reimbursement queues, batches, status tracking, exports and audit trail (do not claim funds are transferred without integration).
10. Budgets and cost centres per team, project or period; alerts and over-budget rules.
11. Reports, dashboards, filters and CSV exports; define totals/statuses clearly.
12. In-app/email notifications with delivery status and retry handling.
13. SaaS plans, trial/subscription lifecycle, billing portal, Stripe webhook idempotency and entitlements.
14. Platform Super Admin console for tenant management, subscriptions and feature entitlements.
15. Security, immutable audit events, tenant isolation, rate limiting, backups, monitoring, privacy/data export and retention controls.

## Feature control hierarchy
- **Platform availability:** Sanqo Platform Super Admin can disable optional modules globally.
- **Tenant entitlement:** Sanqo determines features permitted for a company (e.g. plan/override).
- **Tenant preference:** Company Super Admin can turn allowed optional modules on/off.
- **Effective access:** globally available AND entitled AND company-enabled AND user authorized.
- Enforce all checks server-side in APIs/actions and background jobs; hiding UI is insufficient.
- Disabling a module must not erase existing records. Define read-only/historical behavior per module.
- Never allow disabling authentication, tenant isolation, audit logging or critical security controls.

## Roles
- Sanqo Platform Super Admin: platform management, no routine unrestricted access to tenant financial data.
- Company Super Admin: own company settings, employees, allowed features.
- Finance Admin: finance and reimbursements.
- Manager/Approver: delegated team approvals.
- Employee: own claims and permitted views.

## Explicit exclusions
Do not implement petrol station daily financial reconciliation, fuel reconciliation, pump readings, fuel inventory/variance, petrol station maintenance tracking, area-manager site audits, station inspections or petrol station compliance operations. Those belong to a separate product owned/developed by the user's father.

## Release criteria
No release until tenant boundary tests, permission tests, feature entitlement tests, billing/webhook tests, receipt upload safety checks, accounting calculation tests, end-to-end journeys, accessibility checks and documented deployment/rollback procedures pass.
