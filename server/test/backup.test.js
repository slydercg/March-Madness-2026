import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { exportDatabase, importDatabase, summarize } from '../src/services/backup.js';
import * as backupApi from '../src/services/backup.js';

function seed(db) {
  db.prepare("INSERT INTO users (id, email, display_name, password_hash, webauthn_user_id, created_at) VALUES ('u1','a@example.com','Ann','x','w1','2026-01-01T00:00:00Z')").run();
  db.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, created_at) VALUES ('pk1','u1',?,3,'2026-01-01T00:00:00Z')").run(new Uint8Array([1, 2, 3, 250]));
  db.prepare("INSERT INTO boards (id, name, season, grid, payouts, created_by, created_at, updated_at) VALUES ('b1','Office pool',2027,'[]','{}','u1','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')").run();
}

test('export covers every table and round-trips through import, blobs included', () => {
  const src = openDb(':memory:');
  seed(src);
  const snap = exportDatabase(src, { now: new Date('2026-12-18T09:00:00Z') });
  assert.equal(snap.format, 1);
  assert.equal(snap.created_at, '2026-12-18T09:00:00.000Z');
  assert.ok(snap.schema_version >= 5);
  for (const t of ['users', 'sessions', 'passkeys', 'boards', 'board_admins', 'share_links', 'audit_log', 'password_resets', 'push_devices', 'push_outbox']) assert.ok(snap.tables[t], `missing ${t}`);
  assert.deepEqual(summarize(snap).tables.users, 1);
  const pk = snap.tables.passkeys.rows[0][snap.tables.passkeys.columns.indexOf('public_key')];
  assert.deepEqual(pk, { $b64: Buffer.from([1, 2, 3, 250]).toString('base64') });
  // JSON round trip, as it goes through R2.
  const parsed = JSON.parse(JSON.stringify(snap));

  const dst = openDb(':memory:');
  dst.prepare("INSERT INTO users (id, email, display_name, password_hash, webauthn_user_id, created_at) VALUES ('old','old@example.com','Old','x','w0','2026-01-01T00:00:00Z')").run();
  const done = importDatabase(dst, parsed);
  assert.equal(done.tables.boards, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(dst.prepare('SELECT id, email FROM users').all())), [{ id: 'u1', email: 'a@example.com' }]);
  const row = dst.prepare('SELECT public_key, counter FROM passkeys').get();
  assert.deepEqual(Buffer.from(row.public_key), Buffer.from([1, 2, 3, 250]));
  assert.equal(row.counter, 3);
  assert.equal(dst.prepare('SELECT name FROM boards').get().name, 'Office pool');
});

test('import refuses an unknown format or a newer schema', () => {
  const db = openDb(':memory:');
  assert.throws(() => importDatabase(db, { format: 2, tables: {} }), /Unsupported backup format/);
  assert.throws(() => importDatabase(db, { format: 1, schema_version: 999, tables: {} }), /newer than this build/);
});

test('restore drill: a good restore passes, a short or stale one is called out', () => {
  const { verifyRestore } = backupApi;
  const src = openDb(':memory:'); seed(src);
  const snap = exportDatabase(src, { now: new Date('2026-12-18T09:00:00Z') });
  const dst = openDb(':memory:');
  importDatabase(dst, snap);
  const good = verifyRestore(dst, snap, { hydrate: r => JSON.parse(r.grid), now: new Date('2026-12-18T20:00:00Z') });
  assert.equal(good.ok, true, good.problems.join('; '));
  assert.equal(good.boards, 1);
  assert.equal(good.summary.tables.users, 1);
  // Lose a row after the restore: the drill must notice.
  dst.prepare("DELETE FROM passkeys").run();
  const short = verifyRestore(dst, snap, { now: new Date('2026-12-18T20:00:00Z') });
  assert.equal(short.ok, false);
  assert.match(short.problems.join('\n'), /passkeys: 0 rows after restore, 1 in the backup/);
  // A backup older than the limit means the nightly job stopped.
  const stale = verifyRestore(dst, snap, { now: new Date('2026-12-25T09:00:00Z') });
  assert.match(stale.problems.join('\n'), /hours old/);
  // A board that cannot hydrate is a problem even when the rows are all there.
  dst.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, created_at) VALUES ('pk1','u1',?,3,'2026-01-01T00:00:00Z')").run(new Uint8Array([1]));
  const broken = verifyRestore(dst, snap, { hydrate: () => { throw new Error('bad grid'); }, now: new Date('2026-12-18T20:00:00Z') });
  assert.match(broken.problems.join('\n'), /board b1 does not hydrate: bad grid/);
});
