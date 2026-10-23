# End-to-end tests

Playwright tests drive the real application against a real Supabase-compatible backend
(Auth/GoTrue, PostgREST, Storage API, PostgreSQL) on desktop (1440×900), iPhone-sized (390×844)
and Android-sized (Pixel 7) viewports.

## Option A — Supabase CLI (normal development, needs Docker)
```bash
npx supabase start            # local Supabase; applies supabase/migrations
# create .env.local from the CLI output (URL, publishable key, secret key)
npm run seed:demo             # two fictional demo companies
npm run build && npm start
npx playwright test
```
Configure `supabase/config.toml` email templates to `supabase/templates/*.html` so invitation links work.

## Option B — Docker-free stack (used to produce the recorded results)
`e2e/stack/start.sh` runs Supabase Auth (GoTrue binary), PostgREST, the Supabase Storage API
(built from source), a tiny gateway and an SMTP sink against an existing PostgreSQL 15+.
```bash
STACK_DIR=/path/with/{bin/postgrest,auth/auth,storage-src/dist} e2e/stack/start.sh
npx tsx --env-file=e2e/.state/env scripts/seed-demo.ts
node e2e/stack/mock-anthropic.mjs &     # test double for the AI API (no key needed)
e2e/stack/restart-app.sh                # builds and starts the app on :3000
set -a; source e2e/.state/env; set +a; npx playwright test
```

### About the AI test double
CI has no Anthropic API key, so `e2e/stack/mock-anthropic.mjs` stands in for the Messages API
**in tests only**. It checks the request Sanqo Expense sends (image/PDF block, JSON-schema output) and
returns a realistic structured result. Production always calls the real API; verify with a real
key after deployment (see `docs/DEPLOYMENT.md` checklist).

## Test files

| File | Covers |
|---|---|
| `tests/01-journeys.spec.ts` | Sign-up, onboarding + MFA, invitation, receipt upload + AI, approval, email outbox, cross-tenant denial |
| `tests/02-accessibility.spec.ts` | axe checks on key pages (desktop, iPhone, Android), including the new modules |
| `tests/03-spend-and-subscriptions.spec.ts` | Spending request create → approve → expense from request; manager queue; subscription create, calendar, reminders, card-number rejection |

`npx tsx e2e/screenshots.ts` takes a visual tour of every main page and reports console errors,
failed requests and horizontal overflow.
