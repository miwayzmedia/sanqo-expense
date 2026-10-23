#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Language: Bash
# Logical backup of the Sanqo Expense database (schema + data, including auth users)
# to a compressed, optionally encrypted file. Complements Supabase's managed
# backups/PITR; store the output OFF-PLATFORM (different provider/account).
#
# Usage: DATABASE_URL=postgres://... BACKUP_DIR=./backups [AGE_RECIPIENT=age1...] scripts/backup-db.sh
#   DATABASE_URL  Supabase "Session pooler" or direct connection string (postgres role)
#   AGE_RECIPIENT optional public key; if set the dump is encrypted with `age`
# -----------------------------------------------------------------------------
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR=${BACKUP_DIR:-./backups}
mkdir -p "$BACKUP_DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="$BACKUP_DIR/sanqo-expense-db-$STAMP.dump"

# Custom format: compressed, supports selective/parallel restore with pg_restore.
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges \
  --schema=public --schema=app --schema=auth --schema=storage \
  --file="$OUT"
sha256sum "$OUT" > "$OUT.sha256"

if [ -n "${AGE_RECIPIENT:-}" ]; then
  age -r "$AGE_RECIPIENT" -o "$OUT.age" "$OUT" && rm "$OUT"
  sha256sum "$OUT.age" > "$OUT.age.sha256"
  echo "Encrypted backup: $OUT.age"
else
  echo "Backup: $OUT (UNENCRYPTED — set AGE_RECIPIENT for production)"
fi
