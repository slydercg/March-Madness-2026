// Organizer onboarding emails (services/onboarding.js): three notes, each once, each only when
// the board still needs it; confirmed emails only; the stop link and the Account switch work.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.js';
import { pendingTips } from '../src/services/onboarding.js';

const DAY = 86400e3;
const far = new Date(Date.now() + 60 * DAY).toISOString();
const tournament = {
  async get(ev, season) { return { event: ev, season, games: [], tipoff: far, locked: false, partial: false, stale: false, rounds: {}, phases: [] }; },
  async forBoard(ev, season) { return this.get(ev, season); },
  async tipoff() { return far; },
  async status(ev) { return { event: ev, status: 'ok', gamesFound: 0 }; },
};
let db, app, server, base, mail, token, userId, boardId;
before(async () => {
  db = openDb(':memory:');
  mail = createMailer({ log: { info() {} } });
  app = createApp({ db, tournament, mail, webRoot: fileURLToPath(new URL('../../web', import.meta.url)) });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await call('POST', '/api/auth/signup', { body: { email: 'pat@example.com', password: 'correct horse battery', displayName: 'Pat Organizer', client: 'native', firstBoard: { name: 'Boosters board' } } });
  token = r.json.token; userId = r.json.user.id;
  boardId = (await call('GET', '/api/admin/boards', { token })).json.boards[0].id;
  mail.outbox.length = 0;
});
after(() => server.close());
async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const createdAt = () => Date.parse(db.prepare('SELECT created_at FROM users WHERE id = ?').get(userId).created_at);
const run = (daysAfterSignup) => app.locals.onboarding.run(hydrate, new Date(createdAt() + daysAfterSignup * DAY));
let hydrate;
before(async () => { ({ hydrate } = await import('../src/services/boards.js')); });

test('nothing until the email is confirmed; then the first note a day in, about filling the board', async () => {
  assert.equal(await run(2), 0, 'unconfirmed email: nothing');
  db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ?').run(new Date().toISOString(), userId);
  assert.equal(await run(0.5), 0, 'too early');
  assert.equal(await run(1), 1);
  const m = mail.outbox[0];
  assert.equal(m.to, 'pat@example.com');
  assert.match(m.subject, /Getting “Boosters board” filled/);
  assert.match(m.text, /Hi Pat, “Boosters board” has 100 open squares/);
  assert.match(m.text, /squares-sheet\.pdf/);
  assert.match(m.text, /#\/tips\/stop\/[\w-]{20,}/);
  assert.equal(await run(2), 0, 'not twice, and the next note is not due yet');
});

test('one note per run; the kickoff note skips a board whose numbers are drawn', async () => {
  mail.outbox.length = 0;
  assert.equal(await run(4), 1);
  assert.match(mail.outbox[0].subject, /^Before tipoff: three things on “Boosters board”/);
  // A second organizer whose numbers are already drawn never gets the kickoff note.
  const r2 = await call('POST', '/api/auth/signup', { body: { email: 'lee@example.com', password: 'correct horse battery', displayName: 'Lee', client: 'native', firstBoard: { name: 'Drawn board' } } });
  const b2 = (await call('GET', '/api/admin/boards', { token: r2.json.token })).json.boards[0].id;
  assert.equal((await call('POST', `/api/admin/boards/${b2}/randomize-digits`, { token: r2.json.token, body: {} })).status, 200);
  db.prepare('UPDATE users SET email_verified_at = ?, created_at = ? WHERE id = ?').run(new Date().toISOString(), new Date(createdAt()).toISOString(), r2.json.user.id);
  db.prepare('INSERT INTO user_mail_sent (user_id, key, at) VALUES (?, ?, ?)').run(r2.json.user.id, 'tip-fill', new Date().toISOString());
  mail.outbox.length = 0;
  assert.equal(await run(5), 0, 'Pat got the kickoff note already; Lee has drawn numbers');
  assert.equal(await run(11), 2, 'the after-the-game note goes to both');
  assert.deepEqual(mail.outbox.map(m => m.subject).sort(), ['After the game: keep “Boosters board” for next year', 'After the game: keep “Drawn board” for next year']);
  assert.equal(await run(30), 0, 'the series is over');
});

test('the Account switch and the stop link', async () => {
  let me = (await call('GET', '/api/auth/me', { token })).json.user;
  assert.equal(me.tips, true);
  me = (await call('POST', '/api/auth/tips', { token, body: { enabled: false } })).json.user;
  assert.equal(me.tips, false);
  assert.equal((await call('POST', '/api/auth/tips', { token, body: { enabled: true } })).json.user.tips, true);
  const tok = db.prepare('SELECT tips_token FROM users WHERE id = ?').get(userId).tips_token;
  const r = await call('POST', '/api/auth/tips/stop', { body: { token: tok } });
  assert.equal(r.status, 200); assert.equal(r.json.email, 'pat@example.com');
  assert.equal((await call('GET', '/api/auth/me', { token })).json.user.tips, false);
  assert.equal((await call('POST', '/api/auth/tips/stop', { body: { token: 'x'.repeat(30) } })).status, 404);
});

test('pendingTips is pure: full board gets no fill note, locked board no kickoff note', () => {
  const user = { createdAt: new Date(Date.now() - 20 * DAY).toISOString(), displayName: 'Ann Q' };
  const full = { id: 'b', name: 'Full', event: 'nfl', grid: Array(10).fill(Array(10).fill('x')), winDigits: null };
  const tips = pendingTips(user, [full], { b: { locked: true } }, new Set());
  assert.deepEqual(tips.map(t => t.key), ['tip-after']);
  const empty = { ...full, grid: Array(10).fill(Array(10).fill('')) };
  assert.deepEqual(pendingTips(user, [empty], { b: { locked: false } }, new Set()).map(t => t.key), ['tip-fill', 'tip-kickoff', 'tip-after']);
});
