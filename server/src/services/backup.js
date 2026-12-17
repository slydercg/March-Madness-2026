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
