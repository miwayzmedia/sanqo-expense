#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Language: Bash
# Backup-recovery test: restores a dump into a SCRATCH database and checks that
# key tables, references and document hashes survived. Never point at production.
# Usage: RESTORE_URL=postgres://.../scratch DUMP=backups/sanqo-expense-db-....dump [DOCS_DIR=backups/documents] scripts/verify-restore.sh
# -----------------------------------------------------------------------------
set -euo pipefail
: "${RESTORE_URL:?scratch database URL required}"; : "${DUMP:?dump file required}"
case "$RESTORE_URL" in *prod*) echo "Refusing: RESTORE_URL looks like production"; exit 1;; esac
[ -f "$DUMP.sha256" ] && sha256sum -c "$DUMP.sha256"
pg_restore --no-owner --no-privileges --clean --if-exists --dbname="$RESTORE_URL" "$DUMP" 2> restore-warnings.log || true
psql "$RESTORE_URL" -v ON_ERROR_STOP=1 -At <<'SQL'
select 'organisations=' || count(*) from public.organisations;
select 'people=' || count(*) from public.profiles;
select 'memberships=' || count(*) from public.memberships;
select 'expenses=' || count(*) from public.expenses;
select 'documents=' || count(*) from public.documents;
select 'reimbursement_batches=' || count(*) from public.reimbursement_batches;
select 'audit_logs=' || count(*) from public.audit_logs;
select 'duplicate_references=' || count(*) from (select reference from public.expenses group by organisation_id, reference having count(*) > 1) d;
select 'expenses_without_membership=' || count(*) from public.expenses e
 where not exists (select 1 from public.memberships m where m.user_id = e.employee_id and m.organisation_id = e.organisation_id);
select 'audit_chain_broken_orgs=' || count(*) from public.organisations o where app.verify_audit_chain(o.id) is not null;
SQL
if [ -n "${DOCS_DIR:-}" ]; then
  missing=0; mismatched=0
  while IFS='|' read -r p h; do
    f="$DOCS_DIR/$p"
    if [ ! -f "$f" ]; then missing=$((missing+1)); continue; fi
    [ "$(sha256sum "$f" | cut -d' ' -f1)" = "$h" ] || mismatched=$((mismatched+1))
  done < <(psql "$RESTORE_URL" -At -F'|' -c "select storage_path, sha256 from public.documents")
  echo "documents_missing=$missing documents_hash_mismatch=$mismatched"
  [ "$missing" -eq 0 ] && [ "$mismatched" -eq 0 ] || exit 1
fi
echo "Restore verification complete."
