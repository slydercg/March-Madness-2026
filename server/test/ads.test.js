import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { parseHouseAds, pickUnit, createAdStats } from '../src/services/ads.js';

const quiet = { error() {} };
const ADS = parseHouseAds(JSON.stringify([
  { id: 'pizza', name: 'Tony’s Pizza', tagline: 'Two for one on game day', url: 'https://tonys.example', events: ['ncaam'], weight: 3 },
  { id: 'bank', name: 'Town Bank', url: 'https://bank.example', from: '2030-01-01T00:00:00Z' },
  { id: 'any', name: 'Any Event Co', url: 'https://any.example' },
]), quiet);

test('house ads parse strictly: bad entries drop the whole list, good ones keep defaults', () => {
  assert.equal(ADS.length, 3);
  assert.equal(ADS[0].weight, 3);
  assert.deepEqual(parseHouseAds('[{"id":"x","name":"X","url":"http://insecure.example"}]', quiet), []);
  assert.deepEqual(parseHouseAds('[{"id":"x","name":"X","url":"https://ok.example","image":"https://cdn.example/x.png"}]', quiet), []);
  assert.deepEqual(parseHouseAds('not json', quiet), []);
  assert.deepEqual(parseHouseAds('', quiet), []);
});

test('picking is per event and date window, stable for a board within a day, and spreads across boards', () => {
  const at = new Date('2027-03-20T12:00:00Z');
  const sb = pickUnit({ event: 'superbowl', boardId: 'b1', at, ads: ADS });
  assert.equal(sb.id, 'any'); // pizza is ncaam-only and the bank is not live yet
  const first = pickUnit({ event: 'ncaam', boardId: 'b1', at, ads: ADS });
  assert.deepEqual(pickUnit({ event: 'ncaam', boardId: 'b1', at: new Date('2027-03-20T23:00:00Z'), ads: ADS }), first);
  const seen = new Set(Array.from({ length: 40 }, (_, i) => pickUnit({ event: 'ncaam', boardId: 'board' + i, at, ads: ADS }).id));
  assert.deepEqual([...seen].sort(), ['any', 'pizza']);
  assert.equal(pickUnit({ event: 'ncaam', boardId: 'b1', at, ads: [] }), null); // no AdSense configured in tests
  assert.equal(pickUnit({ event: 'ncaam', boardId: 'b1', at: new Date('2031-01-01T00:00:00Z'), ads: ADS, client: 'native' }).kind, 'house');
});

test('stats add up per day and unit, and report totals', () => {
  const db = openDb(':memory:');
  const s = createAdStats(db);
  s.record({ unit: 'sponsor:b1', type: 'impression' });
  s.record({ unit: 'sponsor:b1', type: 'impression' });
  s.record({ unit: 'sponsor:b1', type: 'tap' });
  s.record({ unit: 'house:pizza', type: 'impression' }, new Date(Date.now() - 2 * 86400e3));
  assert.deepEqual(s.totals('sponsor:b1'), { impressions: 2, taps: 1 });
  assert.deepEqual(s.totals('nope'), { impressions: 0, taps: 0 });
  const rep = s.report(30);
  assert.deepEqual(rep.map(r => [r.unit, r.kind, r.impressions, r.taps]), [['sponsor:b1', 'sponsor', 2, 1], ['house:pizza', 'house', 1, 0]]);
  assert.equal(s.report(1).length, 1);
});

// ── HTTP ──────────────────────────────────────────────────────────────────
const tipoff = '2099-03-16T22:40:00.000Z';
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff, locked: false, games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); }, async tipoff() { return tipoff; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status() { return { status: 'ok' }; },
};
let server, base, admin, boardId;
before(async () => {
  const app = createApp({ db: openDb(':memory:'), tournament, webRoot: null });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'ads@example.com', password: 'correct horse battery', displayName: 'Ad', client: 'native', firstBoard: { name: 'Sponsored' } } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
});
after(() => server.close());
async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null), headers: res.headers };
}

test('the slot is empty with nothing configured; ads.txt and stats are hidden', async () => {
  const r = await call('GET', `/api/ads?event=ncaam&board=${boardId}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.unit, null);
  assert.equal((await call('GET', '/api/ads?event=nope')).status, 400);
  assert.equal((await fetch(base + '/ads.txt')).status, 404);
  assert.equal((await call('GET', '/api/ads/stats', { token: admin })).status, 404); // not an owner
  assert.equal((await call('GET', '/api/ads/stats')).status, 401);
});

test('sponsor views and taps count only once the board has a sponsor, and show up for the admin', async () => {
  const before = await call('POST', '/api/ads/events', { body: { unit: `sponsor:${boardId}`, type: 'impression' } });
  assert.equal(before.status, 202);
  assert.equal((await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json.sponsorStats, null);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/look`, { token: admin, body: { sponsor: { name: 'Tony’s Pizza', url: 'https://tonys.example' } } })).status, 200);
  for (const type of ['impression', 'impression', 'tap']) {
    assert.equal((await call('POST', '/api/ads/events', { body: { unit: `sponsor:${boardId}`, type } })).status, 202);
  }
  assert.equal((await call('POST', '/api/ads/events', { body: { unit: 'house:nope', type: 'tap' } })).status, 202);
  assert.equal((await call('POST', '/api/ads/events', { body: { unit: 'bogus unit', type: 'tap' } })).status, 400);
  const stats = (await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json.sponsorStats;
  assert.deepEqual(stats, { impressions: 2, taps: 1 }); // the one before the sponsor existed was ignored
});
