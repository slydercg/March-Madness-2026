// A node:sqlite DatabaseSync-shaped wrapper over Durable Object SQLite storage, so the
// server's services and routes run unchanged inside the PoolDB Durable Object.
import { Buffer } from 'node:buffer';
import { MIGRATIONS } from '../../server/src/schema.js';

const toSql = v => {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Uint8Array) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
  return v;
};

// DO storage returns BLOBs as ArrayBuffer; node:sqlite returns Uint8Array. Code here
// treats them as Buffers (passkey public keys), so normalise to Buffer.
const fromRow = row => {
  for (const k in row) if (row[k] instanceof ArrayBuffer) row[k] = Buffer.from(row[k]);
  return row;
};

export class DoDatabase {
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
  }

  prepare(query) {
    const run = args => this.sql.exec(query, ...args.map(toSql));
    return {
      get: (...args) => {
        const rows = run(args).toArray();
        return rows.length ? fromRow(rows[0]) : undefined;
      },
      all: (...args) => run(args).toArray().map(fromRow),
      run: (...args) => {
        const cursor = run(args);
        cursor.toArray(); // drain so the statement fully executes
        return { changes: cursor.rowsWritten };
      },
    };
  }

  exec(query) {
    this.sql.exec(query).toArray();
  }

  // Used by tx() in schema.js instead of BEGIN/COMMIT, which DO SQL rejects.
  transactionSync(fn) {
    return this.storage.transactionSync(fn);
  }
}

// Applies pending migrations. PRAGMA user_version is not available to DO SQL, so the
// schema version lives in a one-row table.
export function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS _schema (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL)');
  db.prepare('INSERT OR IGNORE INTO _schema (id, version) VALUES (1, 0)').run();
  const { version } = db.prepare('SELECT version FROM _schema WHERE id = 1').get();
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.transactionSync(() => {
      db.exec(MIGRATIONS[i]);
      db.prepare('UPDATE _schema SET version = ? WHERE id = 1').run(i + 1);
    });
  }
  return MIGRATIONS.length;
}
