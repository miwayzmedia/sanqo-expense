#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Language: Bash
# Sanqo Expense database test-suite (plain PostgreSQL 15+, no Docker):
#   1. builds a template database: Supabase shim + every migration in order
#   2. for each supabase/tests/*.test.sql, clones the template into a fresh
#      database, loads tests/helpers.sql and runs the file (any failed assertion aborts)
# Usage: PGHOST=127.0.0.1 PGPORT=54329 PGUSER=postgres scripts/test-db.sh [pattern]
# -----------------------------------------------------------------------------
set -euo pipefail
cd "$(dirname "$0")/.."

TEMPLATE="${TEST_DB_NAME:-sanqo_test}_template"
PSQL=(psql -v ON_ERROR_STOP=1 -q -X)
FILTER="${1:-}"

"${PSQL[@]}" -d postgres -c "drop database if exists ${TEMPLATE} with (force)" >/dev/null
"${PSQL[@]}" -d postgres -c "create database ${TEMPLATE}" >/dev/null
"${PSQL[@]}" -d "$TEMPLATE" -f supabase/tests/00_supabase_shim.sql >/dev/null
for f in supabase/migrations/*.sql; do
  echo "migrate: $(basename "$f")"
  "${PSQL[@]}" -d "$TEMPLATE" -f "$f" >/dev/null
done

status=0; passed=0; failed=0
for t in supabase/tests/*.test.sql; do
  [[ -n "$FILTER" && "$t" != *"$FILTER"* ]] && continue
  db="${TEMPLATE%_template}_$(basename "$t" .test.sql | tr -c 'a-z0-9_\n' '_')"
  "${PSQL[@]}" -d postgres -c "drop database if exists ${db} with (force)" >/dev/null
  "${PSQL[@]}" -d postgres -c "create database ${db} template ${TEMPLATE}" >/dev/null
  out=$("${PSQL[@]}" -d "$db" -f supabase/tests/helpers.sql -f "$t" 2>&1) && rc=0 || rc=$?
  oks=$(grep -c 'NOTICE:  ok - ' <<<"$out" || true)
  if [ "$rc" -ne 0 ]; then
    status=1; failed=$((failed+1))
    echo "FAILED:  $(basename "$t") ($oks assertions passed before failure)"
    grep -E 'ERROR|FAILED' <<<"$out" | head -5
  else
    passed=$((passed+oks))
    echo "passed:  $(basename "$t") ($oks assertions)"
  fi
  "${PSQL[@]}" -d postgres -c "drop database if exists ${db} with (force)" >/dev/null
done
echo "assertions passed: $passed; failing files: $failed"
[ "$status" -eq 0 ] && echo "All database tests passed."
exit "$status"
