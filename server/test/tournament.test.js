import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  parseScoreboard, detectRound, currentSeason, projectedSchedule, scanDays, createTournamentService,
} from '../src/services/tournament.js';
import { EVENTS } from '../src/services/events.js';

const fixture = name => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

test('parses real First Four games (play-in) as round 0 with seeds and region', () => {
  const games = parseScoreboard(fixture('espn-first-four.json'), 2026);
  assert.equal(games.length, 2);
  for (const g of games) {
    assert.equal(g.round, 0);
    assert.equal(g.status, 'post');
    assert.ok(['Midwest', 'West'].includes(g.region));
    assert.equal(g.home.seed, g.away.seed, 'First Four pairs equal seeds');
  }
});

test('parses real Round of 64 and championship games', () => {
  const r1 = parseScoreboard(fixture('espn-round1.json'), 2026);
  assert.ok(r1.length > 0 && r1.every(g => g.round === 1));
  const [final] = parseScoreboard(fixture('espn-championship.json'), 2026);
  assert.equal(final.round, 6);
  const winner = final.home.winner ? final.home : final.away;
  assert.ok(winner.score > (final.home.winner ? final.away : final.home).score);
  assert.ok(final.home.logo === null || final.home.logo.startsWith('https://a.espncdn.com/'));
});

test('ignores non-tournament games and other seasons', () => {
  const data = fixture('espn-first-four.json');
  const other = structuredClone(data.events[0]);
  other.id = 'x1';
  other.competitions[0].tournamentId = 99;
  other.competitions[0].notes = [{ headline: 'NIT - First Round' }];
  data.events.push(other);
  assert.equal(parseScoreboard(data, 2026).length, 2);
  assert.equal(parseScoreboard(fixture('espn-first-four.json'), 2027).length, 0);
});

test('round detection tolerates wording changes', () => {
  assert.equal(detectRound("NCAA Men's Basketball Championship - South Region - First Four"), 0);
  assert.equal(detectRound('... - East Region - Round of 64'), 1);
  assert.equal(detectRound('... - 2nd Round'), 2);
  assert.equal(detectRound('... - Regional Semifinal'), 3);
  assert.equal(detectRound('... - Elite Eight'), 4);
  assert.equal(detectRound('... - National Semifinal'), 5);
  assert.equal(detectRound("NCAA Men's Basketball Championship - National Championship"), 6);
  assert.equal(detectRound('Regular season'), null);
});

test('season rolls over after the title game', () => {
  assert.equal(currentSeason(new Date('2026-12-15T12:00:00Z')), 2027);
  assert.equal(currentSeason(new Date('2027-03-20T12:00:00Z')), 2027);
  assert.equal(currentSeason(new Date('2027-05-01T12:00:00Z')), 2028);
});

test('projected schedule: known years and formula for future years', () => {
  assert.deepEqual(projectedSchedule(2026), { firstFour: '2026-03-17', championship: '2026-04-06' });
  const p = projectedSchedule(2031); // formula path
  assert.equal(new Date(p.championship + 'T12:00:00Z').getUTCDay(), 1, 'title game on a Monday');
  assert.ok(scanDays(2027).includes('2027-03-16') && scanDays(2027).includes('2027-04-05'));
});

test('service: per-day fetch, merge, real tipoff and lock, stale-on-error', async () => {
  const ff = fixture('espn-first-four.json');
  const calls = [];
  let fail = false;
  const fetchImpl = async url => {
    calls.push(url);
    if (fail) throw new Error('down');
    const day = url.match(/dates=(\d+)/)[1];
    return { ok: true, json: async () => (day === '20260317' ? ff : { events: [] }) };
  };
  let t = new Date('2026-03-18T12:00:00Z');
  const svc = createTournamentService({ fetchImpl, clock: () => t });
  const out = await svc.get(2026);
  assert.ok(calls.every(u => !u.includes('-2026'))); // never a date range
  assert.equal(out.source, 'espn');
  assert.equal(out.games.length, 2);
  const earliest = ff.events.map(e => new Date(e.date).toISOString()).sort()[0];
  assert.equal(out.tipoff, earliest); // earliest real game, not the projection
  assert.equal(out.locked, true);

  fail = true;
  t = new Date('2026-03-19T12:00:00Z'); // caches expired → refetch fails → stale data served
  const again = await svc.get(2026);
  assert.equal(again.games.length, 2);
});

test('service: projected tipoff before the bracket exists', async () => {
  const svc = createTournamentService({
    fetchImpl: async () => ({ ok: true, json: async () => ({ events: [] }) }),
    clock: () => new Date('2026-12-15T12:00:00Z'),
  });
  const out = await svc.get(2027);
  assert.equal(out.source, 'projected');
  assert.equal(out.tipoff, '2027-03-16T22:40:00.000Z');
  assert.equal(out.locked, false);
  assert.equal(out.phases.length, 7);
});

test('placeholder games with timeValid:false never set an early tipoff', async () => {
  const { resolveTipoff } = await import('../src/services/tournament.js');
  const placeholder = { date: '2027-03-16T04:00:00.000Z', timeValid: false };
  assert.equal(resolveTipoff([placeholder], 2027), '2027-03-16T22:40:00.000Z');
  const real = { date: '2027-03-16T22:45:00.000Z', timeValid: true };
  assert.equal(resolveTipoff([placeholder, real], 2027), '2027-03-16T22:40:00.000Z');
  const earlyReal = { date: '2027-03-16T21:00:00.000Z', timeValid: true };
  assert.equal(resolveTipoff([placeholder, earlyReal], 2027), '2027-03-16T21:00:00.000Z');
  assert.equal(resolveTipoff([], 2027), '2027-03-16T22:40:00.000Z');
});

test('a quarter counts as complete during the break, so the halftime winner does not wait for the 3rd quarter', () => {
  const base = fixture('espn-superbowl-lx.json');
  const mk = (status) => {
    const d = JSON.parse(JSON.stringify(base));
    d.events[0].status = status;
    d.events[0].competitions[0].status = status;
    return EVENTS.superbowl.parse(d, 2025)[0];
  };
  // As ESPN sent it during Indiana at BYU, Dec 19 2026: the name never changed, only the text.
  const live = { period: 2, displayClock: '0:00', type: { id: '2', name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, description: 'In Progress', detail: 'End of 2nd Quarter', shortDetail: 'End of 2nd' } };
  const half = { period: 2, displayClock: '0:00', type: { id: '23', name: 'STATUS_HALFTIME', state: 'in', completed: false, description: 'Halftime', detail: 'Halftime', shortDetail: 'Halftime' } };
  const running = { period: 2, displayClock: '0:00', type: { id: '2', name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, description: 'In Progress', detail: '0:00 - 2nd Quarter', shortDetail: '0:00 - 2nd' } };
  assert.equal(mk(live).periodComplete, true);
  assert.equal(mk(half).periodComplete, true);
  assert.equal(mk(running).periodComplete, false, 'an untimed down can still be played at 0:00');
});
