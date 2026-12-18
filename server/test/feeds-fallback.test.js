import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createFeedService, mirrorsOf } from '../src/services/feeds.js';
import { parseNcaaScoreboard, overlayScores, teamMatch, ncaaUrl } from '../src/services/ncaa.js';

const fixture = name => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const espn = fixture('espn-cfp-2026.json');
const ncaa = fixture('ncaa-fbs-2026-12-18.json');
const BYU = '401874295'; // Indiana at BYU, Fri Dec 18 8pm ET

// A fetch that answers per host. `down` lists hosts that throw; `empty` ones that return no games.
function fakeFetch({ down = [], calls = [] } = {}) {
  return async (url) => {
    const host = new URL(url).host;
    calls.push(host);
    if (down.includes(host)) throw new Error(`${host} unreachable`);
    if (host === 'data.ncaa.com') return { ok: true, json: async () => ncaa };
    if (host === 'cdn.espn.com') return { ok: true, json: async () => ({ content: { sbData: espn } }) };
    return { ok: true, json: async () => espn };
  };
}
function memStore() {
  const m = new Map();
  return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v); } };
}
// Friday Dec 18 2026, 9pm ET: Indiana at BYU is in progress.
const GAME_NIGHT = new Date('2026-12-19T02:00:00Z');

test('mirrorsOf: both ESPN mirror hosts for a scoreboard URL, nothing for other hosts', () => {
  const m = mirrorsOf('https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?groups=80&dates=20261218');
  assert.deepEqual(m.map(x => new URL(x.url).host), ['site.web.api.espn.com', 'cdn.espn.com']);
  assert.match(m[1].url, /^https:\/\/cdn\.espn\.com\/core\/college-football\/scoreboard\?xhr=1&groups=80&dates=20261218$/);
  assert.deepEqual(m[1].unwrap({ content: { sbData: { events: [1] } } }), { events: [1] });
  assert.deepEqual(mirrorsOf('https://data.ncaa.com/x'), []);
});

test('failover: primary ESPN host down → a mirror answers, marked espn-mirror and fresh', async () => {
  const calls = [];
  const feeds = createFeedService({ fetchImpl: fakeFetch({ down: ['site.api.espn.com'], calls }), clock: () => GAME_NIGHT });
  const t = await feeds.get('cfp', 2026);
  assert.equal(t.games.length, 11);
  assert.equal(t.provider, 'espn-mirror');
  assert.equal(t.stale, false);
  assert.equal(t.delayed, false);
  assert.equal(t.partial, false);
  assert.ok(calls.includes('site.web.api.espn.com'));
  const s = await feeds.status('cfp', 2026);
  assert.equal(s.status, 'ok');
  assert.equal(s.source, 'espn-mirror');
  assert.match(s.message, /ESPN mirror/);
});

test('stale + delayed: ESPN was fine, then every host fails during a game → last scores, delayed flag', async () => {
  let clock = new Date('2026-12-19T01:30:00Z');
  const down = [];
  const feeds = createFeedService({ fetchImpl: fakeFetch({ down }), clock: () => clock });
  const fresh = await feeds.get('cfp', 2026);
  assert.equal(fresh.provider, 'espn');
  // Three minutes later the whole ESPN estate (and NCAA.com) is down.
  down.push('site.api.espn.com', 'site.web.api.espn.com', 'cdn.espn.com', 'data.ncaa.com');
  clock = new Date('2026-12-19T01:33:00Z');
  const t = await feeds.get('cfp', 2026, { force: true });
  assert.equal(t.games.length, 11, 'last good games are still served');
  assert.equal(t.stale, true);
  assert.equal(t.delayed, true, 'game day and stale for more than 90 s');
  assert.equal(t.provider, 'espn');
  assert.equal(t.freshAt, '2026-12-19T01:30:00.000Z');
  const s = await feeds.status('cfp', 2026);
  assert.equal(s.status, 'degraded');
  assert.equal(s.delayed, true);
  assert.match(s.message, /both failing.*3 min ago/);
});

test('NCAA takeover: ESPN estate down during a game → NCAA.com scores overlay the known games', async () => {
  let clock = new Date('2026-12-19T01:30:00Z');
  const down = [];
  const calls = [];
  const feeds = createFeedService({ fetchImpl: fakeFetch({ down, calls }), clock: () => clock });
  await feeds.get('cfp', 2026);
  down.push('site.api.espn.com', 'site.web.api.espn.com', 'cdn.espn.com');
  clock = new Date('2026-12-19T01:33:00Z');
  const t = await feeds.get('cfp', 2026, { force: true });
  assert.equal(t.provider, 'ncaa');
  assert.equal(t.stale, true);
  assert.equal(t.delayed, false, 'scores are live again, just from the backup');
  assert.ok(calls.includes('data.ncaa.com'));
  const byu = t.games.find(g => g.id === BYU);
  assert.equal(byu.status, 'in');
  assert.equal(byu.home.score, 17);
  assert.equal(byu.away.score, 24);
  assert.equal(byu.period, 3);
  assert.equal(byu.provider, 'ncaa');
  // Tomorrow's and other games keep ESPN's values.
  const tenn = t.games.find(g => g.id === '401874296');
  assert.equal(tenn.status, 'pre');
  assert.equal(tenn.provider, undefined);
  const s = await feeds.status('cfp', 2026);
  assert.equal(s.status, 'degraded');
  assert.match(s.message, /NCAA\.com/);
  assert.equal(s.provider, 'NCAA.com (backup)');
});

test('snapshot: a clean load is written to the store; a fresh process with ESPN down reads it back', async () => {
  const store = memStore();
  const good = createFeedService({ fetchImpl: fakeFetch(), clock: () => GAME_NIGHT, store });
  await good.get('cfp', 2026);
  await new Promise(r => setImmediate(r)); // save is fire-and-forget
  const snap = store.m.get('feed:snapshot:cfp|2026');
  assert.ok(snap, 'snapshot written');
  assert.equal(snap.games.length, 11);
  assert.equal(snap.at, GAME_NIGHT.toISOString());

  // New process, nothing in memory, everything down: the snapshot keeps ids and the schedule.
  const later = new Date('2026-12-19T02:10:00Z');
  const down = ['site.api.espn.com', 'site.web.api.espn.com', 'cdn.espn.com', 'data.ncaa.com'];
  const cold = createFeedService({ fetchImpl: fakeFetch({ down }), clock: () => later, store });
  const t = await cold.get('cfp', 2026);
  assert.equal(t.games.length, 11);
  assert.equal(t.provider, 'snapshot');
  assert.equal(t.stale, true);
  assert.equal(t.partial, true);
  assert.equal(t.freshAt, GAME_NIGHT.toISOString());
  assert.equal(t.delayed, true);
  assert.ok(t.games.find(g => g.id === BYU), 'board game ids survive');
  const s = await cold.status('cfp', 2026);
  assert.equal(s.status, 'degraded');
  assert.equal(s.source, 'snapshot');

  // Snapshot plus NCAA.com reachable: live scores on top of the saved schedule.
  const warm = createFeedService({ fetchImpl: fakeFetch({ down: down.slice(0, 3) }), clock: () => later, store });
  const w = await warm.get('cfp', 2026);
  assert.equal(w.provider, 'ncaa');
  assert.equal(w.games.find(g => g.id === BYU).away.score, 24);
});

test('no snapshot, nothing cached, everything down → projected schedule, status error', async () => {
  const down = ['site.api.espn.com', 'site.web.api.espn.com', 'cdn.espn.com', 'data.ncaa.com'];
  const feeds = createFeedService({ fetchImpl: fakeFetch({ down }), clock: () => GAME_NIGHT, store: memStore() });
  const t = await feeds.get('cfp', 2026);
  assert.equal(t.games.length, 0);
  assert.equal(t.provider, null);
  assert.equal(t.source, 'projected');
  const s = await feeds.status('cfp', 2026);
  assert.equal(s.status, 'error');
});

test('NCAA parser: states, scores, periods and the day URL', () => {
  assert.equal(ncaaUrl('football', '2026-12-18'), 'https://data.ncaa.com/casablanca/scoreboard/football/fbs/2026/12/18/scoreboard.json');
  assert.equal(ncaaUrl('basketball', '2027-03-19'), 'https://data.ncaa.com/casablanca/scoreboard/basketball-men/d1/2027/03/19/scoreboard.json');
  assert.equal(ncaaUrl('hockey', '2026-12-18'), null);
  const games = parseNcaaScoreboard(ncaa);
  assert.equal(games.length, 3);
  const [live, fin, pre] = games;
  assert.deepEqual([live.status, live.period, live.periodComplete, live.statusText], ['in', 3, false, '3rd 08:12']);
  assert.deepEqual([live.home.score, live.away.score, live.home.names.short], [17, 24, 'BYU']);
  assert.equal(live.date, '2026-12-19T01:00:00.000Z');
  assert.deepEqual([fin.status, fin.home.winner, fin.statusText], ['post', true, 'FINAL']);
  assert.deepEqual([pre.status, pre.home.score, pre.period], ['pre', null, null]);
  assert.equal(parseNcaaScoreboard(null).length, 0);
  assert.equal(parseNcaaScoreboard({ games: [{ game: { gameState: 'live' } }] }).length, 0, 'sides required');
});

test('NCAA overlay: exact names match, Texas never takes Texas Tech, finals never regress', () => {
  const tex = { names: { short: 'Texas', seo: 'texas', full: 'University of Texas at Austin' } };
  const ttu = { names: { short: 'Texas Tech', seo: 'texas-tech', full: 'Texas Tech University' } };
  assert.equal(teamMatch(tex, { short: 'Texas', name: 'Texas Longhorns', abbr: 'TEX' }), 2);
  assert.equal(teamMatch(tex, { short: 'Texas Tech', name: 'Texas Tech Red Raiders', abbr: 'TTU' }), 1, 'prefix only');
  assert.equal(teamMatch(ttu, { short: 'Texas', name: 'Texas Longhorns', abbr: 'TEX' }), 0);
  assert.equal(teamMatch({ names: { short: 'Kennesaw St.' } }, { short: 'Kennesaw St', name: 'Kennesaw State Owls', abbr: 'KENN' }), 2, 'punctuation ignored');

  const games = [
    { id: 'a', status: 'pre', home: { short: 'Texas', name: 'Texas Longhorns', abbr: 'TEX', score: 0 }, away: { short: 'Boise St', name: 'Boise State Broncos', abbr: 'BOIS', score: 0 } },
    { id: 'b', status: 'post', statusText: 'Final', period: 4, home: { short: 'Miami', name: 'Miami Hurricanes', abbr: 'MIA', score: 20, winner: false }, away: { short: 'Texas Tech', name: 'Texas Tech Red Raiders', abbr: 'TTU', score: 27, winner: true } },
    { id: 'c', status: 'pre', home: { short: 'BYU', name: 'BYU Cougars', abbr: 'BYU', score: 0 }, away: { short: 'Indiana', name: 'Indiana Hoosiers', abbr: 'IU', score: 0 } },
  ];
  const n = parseNcaaScoreboard(ncaa);
  // Make the Texas Tech–Texas NCAA game live so a regression would be visible.
  n[1].status = 'in'; n[1].statusText = '4th 02:00';
  const touched = overlayScores(games, n);
  assert.deepEqual(touched, ['c'], 'only Indiana at BYU matched both sides');
  assert.equal(games[0].status, 'pre', 'Texas–Boise St left alone: Boise is not in the NCAA file');
  assert.equal(games[1].status, 'post', 'a final is never moved back to live');
  assert.equal(games[2].home.score, 17);
  assert.equal(games[2].away.winner, false, 'no winner while live');

  // Home/away flipped between providers still matches, and a final sets the winner.
  const flipped = [{ id: 'd', status: 'in', home: { short: 'Texas', name: 'Texas Longhorns', abbr: 'TEX', score: 7 }, away: { short: 'Texas Tech', name: 'Texas Tech Red Raiders', abbr: 'TTU', score: 7 } }];
  assert.deepEqual(overlayScores(flipped, parseNcaaScoreboard(ncaa)), ['d']);
  assert.deepEqual([flipped[0].status, flipped[0].home.score, flipped[0].away.score, flipped[0].away.winner], ['post', 28, 31, true]);
});
