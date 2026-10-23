#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Language: Bash
# Apply every migration in order to a database (e.g. a new Supabase project) with psql.
# Prefer `npx supabase db push` when the Supabase CLI is linked; this is the fallback.
# Usage: DATABASE_URL=postgres://postgres:...@db.<ref>.supabase.co:5432/postgres scripts/apply-migrations.sh
# Each file runs in a single transaction; the script stops at the first error.
# -----------------------------------------------------------------------------
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
cd "$(dirname "$0")/.."
for f in supabase/migrations/*.sql; do
  echo "applying $(basename "$f")"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -X --single-transaction -f "$f"
done
echo "All migrations applied."
