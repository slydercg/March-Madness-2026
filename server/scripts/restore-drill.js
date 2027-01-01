// Restore drill (docs/BACKUPS.md): restores a nightly backup into a fresh SQLite file and
// proves it is a working database. Exit code 1 with the reasons on any problem.
//   node scripts/restore-drill.js <backup.json[.gz]> [out.sqlite] [--max-age-hours 36]
// CI runs this monthly against latest.json.gz from R2, then starts the server on the
// restored file and runs the smoke test against it.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { openDb } from '../src/db.js';
import { importDatabase, verifyRestore } from '../src/services/backup.js';
import { hydrate } from '../src/services/boards.js';

const args = process.argv.slice(2);
const maxAt = args.indexOf('--max-age-hours');
const maxAgeHours = maxAt >= 0 ? Number(args.splice(maxAt, 2)[1]) : 36;
const [file, target = 'data/restore-drill.sqlite'] = args;
if (!file) { console.error('usage: node scripts/restore-drill.js <backup.json[.gz]> [db file] [--max-age-hours N]'); process.exit(2); }

let raw = fs.readFileSync(file);
if (file.endsWith('.gz') || (raw[0] === 0x1f && raw[1] === 0x8b)) raw = zlib.gunzipSync(raw);
const snapshot = JSON.parse(raw.toString('utf8'));
for (const f of [target, `${target}-wal`, `${target}-shm`]) fs.rmSync(f, { force: true });
const db = openDb(target);
const t0 = Date.now();
importDatabase(db, snapshot);
const r = verifyRestore(db, snapshot, { hydrate, maxAgeHours });
db.close();

const lines = [
  `Backup from ${r.summary.created_at} (schema v${r.summary.schema_version}, ${r.ageHours.toFixed(1)} h old)`,
  `Restored into ${target} in ${Date.now() - t0} ms; ${r.boards} boards hydrate`,
  ...Object.entries(r.summary.tables).map(([t, n]) => `  ${t}: ${n}`),
];
if (r.ok) lines.push('RESTORE DRILL PASSED');
else lines.push('RESTORE DRILL FAILED', ...r.problems.map(p => `  - ${p}`));
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Restore drill: ${r.ok ? 'passed' : 'FAILED'}\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n`);
}
process.exit(r.ok ? 0 : 1);
