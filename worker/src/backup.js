// Nightly logical backup of the Durable Object database to R2 (docs/BACKUPS.md).
// Kept free of Cloudflare imports so it runs under node:test with a fake bucket.
import { exportDatabase, summarize } from '../../server/src/services/backup.js';

export const BACKUP_KEEP_DAYS = 30;

async function gzip(text) {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}

// Exports every table as gzip JSON to daily/<timestamp>.json.gz, refreshes latest.json.gz,
// and deletes daily objects older than keepDays. Returns a summary for logs and /api/backups.
export async function runBackup({ db, bucket, now = new Date(), keepDays = BACKUP_KEEP_DAYS }) {
  const snapshot = exportDatabase(db, { now });
  const gz = await gzip(JSON.stringify(snapshot));
  const key = `daily/${snapshot.created_at.replace(/[:.]/g, '-')}.json.gz`;
  const meta = {
    httpMetadata: { contentType: 'application/json', contentEncoding: 'gzip' },
    customMetadata: { created_at: snapshot.created_at, schema_version: String(snapshot.schema_version) },
  };
  await bucket.put(key, gz, meta);
  await bucket.put('latest.json.gz', gz, meta);
  const cutoff = now.getTime() - keepDays * 86400e3;
  const old = (await bucket.list({ prefix: 'daily/' })).objects.filter(o => o.key !== key && o.uploaded.getTime() < cutoff).map(o => o.key);
  if (old.length) await bucket.delete(old);
  return { key, bytes: gz.byteLength, pruned: old.length, ...summarize(snapshot) };
}
