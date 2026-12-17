// Loads a nightly backup (docs/BACKUPS.md) into a local SQLite file, replacing its contents.
//   node scripts/restore-backup.js <backup.json|backup.json.gz> [data/pool.sqlite]
import fs from 'node:fs';
import zlib from 'node:zlib';
import { openDb } from '../src/db.js';
import { importDatabase } from '../src/services/backup.js';

const [file, target = 'data/pool.sqlite'] = process.argv.slice(2);
if (!file) { console.error('usage: node scripts/restore-backup.js <backup.json[.gz]> [db file]'); process.exit(2); }
let raw = fs.readFileSync(file);
if (file.endsWith('.gz')) raw = zlib.gunzipSync(raw);
const snapshot = JSON.parse(raw.toString('utf8'));
const db = openDb(target);
const done = importDatabase(db, snapshot);
console.log(`Restored backup from ${done.created_at} (schema v${done.schema_version}) into ${target}`);
for (const [t, n] of Object.entries(done.tables)) console.log(`  ${t}: ${n}`);
