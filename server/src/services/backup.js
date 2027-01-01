// Logical backup of the whole database as one JSON document, and the matching restore.
// Shared by the Node server and the Cloudflare Worker: only the db wrapper's
// prepare().all/run, exec and tx() are used. The Worker uploads the result to R2 every
// night (worker/src/index.js); `server/scripts/restore-backup.js` loads one into a local
// SQLite file.
//
// Format (version 1):
//   { format: 1, created_at, schema_version, tables: { <name>: { columns: [..], rows: [[..], ..] } } }
// Cell values are JSON scalars; a BLOB becomes { "$b64": "<base64>" } (passkey public keys).
import { Buffer } from 'node:buffer';
import { MIGRATIONS, tx } from '../schema.js';

export const BACKUP_FORMAT = 1;

// Tables we own, in insertion order for restore (parents before children, so foreign
// keys hold while rows go back in). sqlite internals and the Worker's _schema row stay out.
function userTables(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY rowid").all().map(r => r.name);
}

function encodeCell(v) {
  if (v instanceof Uint8Array) return { $b64: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') };
  if (v instanceof ArrayBuffer) return { $b64: Buffer.from(v).toString('base64') };
  if (typeof v === 'bigint') return Number(v);
  return v;
}

function decodeCell(v) {
  if (v && typeof v === 'object' && typeof v.$b64 === 'string') return Buffer.from(v.$b64, 'base64');
  return v;
}

export function exportDatabase(db, { now = new Date() } = {}) {
  const tables = {};
  tx(db, () => {
    for (const name of userTables(db)) {
      const rows = db.prepare(`SELECT * FROM "${name}"`).all();
      const columns = rows.length ? Object.keys(rows[0]) : db.prepare(`PRAGMA table_info("${name}")`).all().map(c => c.name);
      tables[name] = { columns, rows: rows.map(r => columns.map(c => encodeCell(r[c]))) };
    }
  });
  return { format: BACKUP_FORMAT, created_at: now.toISOString(), schema_version: MIGRATIONS.length, tables };
}

export function summarize(snapshot) {
  const counts = Object.fromEntries(Object.entries(snapshot.tables).map(([k, t]) => [k, t.rows.length]));
  return { created_at: snapshot.created_at, schema_version: snapshot.schema_version, tables: counts };
}

// Replaces the contents of every table in the snapshot. The target must already be
// migrated to at least the snapshot's schema version (newer is fine: added columns take
// their defaults). Tables the snapshot does not mention are left alone.
export function importDatabase(db, snapshot) {
  if (snapshot?.format !== BACKUP_FORMAT) throw new Error(`Unsupported backup format: ${snapshot?.format}`);
  if (snapshot.schema_version > MIGRATIONS.length) throw new Error(`Backup schema v${snapshot.schema_version} is newer than this build (v${MIGRATIONS.length})`);
  const existing = new Set(userTables(db));
  const names = Object.keys(snapshot.tables).filter(n => existing.has(n));
  tx(db, () => {
    for (const name of [...names].reverse()) db.prepare(`DELETE FROM "${name}"`).run();
    for (const name of names) {
      const { columns, rows } = snapshot.tables[name];
      if (!rows.length) continue;
      const cols = columns.map(c => `"${c}"`).join(', ');
      const stmt = db.prepare(`INSERT INTO "${name}" (${cols}) VALUES (${columns.map(() => '?').join(', ')})`);
      for (const row of rows) stmt.run(...row.map(decodeCell));
    }
  });
  return summarize(snapshot);
}

// The restore drill (scripts/restore-drill.js, run monthly by CI): proves a backup can be
// turned back into a working database. Checks, in order: the file is a backup we can read
// and not too old; every row came back (counts match the snapshot); SQLite finds the file
// intact and every foreign key satisfied; every board still hydrates, so the app could serve
// it. Returns { ok, problems, summary, ageHours }; throws nothing for a bad backup.
export function verifyRestore(db, snapshot, { hydrate, now = new Date(), maxAgeHours = 36 } = {}) {
  const problems = [];
  const summary = summarize(snapshot);
  const ageHours = (now.getTime() - Date.parse(snapshot.created_at)) / 3600e3;
  if (!(ageHours >= 0)) problems.push(`backup has an unreadable created_at (${snapshot.created_at})`);
  else if (ageHours > maxAgeHours) problems.push(`backup is ${ageHours.toFixed(1)} hours old (limit ${maxAgeHours}): the nightly job may have stopped`);
  for (const [name, n] of Object.entries(summary.tables)) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get();
    if (row.n !== n) problems.push(`${name}: ${row.n} rows after restore, ${n} in the backup`);
  }
  const integrity = db.prepare('PRAGMA integrity_check').all().map(r => Object.values(r)[0]);
  if (integrity.length !== 1 || integrity[0] !== 'ok') problems.push(`integrity_check: ${integrity.join('; ')}`);
  const fk = db.prepare('PRAGMA foreign_key_check').all();
  if (fk.length) problems.push(`${fk.length} foreign key violation(s), first in ${fk[0].table}`);
  const { user_version: v } = db.prepare('PRAGMA user_version').get();
  if (v !== MIGRATIONS.length) problems.push(`database is at schema v${v}, this build expects v${MIGRATIONS.length}`);
  let boards = 0;
  if (hydrate) {
    for (const row of db.prepare('SELECT * FROM boards').all()) {
      try { hydrate(row); boards++; } catch (e) { problems.push(`board ${row.id} does not hydrate: ${e.message}`); }
    }
  }
  return { ok: problems.length === 0, problems, summary, ageHours, boards };
}
