// Pick'em reminder emails (services/pickem.js remind): one per entry per moment, only to entries
// that gave an email, with a stop link that works.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.js';
import { pendingReminders } from '../src/services/pickem.js';

const T = (abbr, score = null, winner = false) => ({ name: abbr, short: abbr, abbr, seed: null, logo: null, score, winner, linescores: [] });
const H = 3600e3;
const T0 = Date.parse('2027-01-09T18:00:00Z'); // first Wild Card kickoff
const iso = (ms) => new Date(ms).toISOString();
// Six Wild Card games on a weekend, divisional the next weekend, and so on. `games` is mutated
// by the tests as the postseason plays out.
const games = [
  ...['BUF:DEN', 'KC:LAC', 'HOU:PIT', 'PHI:GB', 'TB:WAS', 'LAR:MIN'].map((m, i) => { const [h, a] = m.split(':'); return { id: `10${i}`, round: 1, date: iso(T0 + i * 3 * H), status: 'pre', home: T(h), away: T(a) }; }),
  ...[0, 1, 2, 3].map(i => ({ id: `20${i}`, round: 2, date: iso(T0 + 7 * 24 * H + i * 3 * H), status: 'pre', home: T('TBD'), away: T('TBD') })),
  { id: '300', round: 3, date: iso(T0 + 14 * 24 * H), status: 'pre', home: T('TBD'), away: T('TBD') },
  { id: '301', round: 3, date: iso(T0 + 14 * 24 * H + 3 * H), status: 'pre', home: T('TBD'), away: T('TBD') },
  { id: '400', round: 4, date: iso(T0 + 28 * 24 * H), status: 'pre', home: T('TBD'), away: T('TBD') },
];
const tournament = {
  async get(ev = 'nfl', season = 2027) { return { event: ev, season, games, tipoff: games[0].date, locked: false, partial: false, stale: false, rounds: {}, phases: [] }; },
  async forBoard(ev, season) { return this.get(ev, season); },
  async tipoff() { return games[0].date; },
  async status(ev) { return { event: ev, status: 'ok', gamesFound: games.length }; },
};
let app, server, base, mail, pool, dana;
before(async () => {
  mail = createMailer({ log: { info() {} } });
  app = createApp({ db: openDb(':memory:'), tournament, mail, webRoot: fileURLToPath(new URL('../../web', import.meta.url)) });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const admin = (await call('POST', '/api/auth/signup', { body: { email: 'org@example.com', password: 'correct horse battery', displayName: 'Org', client: 'native' } })).json.token;
  mail.outbox.length = 0;
  pool = (await call('POST', '/api/admin/pickem', { token: admin, body: { name: 'Office pick’em', season: 2027 } })).json.pool;
  // Dana gives an email and picks one game; Sam gives no email and picks everything.
  dana = (await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Dana R.', email: 'dana@example.com', picks: { wc: { 100: 'BUF' } } } })).json;
  await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Sam', picks: { wc: { 100: 'DEN', 101: 'KC', 102: 'HOU', 103: 'PHI', 104: 'TB', 105: 'LAR' } } } });
});
after(() => server.close());
let ipN = 0;
async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch', 'X-Forwarded-For': `10.8.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}` };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const remind = (ms) => app.locals.pickem.remind(new Date(ms));
const subjects = () => mail.outbox.map(m => `${m.to}: ${m.subject}`);

test('nothing goes out days before kickoff; the day before, the entry with missing picks is reminded once', async () => {
  assert.equal(await remind(T0 - 3 * 24 * H), 0);
  assert.equal(await remind(T0 - 20 * H), 1);
  assert.deepEqual(subjects(), ['dana@example.com: Office pick’em: Wild Card picks lock Saturday, 1:00 PM EST']);
  const m = mail.outbox[0];
  assert.match(m.text, /these 5 games/);
  assert.match(m.text, /DEN at BUF|LAC at KC/);
  assert.match(m.text, new RegExp(`#/pickem/stop/${dana.entryToken}`));
  assert.equal(await remind(T0 - 2 * H), 0, 'not twice');
});

test('when the bracket opens everyone with an email hears once; the day before it locks, an incomplete bracket is nudged', async () => {
  // Wild Card weekend is played; the divisional matchups are published.
  for (const g of games.filter(g => g.round === 1)) { g.status = 'post'; g.home.winner = true; g.home.score = 24; g.away.score = 17; }
  const field = ['BUF', 'KC', 'HOU', 'PHI', 'TB', 'LAR', 'BAL', 'DET'];
  games.filter(g => g.round === 2).forEach((g, i) => { g.home = T(field[i * 2]); g.away = T(field[i * 2 + 1]); });
  mail.outbox.length = 0;
  assert.equal(await remind(T0 + 3 * 24 * H), 1);
  assert.deepEqual(subjects(), ['dana@example.com: Office pick’em: the bracket is open']);
  assert.equal(await remind(T0 + 4 * 24 * H), 0);
  mail.outbox.length = 0;
  assert.equal(await remind(T0 + 7 * 24 * H - 10 * H), 1);
  assert.match(subjects()[0], /bracket picks lock Saturday, 1:00 PM EST/);
  assert.equal(await remind(T0 + 7 * 24 * H - 2 * H), 0);
});

test('the final standings go out once the Super Bowl is final, with the entry’s own place', async () => {
  for (const g of games) { if (g.round >= 2) { g.status = 'post'; } }
  const sbGame = games.find(g => g.id === '400');
  sbGame.home = T('BUF', 31, true); sbGame.away = T('PHI', 20);
  for (const g of games.filter(g => g.round === 2 || g.round === 3)) { if (g.home.abbr === 'TBD') { g.home = T('BUF', 20, true); g.away = T('KC', 10); } else { g.home.winner = true; g.home.score = 20; g.away.score = 10; } }
  mail.outbox.length = 0;
  assert.equal(await remind(T0 + 29 * 24 * H), 1);
  const m = mail.outbox[0];
  assert.match(m.subject, /final standings/);
  assert.match(m.text, /You finished (1st|2nd) of 2 with \d+ points?\./);
  assert.match(m.text, /Top of the table:\n1\. /);
  assert.equal(await remind(T0 + 30 * 24 * H), 0);
});

test('the stop link forgets the email; after it nothing more is sent', async () => {
  const r = await call('POST', '/api/pickem/email/stop', { body: { token: dana.entryToken } });
  assert.equal(r.status, 200);
  assert.equal(r.json.email, 'dana@example.com');
  assert.equal(r.json.pool.name, 'Office pick’em');
  assert.equal((await call('POST', '/api/pickem/email/stop', { body: { token: 'x'.repeat(30) } })).status, 404);
  const v = await call('GET', `/api/admin/pickem`, { token: null });
  assert.equal(v.status, 401);
});

test('pendingReminders is quiet for a complete entry', () => {
  const sched = { wc: [{ id: 'a', date: iso(T0), locked: false, home: T('X'), away: T('Y') }], div: [], bracketOpen: false, bracketLocked: false, bracketDeadline: null, over: false };
  assert.deepEqual(pendingReminders({ name: 'P', token: 't' }, { name: 'E', picks: { wc: { a: 'X' } } }, sched, new Set(), new Date(T0 - H)), []);
  assert.equal(pendingReminders({ name: 'P', token: 't' }, { name: 'E', picks: {} }, sched, new Set(), new Date(T0 - H)).length, 1);
  assert.equal(pendingReminders({ name: 'P', token: 't' }, { name: 'E', picks: {} }, sched, new Set(['wc-soon']), new Date(T0 - H)).length, 0);
});
