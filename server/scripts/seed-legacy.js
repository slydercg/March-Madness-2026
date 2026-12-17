// One-time migration: import the hardcoded boards from legacy/index.html into the database
// under one admin account (created if missing).
//   SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=... [SEED_SEASON=2026] npm run seed:legacy
import fs from 'node:fs';
import vm from 'node:vm';
import { openDb } from '../src/db.js';
import { hashPassword, uuid, randomToken } from '../src/security/crypto.js';
import { createBoardStore } from '../src/services/boards.js';

const email = process.env.SEED_ADMIN_EMAIL;
const password = process.env.SEED_ADMIN_PASSWORD;
const season = Number(process.env.SEED_SEASON || 2026);
if (!email || !password || password.length < 10) {
  console.error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (10+ chars).');
  process.exit(1);
}

const html = fs.readFileSync(new URL('../../legacy/index.html', import.meta.url), 'utf8');
const src = html.match(/const BOARDS = (\[[\s\S]*?\n\]);/)[1];
const BOARDS = vm.runInNewContext(`(${src})`, {}, { timeout: 1000 }); // data-only literal

const db = openDb();
const store = createBoardStore(db, { tipoff: async () => '2099-01-01T00:00:00Z' });
let user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
if (!user) {
  const id = uuid();
  db.prepare(`INSERT INTO users (id, email, display_name, password_hash, webauthn_user_id, created_at)
              VALUES (?, ?, ?, ?, ?, ?)`).run(id, email, 'Board Admin', await hashPassword(password), randomToken(32), new Date().toISOString());
  user = { id };
}
for (const b of BOARDS) {
  const created = store.create(user.id, b.name, season);
  db.prepare('UPDATE boards SET grid = ?, win_digits = ?, lose_digits = ? WHERE id = ?')
    .run(JSON.stringify(b.grid), JSON.stringify(b.winningDigits), JSON.stringify(b.losingDigits), created.id);
  console.log(`Imported "${b.name}" → ${created.id}`);
}
