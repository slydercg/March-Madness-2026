// Playoff pick'em (docs/API.md "Pick'em"): two phases, locks, scoring and standings.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { fileURLToPath } from 'node:url';
import { eventDef } from '../src/services/events.js';
import { describeSchedule, scoreEntry, conferenceOf } from '../src/services/pickem.js';

const T = (abbr, score = null, winner = false) => ({ name: abbr, short: abbr, abbr, seed: null, logo: null, score, winner, linescores: [] });
const far = (h) => new Date(Date.now() + h * 3600e3).toISOString();
// Six wild-card games, far in the future; the bracket is TBD until we fill it in.
const games = [
  { id: '101', round: 1, date: far(48), status: 'pre', home: T('BUF'), away: T('DEN') },
  { id: '102', round: 1, date: far(50), status: 'pre', home: T('BAL'), away: T('PIT') },
  { id: '103', round: 1, date: far(52), status: 'pre', home: T('HOU'), away: T('LAC') },
  { id: '104', round: 1, date: far(72), status: 'pre', home: T('PHI'), away: T('GB') },
  { id: '105', round: 1, date: far(74), status: 'pre', home: T('DET'), away: T('MIN') },
  { id: '106', round: 1, date: far(76), status: 'pre', home: T('TB'), away: T('WSH') },
  { id: '201', round: 2, date: far(200), status: 'pre', home: T('TBD'), away: T('TBD') },
];
const tournament = {
  async get(ev = 'nfl', season = 2026) { return { event: ev, season, games, tipoff: games[0].date, locked: false, partial: false, stale: false, rounds: {}, phases: [] }; },
  async forBoard(ev, season) { return this.get(ev, season); },
  async tipoff() { return games[0].date; },
  async describe(ev, season) { return eventDef(ev, season); },
  async status(ev) { return { event: ev, status: 'ok', gamesFound: games.length }; },
};
let app, server, base;
before(async () => {
  app = createApp({ db: openDb(':memory:'), tournament, webRoot: fileURLToPath(new URL('../../web', import.meta.url)) });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
let ipN = 0;
async function call(method, path, { token, body, headers = {} } = {}) {
  const h = { 'X-Requested-With': 'fetch', 'X-Forwarded-For': `10.9.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
let admin, pool, danaToken;

test('create a pool; the public page lists the wild-card games and nothing else yet', async () => {
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'org@example.com', password: 'correct horse battery', displayName: 'Org', client: 'native' } })).json.token;
  assert.equal((await call('POST', '/api/admin/pickem', { token: admin, body: { name: 'X' } })).status, 400);
  const r = await call('POST', '/api/admin/pickem', { token: admin, body: { name: 'Office playoff pick’em', season: 2026 } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  pool = r.json.pool;
  assert.match(pool.url, /#\/p\/[\w-]{20,}/);
  assert.deepEqual(pool.points, { wc: 1, div: 2, conf: 3, sb: 4 });
  const v = await call('GET', `/api/pickem/${pool.token}`);
  assert.equal(v.status, 200);
  assert.equal(v.json.schedule.wc.length, 6);
  assert.equal(v.json.schedule.bracketOpen, false);
  assert.equal(v.json.entries.length, 0);
  assert.equal((await call('GET', `/api/pickem/${'x'.repeat(30)}`)).status, 404);
});

test('wild-card picks: enter by name, keep an edit token, picks stay private until kickoff', async () => {
  const r = await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Dana', email: 'dana@example.com', picks: { wc: { 101: 'BUF', 102: 'PIT', 103: 'HOU' } } } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  danaToken = r.json.entryToken;
  assert.ok(danaToken.length >= 20);
  assert.deepEqual(r.json.entry.picks.wc, { 101: 'BUF', 102: 'PIT', 103: 'HOU' });
  assert.equal((await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'dana', picks: { wc: { 101: 'DEN' } } } })).status, 409, 'same name, no token');
  assert.equal((await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Dana', entryToken: danaToken, picks: { wc: { 101: 'KC' } } } })).status, 400, 'team not in that game');
  assert.equal((await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Dana', entryToken: danaToken, picks: { div: { 201: 'BUF' } } } })).status, 400, 'bracket not open');
  // Change a pick with the token; add the rest.
  const r2 = await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Dana', entryToken: danaToken, picks: { wc: { 101: 'DEN', 104: 'PHI', 105: 'DET', 106: 'TB' } } } });
  assert.equal(r2.json.entry.picks.wc[101], 'DEN');
  assert.equal(Object.keys(r2.json.entry.picks.wc).length, 6);
  // Lee enters too.
  await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Lee', picks: { wc: { 101: 'BUF', 102: 'BAL', 103: 'LAC', 104: 'GB', 105: 'DET', 106: 'TB' } } } });
  const pub = await call('GET', `/api/pickem/${pool.token}`);
  assert.equal(pub.json.entries.length, 2);
  assert.deepEqual(pub.json.entries.find(e => e.name === 'Dana').picks.wc, {}, 'nobody sees open picks');
  const mine = await call('GET', `/api/pickem/${pool.token}`, { headers: { 'X-Entry-Token': danaToken } });
  assert.equal(mine.json.mine.name, 'Dana');
  assert.equal(mine.json.mine.picks.wc[101], 'DEN');
  assert.equal(mine.json.entries.find(e => e.name === 'Dana').picks.wc[101], 'DEN', 'own picks visible');
  const ad = await call('GET', `/api/admin/pickem/${pool.id}`, { token: admin });
  assert.deepEqual(ad.json.entries.map(e => [e.name, e.email]), [['Dana', 'dana@example.com'], ['Lee', null]]);
});

test('kickoff locks a game; finals score it; the bracket opens once wild-card weekend is done', async () => {
  // Game 101 kicks off and finishes: Denver wins. Dana picked DEN (1 pt), Lee picked BUF.
  Object.assign(games[0], { date: new Date(Date.now() - 3600e3).toISOString(), status: 'post', home: T('BUF', 20), away: T('DEN', 27, true) });
  assert.equal((await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Lee', picks: { wc: { 101: 'DEN' } } } })).status, 409, 'Lee has no token (new device)');
  const lee = await call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Lee Two', picks: { wc: { 101: 'DEN' } } } });
  assert.equal(lee.status, 423, 'locked after kickoff');
  const v = await call('GET', `/api/pickem/${pool.token}`);
  const dana = v.json.entries.find(e => e.name === 'Dana');
  assert.equal(dana.points, 1);
  assert.equal(dana.picks.wc[101], 'DEN', 'locked picks are public');
  assert.equal(v.json.entries.find(e => e.name === 'Lee').points, 0);
  assert.equal(dana.rank, 1);
  assert.equal(dana.max, 1 + 5 * 1, 'five open wild-card picks still possible, no bracket yet');
  // The rest of the weekend finishes; divisional matchups published.
  const fin = (g, winHome, hs, as) => Object.assign(g, { date: new Date(Date.now() - 1800e3).toISOString(), status: 'post', home: { ...g.home, score: hs, winner: winHome }, away: { ...g.away, score: as, winner: !winHome } });
  fin(games[1], false, 10, 17); fin(games[2], true, 30, 14); fin(games[3], true, 24, 20); fin(games[4], true, 31, 28); fin(games[5], false, 13, 20);
  games.splice(6, 1,
    { id: '201', round: 2, date: far(100), status: 'pre', home: T('KC'), away: T('DEN') },
    { id: '202', round: 2, date: far(101), status: 'pre', home: T('HOU'), away: T('PIT') },
    { id: '203', round: 2, date: far(102), status: 'pre', home: T('SF'), away: T('WSH') },
    { id: '204', round: 2, date: far(103), status: 'pre', home: T('PHI'), away: T('DET') });
  const v2 = await call('GET', `/api/pickem/${pool.token}`);
  assert.equal(v2.json.schedule.bracketOpen, true);
  assert.equal(v2.json.schedule.field.length, 8);
  assert.deepEqual(v2.json.schedule.eliminated.sort(), ['BAL', 'BUF', 'GB', 'LAC', 'MIN', 'TB']);
  assert.equal(v2.json.entries.find(e => e.name === 'Dana').points, 5, 'DEN, PIT, HOU, PHI, DET right; TB wrong');
});

test('bracket picks are checked against the field and each other, then score by round', async () => {
  const post = (picks) => call('POST', `/api/pickem/${pool.token}/picks`, { body: { name: 'Dana', entryToken: danaToken, picks } });
  assert.equal((await post({ div: { 201: 'BUF' } })).status, 400, 'eliminated team');
  assert.equal((await post({ div: { 201: 'KC', 202: 'HOU', 203: 'SF', 204: 'DET' }, conf: ['KC', 'HOU'] })).status, 400, 'two AFC champions');
  assert.equal((await post({ div: { 201: 'KC', 202: 'HOU', 203: 'SF', 204: 'DET' }, conf: ['KC', 'PHI'] })).status, 400, 'PHI not among her divisional winners');
  assert.equal((await post({ div: { 201: 'KC', 202: 'HOU', 203: 'SF', 204: 'DET' }, conf: ['KC', 'DET'], sb: 'SF' })).status, 400, 'SB winner not a conference champion');
  const ok = await post({ div: { 201: 'KC', 202: 'HOU', 203: 'SF', 204: 'DET' }, conf: ['KC', 'DET'], sb: 'KC', sbTotal: 51 });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.score.max, 5 + 4 * 2 + 2 * 3 + 4);
  const pub = await call('GET', `/api/pickem/${pool.token}`);
  const dana = pub.json.entries.find(e => e.name === 'Dana');
  assert.deepEqual(dana.picks.div, {}, 'bracket hidden until the divisional kickoff');
  assert.equal(dana.picks.hidden, true);
  // Divisional kicks off: locked and public. KC and DET win; HOU and SF lose.
  const fin = (g, winHome, hs, as) => Object.assign(g, { date: new Date(Date.now() - 1800e3).toISOString(), status: 'post', home: { ...g.home, score: hs, winner: winHome }, away: { ...g.away, score: as, winner: !winHome } });
  fin(games[6], true, 27, 24); fin(games[7], false, 17, 20); fin(games[8], false, 10, 13); fin(games[9], false, 20, 31);
  assert.equal((await post({ sbTotal: 40 })).status, 423);
  const pub2 = await call('GET', `/api/pickem/${pool.token}`);
  const d2 = pub2.json.entries.find(e => e.name === 'Dana');
  assert.equal(d2.picks.div[201], 'KC');
  assert.equal(d2.points, 5 + 2 + 2, 'KC and DET right');
  assert.equal(d2.max, 9 + 3 + 3 + 4, 'both conference picks and the SB pick are still alive');
  // Conference round and Super Bowl: KC beats PIT, DET beats WSH, then DET wins the Super Bowl 30–27.
  games.push({ id: '301', round: 3, date: new Date(Date.now() - 900e3).toISOString(), status: 'post', home: T('KC', 24, true), away: T('PIT', 14) },
    { id: '302', round: 3, date: new Date(Date.now() - 900e3).toISOString(), status: 'post', home: T('DET', 35, true), away: T('WSH', 21) },
    { id: '401', round: 4, date: new Date(Date.now() - 600e3).toISOString(), status: 'post', home: T('KC', 27), away: T('DET', 30, true) });
  const pub3 = await call('GET', `/api/pickem/${pool.token}`);
  const d3 = pub3.json.entries.find(e => e.name === 'Dana');
  assert.equal(d3.points, 9 + 3 + 3, 'both champions right, SB wrong');
  assert.equal(d3.max, d3.points);
  assert.equal(d3.tiebreak, Math.abs(51 - 57));
  assert.equal(pub3.json.schedule.over, true);
});

test('admin: list, rename, delete an entry, delete the pool', async () => {
  const list = await call('GET', '/api/admin/pickem', { token: admin });
  assert.equal(list.json.pools.length, 1);
  assert.equal(list.json.pools[0].entries, 2);
  assert.equal((await call('PATCH', `/api/admin/pickem/${pool.id}`, { token: admin, body: { name: 'Renamed' } })).json.pool.name, 'Renamed');
  const other = (await call('POST', '/api/auth/signup', { body: { email: 'other@example.com', password: 'correct horse battery', displayName: 'Other', client: 'native' } })).json.token;
  assert.equal((await call('GET', `/api/admin/pickem/${pool.id}`, { token: other })).status, 404);
  const entries = (await call('GET', `/api/admin/pickem/${pool.id}`, { token: admin })).json.entries;
  assert.equal((await call('DELETE', `/api/admin/pickem/${pool.id}/entries/${entries[1].id}`, { token: admin })).status, 200);
  assert.equal((await call('GET', `/api/pickem/${pool.token}`)).json.entries.length, 1);
  assert.equal((await call('DELETE', `/api/admin/pickem/${pool.id}`, { token: admin })).status, 200);
  assert.equal((await call('GET', `/api/pickem/${pool.token}`)).status, 404);
});

test('helpers: schedule and scoring are pure', () => {
  assert.equal(conferenceOf('KC'), 'AFC'); assert.equal(conferenceOf('DET'), 'NFC');
  const s = describeSchedule([{ id: '1', round: 1, date: '2020-01-01T00:00:00Z', status: 'post', home: T('A', 10), away: T('B', 20, true) }], new Date('2020-01-02T00:00:00Z'));
  assert.equal(s.wc[0].winner, 'B'); assert.equal(s.wc[0].locked, true); assert.deepEqual(s.eliminated, ['A']);
  assert.deepEqual(scoreEntry({ wc: { 1: 'B' } }, s), { points: 1, max: 1, correct: 1, tiebreak: null });
});
