# Database backups

Status: **live** since Dec 17, 2026. Nightly logical backups of the production database go to
the R2 bucket `squares-pool-backups` (account `b0c7e415d56aaeeac6c7fb50ec2fdd75`).

## What exists

Two layers, independent of each other:

| Layer | What | Window | Restores |
|---|---|---|---|
| Durable Object point-in-time recovery | Cloudflare keeps every write to the `PoolDB` SQLite storage | 30 days, built in | Whole database to any moment, in place (Cloudflare dashboard or API) |
| Nightly R2 export (this document) | Every table as one gzip JSON document | 30 days, pruned by the job | Into a local SQLite file, into another Durable Object, or anywhere else |

The R2 copy exists so the data survives a mistake that point-in-time recovery cannot undo
(the Durable Object class or namespace being deleted, the account being locked out) and so the
whole pool history can be moved off Cloudflare if ever needed.

## How it works

- `worker/src/backup.js` → `runBackup()`: `exportDatabase()` from
  `server/src/services/backup.js` reads every user table inside one transaction, the
  result is gzipped and written to `daily/<timestamp>.json.gz`, then copied to
  `latest.json.gz`. Daily objects older than 30 days are deleted on the same run.
- The Durable Object's hourly housekeeping alarm calls `backupIfDue()`, which runs one backup
  per UTC day (the first alarm after midnight UTC, about 7–8 pm Eastern). The day is recorded
  in Durable Object storage only after the upload succeeds, so a failed night is retried an
  hour later, and a failure is reported to Sentry.
- Format (version 1): `{ format, created_at, schema_version, tables: { name: { columns, rows } } }`;
  BLOB cells (passkey public keys) are `{ "$b64": ... }`.
- Size: a few KB today; well under 1 MB at thousands of boards. R2's free tier covers it.

## Checking it ran

`GET https://playsquarespool.com/api/backups` returns the last backup's time, object key, size
and per-table row counts (counts only, no data):

```bash
curl -s https://playsquarespool.com/api/backups
```

Or list the bucket from a machine with R2 access:

```bash
cd worker && npx wrangler r2 object list squares-pool-backups
```

## Restore drill (monthly)

A backup is worth what its last restore proved. `.github/workflows/restore-drill.yml` runs on the
1st of each month (and on demand from the Actions tab, optionally naming a `daily/…` object):

1. downloads `latest.json.gz` from R2 with the deploy workflow's Cloudflare token;
2. `server/scripts/restore-drill.js` restores it into a fresh SQLite file and checks it with
   `verifyRestore()`: the backup is under 36 hours old, every table has the row count the
   backup says, `PRAGMA integrity_check` and `foreign_key_check` are clean, the schema is
   current, and every board hydrates;
3. starts the Node server on the restored file and runs `worker/test/smoke.mjs` against it.

A failed run is a page-worthy event: either the nightly job has stopped (stale backup) or a
backup cannot be restored by the current code. The run summary lists the reasons. To rehearse
locally: `cd server && node scripts/restore-drill.js /tmp/latest.json.gz /tmp/drill.sqlite`.

## Restoring

Into a local SQLite file (the Node server, or to inspect data):

```bash
cd worker && npx wrangler r2 object get squares-pool-backups/latest.json.gz --file /tmp/latest.json.gz
cd ../server && node scripts/restore-backup.js /tmp/latest.json.gz data/pool.sqlite
npm start   # the Node server now serves the restored data
```

Into production, prefer Durable Object point-in-time recovery first: it is exact to the
second and needs no code. Use the R2 copy when that window has passed or the object is gone:
deploy, then run `importDatabase()` from `server/src/services/backup.js` against the new
Durable Object (a one-off `wrangler dev --remote` session or a temporary admin route; there is
deliberately no permanent restore endpoint). The import replaces table contents in one
transaction and refuses a backup newer than the running schema.

## Tests

- `server/test/backup.test.js`: export covers every table, round-trips through JSON and
  import, BLOBs intact, and import refuses unknown or newer formats.
- `worker/test/backup.test.mjs` (`npm test` in `worker/`): the R2 job against a fake bucket:
  object keys, gzip metadata, `latest` refresh and 30-day pruning.

## Not covered

Uploaded sponsor logos (the `squares-pool-media` bucket) are not in the export. The database keeps each board's logo key, so after a restore a missing file simply shows no logo until the organizer uploads it again.
