# Proposed architecture (to implement)

- Next.js App Router + TypeScript frontend and backend.
- Supabase Auth, PostgreSQL and private Storage, with Row Level Security on every tenant table.
- Stripe subscriptions, server-side webhook verification and idempotent processing.
- Server-side AI receipt parsing with validation, limits and human review.
- Server-enforced permissions and feature entitlements.
- Tenant-scoped background processing and audit logging.

## Tenant model
`organisations`, `organisation_memberships`, `roles/permissions`, `feature_catalogue`, `organisation_feature_entitlements`, `organisation_feature_preferences`, `expenses`, `expense_attachments`, `approval_workflows`, `approval_steps`, `expense_policies`, `budgets`, `cost_centres`, `mileage_claims`, `exchange_rates`, `reimbursements`, `audit_events`, `billing_customers`, `subscriptions`.

Every tenant-owned row must include `organisation_id`; verify foreign-key tenant consistency, RLS and server-side authorization. Do not trust organisation IDs supplied by a browser. Use a distinct, tightly controlled platform admin boundary and auditable support access.

## Delivery sequence
Foundation/auth/RLS -> expense lifecycle -> approvals/policies -> receipts/AI -> mileage/currency -> reimbursements/budgets -> reporting/notifications -> billing -> admin console -> hardening/deployment.

This document is a plan, not an implementation.
