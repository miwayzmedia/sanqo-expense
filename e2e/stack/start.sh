#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Language: Bash
# Local Supabase-compatible stack for end-to-end tests WITHOUT Docker:
#   PostgreSQL (existing server) + Supabase Auth (GoTrue) + PostgREST +
#   Supabase Storage API + a tiny gateway + an SMTP sink that captures emails.
# Normal development should use the Supabase CLI (`supabase start`, needs Docker).
#
# Required env: STACK_DIR (contains bin/postgrest, auth/auth, auth/migrations, storage-src/dist)
# Optional: PGHOST(127.0.0.1) PGPORT(54329) PGUSER(postgres)
# -----------------------------------------------------------------------------
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
STACK_DIR=${STACK_DIR:?set STACK_DIR}
PGH=${PGHOST_TCP:-127.0.0.1}; PGP=${PGPORT:-54329}; PGU=${PGUSER:-postgres}
DB=sanqo_e2e
STATE=$ROOT/e2e/.state; mkdir -p "$STATE"; rm -rf "$STATE"/mail; mkdir -p "$STATE/mail" "$STATE/files"
JWT_SECRET=sanqo-expense-local-e2e-secret-change-me-0123456789
eval "$(node e2e/stack/jwt.mjs print $JWT_SECRET)"
PSQL="psql -h $PGH -p $PGP -U $PGU -v ON_ERROR_STOP=1 -q -X"

"$ROOT/e2e/stack/stop.sh" >/dev/null 2>&1 || true
$PSQL -d postgres -c "drop database if exists $DB with (force)"
$PSQL -d postgres -c "create database $DB"
$PSQL -d $DB <<SQL
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin noinherit bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname='authenticator') then create role authenticator login noinherit; end if;
  if not exists (select 1 from pg_roles where rolname='supabase_auth_admin') then create role supabase_auth_admin login createrole noinherit; end if;
  if not exists (select 1 from pg_roles where rolname='supabase_storage_admin') then create role supabase_storage_admin login createrole noinherit; end if;
end \$\$;
grant anon, authenticated, service_role to authenticator;
grant anon, authenticated, service_role to supabase_storage_admin;
create schema if not exists extensions;
create schema if not exists auth authorization supabase_auth_admin;
grant create on database $DB to supabase_auth_admin, supabase_storage_admin;
grant usage on schema extensions to anon, authenticated, service_role;
alter role supabase_auth_admin set search_path = auth;
-- Storage API (non-pooled mode) relies on the database search_path, as on Supabase
alter database $DB set search_path = "\$user", public, extensions, storage;
SQL

# Template server for GoTrue (serves supabase/templates on :54330)
nohup node -e "require('http').createServer((q,s)=>{try{s.end(require('fs').readFileSync('supabase/templates'+q.url.replace(/\\.\\./g,'')))}catch{s.statusCode=404;s.end()}}).listen(54330,'127.0.0.1')" > "$STATE/templates.log" 2>&1 & echo $! >> "$STATE/pids"
MAIL_DIR=$STATE/mail nohup node e2e/stack/smtp.mjs > "$STATE/smtp.log" 2>&1 & echo $! >> "$STATE/pids"

# Supabase Auth
( cd "$STACK_DIR/auth" && \
  GOTRUE_API_HOST=127.0.0.1 PORT=9999 API_EXTERNAL_URL=http://127.0.0.1:54321/auth/v1 \
  GOTRUE_DB_DRIVER=postgres DATABASE_URL="postgres://supabase_auth_admin@$PGH:$PGP/$DB?sslmode=disable" \
  GOTRUE_DB_MIGRATIONS_PATH="$STACK_DIR/auth/migrations" \
  GOTRUE_SITE_URL=http://localhost:3000 GOTRUE_URI_ALLOW_LIST="http://localhost:3000/**" \
  GOTRUE_JWT_SECRET=$JWT_SECRET GOTRUE_JWT_EXP=3600 GOTRUE_JWT_AUD=authenticated \
  GOTRUE_JWT_ADMIN_ROLES=service_role GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated \
  GOTRUE_DISABLE_SIGNUP=false GOTRUE_EXTERNAL_EMAIL_ENABLED=true GOTRUE_MAILER_AUTOCONFIRM=false \
  GOTRUE_SMTP_HOST=127.0.0.1 GOTRUE_SMTP_PORT=2500 GOTRUE_SMTP_ADMIN_EMAIL=noreply@sanqo-expense.test GOTRUE_SMTP_SENDER_NAME="Sanqo Expense" \
  GOTRUE_MAILER_TEMPLATES_CONFIRMATION=http://127.0.0.1:54330/confirmation.html GOTRUE_MAILER_SUBJECTS_CONFIRMATION="Confirm your Sanqo Expense account" \
  GOTRUE_MAILER_TEMPLATES_RECOVERY=http://127.0.0.1:54330/recovery.html \
  GOTRUE_MAILER_SUBJECTS_RECOVERY="Reset your Sanqo Expense password" \
  GOTRUE_MFA_TOTP_ENROLL_ENABLED=true GOTRUE_MFA_TOTP_VERIFY_ENABLED=true GOTRUE_MFA_MAX_ENROLLED_FACTORS=10 \
  GOTRUE_RATE_LIMIT_EMAIL_SENT=1000 GOTRUE_RATE_LIMIT_TOKEN_REFRESH=10000 GOTRUE_RATE_LIMIT_VERIFY=10000 GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_REAUTHENTICATION=false \
  GOTRUE_LOG_LEVEL=warn \
  nohup ./auth > "$STATE/auth.log" 2>&1 & echo $! >> "$STATE/pids" )
for i in $(seq 1 60); do curl -sf http://127.0.0.1:9999/health >/dev/null && break; sleep 1; done
curl -sf http://127.0.0.1:9999/health >/dev/null || { echo "auth failed"; tail -20 "$STATE/auth.log"; exit 1; }

# As on Supabase: API roles may resolve auth.uid()/auth.jwt() (needed by SQL functions).
$PSQL -d $DB -c "grant usage on schema auth to anon, authenticated, service_role; grant execute on all functions in schema auth to anon, authenticated, service_role;"

# Supabase Storage
( cd "$STACK_DIR/storage-src" && \
  SERVER_HOST=127.0.0.1 SERVER_PORT=5000 SERVER_ADMIN_PORT=5002 ANON_KEY=$ANON_KEY SERVICE_KEY=$SERVICE_KEY \
  AUTH_JWT_SECRET=$JWT_SECRET AUTH_JWT_ALGORITHM=HS256 PGRST_JWT_SECRET=$JWT_SECRET \
  DATABASE_URL="postgres://$PGU@$PGH:$PGP/$DB" DB_INSTALL_ROLES=false DB_SUPER_USER=$PGU \
  STORAGE_BACKEND=file FILE_STORAGE_BACKEND_PATH="$STATE/files" TENANT_ID=stub REGION=local GLOBAL_S3_BUCKET=stub \
  FILE_SIZE_LIMIT=52428800 UPLOAD_FILE_SIZE_LIMIT=52428800 IMAGE_TRANSFORMATION_ENABLED=false LOG_LEVEL=warn \
  NODE_ENV=production nohup node dist/start/server.js > "$STATE/storage.log" 2>&1 & echo $! >> "$STATE/pids" )
for i in $(seq 1 90); do
  $PSQL -d $DB -tAc "select to_regclass('storage.objects') is not null and exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='storage' and proname='foldername')" 2>/dev/null | grep -q t && break; sleep 1
done

# Grants Supabase's platform image normally applies to the storage schema
$PSQL -d $DB -c "grant usage on schema storage to anon, authenticated, service_role; grant all on all tables in schema storage to anon, authenticated, service_role; grant all on all sequences in schema storage to anon, authenticated, service_role; grant execute on all functions in schema storage to anon, authenticated, service_role;"

# Application migrations
for f in supabase/migrations/*.sql; do $PSQL -d $DB -f "$f" >/dev/null; done
echo "migrations applied"

# PostgREST
cat > "$STATE/postgrest.conf" <<CONF
db-uri = "postgres://authenticator@$PGH:$PGP/$DB"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$JWT_SECRET"
server-host = "127.0.0.1"
server-port = 3001
db-pool = 20
CONF
nohup "$STACK_DIR/bin/postgrest" "$STATE/postgrest.conf" > "$STATE/postgrest.log" 2>&1 & echo $! >> "$STATE/pids"
nohup node e2e/stack/gateway.mjs > "$STATE/gateway.log" 2>&1 & echo $! >> "$STATE/pids"
sleep 2
curl -sf -H "apikey: $ANON_KEY" http://127.0.0.1:54321/rest/v1/ >/dev/null && echo "rest ok"
curl -sf http://127.0.0.1:5000/status >/dev/null && echo "storage ok"

cat > "$STATE/env" <<ENV
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$ANON_KEY
SUPABASE_SECRET_KEY=$SERVICE_KEY
NEXT_PUBLIC_SITE_URL=http://localhost:3000
APP_ENV=test
E2E_DATABASE_URL=postgres://$PGU@$PGH:$PGP/$DB
E2E_MAIL_DIR=$STATE/mail
ENV
echo "stack ready; env written to e2e/.state/env"
