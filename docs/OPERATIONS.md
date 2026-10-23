# Sanqo Expense — Operations: backups, restoration, retention and monitoring

> Backups are **not active until they are configured and a restore has been tested** in the
> production environment. The scripts below were verified against the local test stack only.

## 1. What must be backed up

| Data | Location | Tool |
|---|---|---|
| Database (all tenants: expenses, requests, subscriptions, approvals, audit) | Supabase Postgres | Supabase backups/PITR **and** `scripts/backup-db.sh` |
| Receipts, quotes and contracts | Supabase Storage bucket `receipts` | `scripts/backup-documents.ts` |
| Configuration and secrets | Vercel / password manager | Manual, documented |

Supabase database backups do **not** include Storage objects, so the documents backup is essential.

## 2. Scheduled backups

1. Supabase Pro daily backups; add PITR for a recovery point of minutes.
2. Independent nightly dump to a different provider/account:
   ```bash
   # Language: Bash
   DATABASE_URL="postgresql://..." BACKUP_DIR=/backups/sanqo AGE_RECIPIENT=age1... scripts/backup-db.sh
   ```
   Use a `pg_dump` whose major version matches the Supabase Postgres version.
3. Nightly document copy:
   ```bash
   # Language: Bash
   npx tsx --env-file=.env.production scripts/backup-documents.ts --out /backups/sanqo/documents
   ```
   Sync `/backups/sanqo` to versioned, encrypted, object-locked off-site storage.
4. Run from a scheduler you control (for example GitHub Actions with encrypted secrets) and alert
   on failure. Keep at least 35 daily, 12 monthly and 7 yearly copies.

## 3. Restoring

- **Supabase dashboard:** Database → Backups → choose a restore point. Storage is unaffected.
- **Independent dump:**
  ```bash
  # Language: Bash
  age -d -i key.txt sanqo-db-<stamp>.dump.age > sanqo-db-<stamp>.dump
  pg_restore --no-owner --no-privileges --clean --if-exists --dbname="$TARGET_DATABASE_URL" sanqo-db-<stamp>.dump
  ```
  Upload documents back to the `receipts` bucket with the same paths
  (`<org>/<expense>/…`, `<org>/sr/<request>/…`, `<org>/vs/<subscription>/…`).

## 4. Restore test (quarterly and after major changes)

1. Restore the latest dump and documents into a scratch project (never production).
2. Run `RESTORE_URL=... DUMP=... DOCS_DIR=... scripts/verify-restore.sh` (row counts, missing
   documents, unique references, SHA-256 of every document).
3. Record the date, backup used, results and person responsible.

## 5. Scheduled jobs

| Job | What it does | Safe to re-run? |
|---|---|---|
| `/api/cron/renewals` (daily) | Expires spending requests past their validity date, sends request reminders, sends subscription renewal/notice reminders, marks ended subscriptions expired | Yes — reminders are recorded in a unique ledger and sent once; read-only/suspended workspaces are skipped |
| `/api/cron/notifications` | Sends the email outbox with retries and back-off | Yes (`FOR UPDATE SKIP LOCKED`) |
| `/api/cron/fx` | Fetches exchange rates | Yes |
| `/api/cron/trials` | Trial reminders and expiry | Yes |

If a run is missed, the next daily run sends the closest due reminder and marks earlier offsets
as skipped, so people are not flooded with late reminders.

## 6. Retention

Settings → Data, privacy & email holds the periods. Defaults are **placeholders** — confirm with your
accountant and legal adviser. Nothing is deleted automatically; destruction is a deliberate,
audited admin action.

## 7. Monitoring

- Logs are JSON lines on stdout — ship them from Vercel to your log platform.
- Alert on: HTTP 5xx rates, `extraction_failed`, `upload_validation_failed`, `export_failed`,
  `renewals_cron_failed`, `outbox_claim_failed`, `fx_import_failed`, and outbox deliveries marked dead.
- `/api/health` reports database reachability for uptime monitoring.
- Review the audit log monthly for exports, role changes, feature changes and retention events.
