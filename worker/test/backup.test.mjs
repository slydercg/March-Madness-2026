// node --test test/backup.test.mjs (from worker/). Exercises the R2 backup against the
// Node database and a fake bucket; the Durable Object only adds scheduling around this.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { openDb } from '../../server/src/db.js';
import { runBackup } from '../src/backup.js';

class FakeBucket {
  objects = new Map();
  async put(key, body, meta) { this.objects.set(key, { body: Buffer.from(body), meta, uploaded: this.clock ?? new Date() }); }
  async list({ prefix = '' } = {}) { return { objects: [...this.objects].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, uploaded: o.uploaded, size: o.body.length })) }; }
  async delete(keys) { for (const k of [].concat(keys)) this.objects.delete(k); }
}

test('backup writes a gzip JSON snapshot, refreshes latest, and prunes after 30 days', async () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO users (id, email, display_name, password_hash, webauthn_user_id, created_at) VALUES ('u1','a@example.com','Ann','x','w1','2026-01-01T00:00:00Z')").run();
  const bucket = new FakeBucket();
  bucket.clock = new Date('2026-11-01T09:00:00Z');
  await bucket.put('daily/old.json.gz', new Uint8Array([1]), {});
  bucket.clock = null;

  const now = new Date('2026-12-18T09:05:00Z');
  const r = await runBackup({ db, bucket, now });
  assert.equal(r.key, 'daily/2026-12-18T09-05-00-000Z.json.gz');
  assert.equal(r.tables.users, 1);
  assert.equal(r.pruned, 1);
  assert.ok(!bucket.objects.has('daily/old.json.gz'));
  const latest = bucket.objects.get('latest.json.gz');
  assert.equal(latest.meta.httpMetadata.contentEncoding, 'gzip');
  assert.equal(latest.meta.customMetadata.created_at, '2026-12-18T09:05:00.000Z');
  const snap = JSON.parse(zlib.gunzipSync(latest.body).toString());
  assert.equal(snap.format, 1);
  assert.equal(snap.tables.users.rows[0][snap.tables.users.columns.indexOf('email')], 'a@example.com');
  assert.deepEqual(latest.body, bucket.objects.get(r.key).body);
});
