# Sanqo Expense — Deployment guide (Supabase + Vercel)

Nothing here has been deployed yet. Carry out each step on **staging first**, verify it, then
repeat for production with separate Supabase projects and separate keys. Never paste secret
values into chats, tickets or email.

## 1. Supabase project

1. Create a project in a region that suits your customers (for UK/EU data, London `eu-west-2` or
   Frankfurt). Use the Pro plan or above for daily backups; consider Point-in-Time Recovery.
2. **Authentication → Providers → Email**: enable email/password and email confirmation.
   Public company sign-up is part of the product, so sign-ups stay **enabled**.
3. **Authentication → Multi-Factor**: enable TOTP. Privileged permissions only work with an
   `aal2` session, enforced in PostgreSQL.
4. **Authentication → Passwords**: minimum length 12, mixed case and digits; enable leaked-password
   protection if your plan offers it.
5. **Authentication → URL configuration**: Site URL `https://expense.sanqo.com`; redirect URL
   `https://expense.sanqo.com/auth/confirm`.
6. **Authentication → Email templates**: paste the files in `supabase/templates/` (confirm sign-up,
   invite, reset password). They use `token_hash` links verified by `/auth/confirm`.
7. **Authentication → SMTP**: configure a real provider with SPF/DKIM on your sending domain.
8. **Project Settings → API**: note the Project URL, the publishable key and the secret key.

## 2. Database migrations

```bash
# Language: Bash
DATABASE_URL="postgresql://postgres.<ref>:<password>@<pooler-host>:5432/postgres" npm run db:apply
# or: npx supabase link --project-ref <ref> && npx supabase db push
```

This applies `supabase/migrations/*.sql` in order (0001–0013): schema, RLS, business functions,
the private `receipts` storage bucket and its policies, spending requests, supplier subscriptions
and record attachments. **Upgrading an existing deployment:** take a backup, then apply only
0011–0013 (see `docs/IMPLEMENTATION_STATUS.md` §5 for rollback notes).

Verify: Storage → `receipts` exists and is **not public**; every `public` table shows RLS enabled;
`select public.budget_status();` runs without error as a signed-in user.

## 3. Environment variables (Vercel → Settings → Environment Variables)

| Variable | Scope | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | public | Base URL for links in emails |
| `NEXT_PUBLIC_SUPABASE_URL` | public | Supabase project URL (also used in the CSP — set before building) |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | public | Publishable key; all access governed by RLS |
| `SUPABASE_SECRET_KEY` | **secret** | Service key: uploads, outbox, cron jobs, webhooks |
| `CRON_SECRET` | **secret** | 32+ random characters; Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` |
| `APP_ENV` | server | `staging` or `production` (production blocks the demo seed script) |
| `EMAIL_PROVIDER`, `EMAIL_FROM` | server | `resend`, `smtp`, `log` or `none`; sender address |
| `RESEND_API_KEY` or `SMTP_URL` | **secret** | Credentials for the chosen provider |
| `AI_PROVIDER`, `ANTHROPIC_API_KEY`, `AI_MODEL`, `AI_TIMEOUT_MS` | server / **secret** | Optional AI receipt reading |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | **secret** | Optional Sanqo billing (checkout/portal disabled without both) |

The two new modules need **no new environment variables**. Never prefix a secret with
`NEXT_PUBLIC_`.

## 4. Vercel

1. Import the repository; framework preset **Next.js**; Node.js 20 or newer.
2. Add the variables above for Production and Preview (Preview points at the staging project).
3. `vercel.json` registers four cron jobs:

   | Path | Schedule (UTC) | Job |
   |---|---|---|
   | `/api/cron/notifications` | `*/5 * * * *` | Email outbox (**needs Vercel Pro**; on Hobby change to daily) |
   | `/api/cron/fx` | `15 16 * * 1-5` | Exchange rates |
   | `/api/cron/trials` | `40 7 * * *` | Trial reminders and expiry |
   | `/api/cron/renewals` | `10 6 * * *` | Spending-request reminders/expiry and subscription renewal reminders |

   After deploying, open Vercel → Cron Jobs and run each once; expect HTTP 200 and a JSON summary.
4. Assign `expense.sanqo.com` (CNAME to `cname.vercel-dns.com`) and confirm HTTPS.
5. Allow at least 1 GB memory and a 300 s timeout for `/api/reports/evidence`.

## 5. Stripe (optional)

Create products/prices matching the plans in the platform console, add a webhook endpoint
`https://expense.sanqo.com/api/webhooks/stripe` (checkout and subscription events) and set
`STRIPE_WEBHOOK_SECRET`. Webhooks are signature-verified and idempotent. This is Sanqo's own
billing and is unrelated to the Subscriptions & renewals module.

## 6. First platform administrator

Sign up normally at `/signup`, confirm the email, then on a trusted machine:

```bash
# Language: Bash
npm run bootstrap:platform-admin -- --email you@sanqo.com
```

The script refuses to run if an active platform admin already exists. Further admins are added
from the platform console.

## 7. Enable the new modules

Platform console → Plans: `spend_requests` and `subscriptions` are entitled on Trial, Growth and
Business by default — adjust if needed. They are on by default for entitled companies; a company can switch either off in Settings → Features.
Company admins review Settings → Spending requests & renewals (validity days, tolerance, over-spend action, finance
threshold, reference prefix) and the default renewal reminder days.

## 8. Post-deployment checklist

1. Sign up a test company, enrol MFA, invite an employee and an approver.
2. Submit and approve an expense with a receipt; confirm the email arrives.
3. Create, submit and approve a spending request; check the commitment on Budgets; create an
   expense from it and confirm the commitment reduces.
4. Add a supplier subscription renewing within 7 days; run `/api/cron/renewals`; confirm one
   reminder is sent and a second run sends nothing.
5. Confirm backups and complete a restore test (`docs/OPERATIONS.md`).
6. Install the app on one iPhone and one Android device.
