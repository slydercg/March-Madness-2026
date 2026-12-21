import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EVENTS, cfpRound, parseFootball, projectedSuperBowl, eventDef } from '../src/services/events.js';
import { createFeedService } from '../src/services/feeds.js';
import { computeBoardResults, quarterUnits, poolTotal, emptyGrid } from '../src/services/pool.js';

const fixture = name => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const ID = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

test('CFP: real 2026–27 schedule parses to 11 playoff games in 4 rounds, other bowls skipped', () => {
  const games = EVENTS.cfp.parse(fixture('espn-cfp-2026.json'), 2026);
  assert.equal(games.length, 11);
  const per = {};
  for (const g of games) per[g.round] = (per[g.round] || 0) + 1;
  assert.deepEqual(per, { 1: 4, 2: 4, 3: 2, 4: 1 });
  assert.equal(cfpRound('College Football Playoff Quarterfinal at the Rose Bowl Presented by Prudential'), 2);
  assert.equal(cfpRound('Bucked Up LA Bowl'), null);
});

test('NFL: placeholder Wild Card games never set an early kickoff', async () => {
  const data = fixture('espn-nfl-wildcard-2026-placeholder.json');
  const fetchImpl = async (url) => ({ ok: true, json: async () => (/week=1&/.test(url) ? data : { events: [] }) });
  const feeds = createFeedService({ fetchImpl, clock: () => new Date('2026-12-15T12:00:00Z') });
  const t = await feeds.get('nfl', 2026);
  assert.equal(t.games.length, 6);
  assert.ok(t.games.every(g => g.timeValid === false && g.round === 1));
  // Placeholders are 05:00Z (midnight ET); the lock uses noon ET on that day instead.
  assert.equal(t.tipoff, '2027-01-16T17:00:00.000Z');
  assert.equal(t.locked, false);
});

test('Super Bowl: projected date is the second Sunday of February', () => {
  assert.equal(projectedSuperBowl(2025), '2026-02-08T23:30:00.000Z'); // Super Bowl LX, actual date
  assert.equal(projectedSuperBowl(2026), '2027-02-14T23:30:00.000Z');
  assert.equal(EVENTS.superbowl.seasonLabel(2025), 'Super Bowl LX · Feb 2026');
});

test('Super Bowl LX: quarter payouts use cumulative home/away scores', () => {
  const [game] = EVENTS.superbowl.parse(fixture('espn-superbowl-lx.json'), 2025);
  assert.equal(game.home.abbr, 'NE');
  assert.deepEqual(game.home.linescores, [0, 0, 0, 13]);
  assert.deepEqual(game.away.linescores, [3, 6, 3, 17]);
  const grid = emptyGrid();
  grid[3][0] = 'Q1 Quinn';   // home 0, away 3
  grid[9][0] = 'Half Hal';   // home 0, away 9
  grid[2][0] = 'Q3 Tess';    // home 0, away 12
  grid[9][3] = 'Final Fay';  // home 13, away 29
  const board = { event: 'superbowl', grid, winDigits: ID, loseDigits: ID, payouts: EVENTS.superbowl.defaultPayouts };
  const r = computeBoardResults(board, [game]);
  assert.deepEqual(r.results.map(x => [x.payoutKey, x.holder, x.prize]), [
    ['q1', 'Q1 Quinn', 200], ['q2', 'Half Hal', 200], ['q3', 'Q3 Tess', 200], ['final', 'Final Fay', 400],
  ]);
  assert.equal(r.totals.paid, 1000);
  assert.equal(r.totals.pool, 1000);
  assert.equal(poolTotal(EVENTS.superbowl.defaultPayouts, 'superbowl'), 1000);
});

test('Super Bowl live: halftime pays Q2; the 3rd quarter shows as in play; no final yet', () => {
  const base = { id: '1', round: 1, date: '2027-02-14T23:30:00Z' };
  const half = { ...base, status: 'in', period: 2, periodComplete: true,
    home: { score: 10, linescores: [7, 3] }, away: { score: 6, linescores: [3, 3] } };
  assert.deepEqual(quarterUnits(half).map(u => [u.key, u.done, u.home, u.away]), [['q1', true, 7, 3], ['q2', true, 10, 6]]);
  const q3 = { ...half, period: 3, periodComplete: false, home: { score: 17, linescores: [7, 3, 7] }, away: { score: 6, linescores: [3, 3, 0] } };
  assert.deepEqual(quarterUnits(q3).map(u => [u.key, u.done]), [['q1', true], ['q2', true], ['q3', false]]);
  const q4 = { ...q3, period: 4, home: { score: 20, linescores: [7, 3, 7, 3] }, away: { score: 6, linescores: [3, 3, 0, 0] } };
  assert.deepEqual(quarterUnits(q4).map(u => [u.key, u.done]), [['q1', true], ['q2', true], ['q3', true], ['final', false]]);
});

test('NFL playoffs: winner/loser squares paid per round', () => {
  const g = (id, round, h, a) => ({ id, round, status: 'post', date: '2027-01-17T00:00:00Z',
    home: { short: 'H', score: h, winner: h > a }, away: { short: 'A', score: a, winner: a > h } });
  const grid = emptyGrid();
  grid[7][4] = 'Wendy'; // 24–17
  const board = { event: 'nfl', grid, winDigits: ID, loseDigits: ID, payouts: EVENTS.nfl.defaultPayouts };
  const r = computeBoardResults(board, [g('a', 1, 24, 17), g('b', 4, 17, 24)]);
  assert.deepEqual(r.leaderboard[0], { name: 'Wendy', total: 475, wins: 2, byRound: { 1: 25, 4: 450 } });
});

test('Feed status: projected when ESPN has no games, error when ESPN is down', async () => {
  const empty = createFeedService({ fetchImpl: async () => ({ ok: true, json: async () => ({ events: [] }) }), clock: () => new Date('2026-12-15T12:00:00Z') });
  const s = await empty.status('superbowl');
  assert.equal(s.status, 'projected');
  assert.equal(s.tipoff, '2027-02-14T23:30:00.000Z');
  const down = createFeedService({ fetchImpl: async () => { throw new Error('offline'); }, clock: () => new Date('2026-12-15T12:00:00Z') });
  assert.equal((await down.status('cfp')).status, 'error');
  const cfp = createFeedService({ fetchImpl: async () => ({ ok: true, json: async () => fixture('espn-cfp-2026.json') }), clock: () => new Date('2026-12-15T12:00:00Z') });
  const c = await cfp.status('cfp');
  assert.equal(c.status, 'ok');
  assert.equal(c.gamesFound, 11);
  assert.equal(c.tipoff, '2026-12-19T01:00:00.000Z'); // IU @ BYU, Fri Dec 18, 8 PM ET
  assert.equal(c.seasonLabel, '2026–27 College Football Playoff');
});

test('Football seasons roll over after the playoffs, not on Jan 1', () => {
  assert.equal(EVENTS.cfp.currentSeason(new Date('2027-01-20T00:00:00Z')), 2026);
  assert.equal(EVENTS.cfp.currentSeason(new Date('2027-03-01T00:00:00Z')), 2027);
  assert.equal(EVENTS.superbowl.currentSeason(new Date('2027-02-14T00:00:00Z')), 2026);
  assert.equal(eventDef('superbowl', 2026).axisLabels.col, 'Home');
});

test('NCAA: a 12-game Opening Round (ESPN 2027 placeholders) changes the count, label and pool total', async () => {
  const { unitsFor } = await import('../src/services/events.js');
  const opening = Array.from({ length: 12 }, (_, i) => ({ id: `o${i}`, round: 0 }));
  const u = unitsFor('ncaam', opening);
  assert.deepEqual(u[0], { key: '0', label: 'Opening Round', count: 12 });
  assert.equal(poolTotal(EVENTS.ncaam.defaultPayouts, 'ncaam', opening), 1500 + 8 * 10);
  assert.equal(unitsFor('ncaam', opening.slice(0, 4))[0].label, 'First Four');
  assert.equal(eventDef('ncaam', 2027, {}, opening).rounds[0], 'Opening Round');
});

test('single CFP game: default pick is the National Championship; options list every playoff game', async () => {
  const { EVENTS, pickGame, gameOption, projectedCfpFinal } = await import('../src/services/events.js');
  const { readFileSync } = await import('node:fs');
  const data = JSON.parse(readFileSync(new URL('./fixtures/espn-cfp-2026.json', import.meta.url)));
  const ev = EVENTS.cfpgame;
  const games = ev.parse(data, 2026);
  assert.equal(games.length, 11);
  const def = pickGame(games);
  assert.equal(def.round, 4);
  assert.equal(gameOption(ev, def).roundLabel, 'National Championship');
  assert.equal(pickGame(games, games[0].id).id, games[0].id);
  assert.equal(pickGame(games, 'gone').round, 4, 'a game ESPN dropped falls back to the final');
  assert.equal(projectedCfpFinal(2026), '2027-01-12T00:30:00.000Z');
});

test('bowl game: every FBS bowl is pickable, CFP games keep their round, default is the next kickoff', async () => {
  const { EVENTS, pickGame, gameOption } = await import('../src/services/events.js');
  const { readFileSync } = await import('node:fs');
  const data = JSON.parse(readFileSync(new URL('./fixtures/espn-bowls-2026.json', import.meta.url)));
  const ev = EVENTS.bowlgame;
  const games = ev.parse(data, 2026);
  assert.equal(games.length, 47, 'every postseason game, not only the playoff');
  assert.equal(games.filter(g => g.round === 0).length, 36, 'the bowls outside the playoff');
  assert.equal(games.filter(g => g.round === 4).length, 1);
  const popTarts = games.find(g => /Pop-Tarts/.test(g.name));
  const o = gameOption(ev, popTarts);
  assert.equal(o.title, 'Pop-Tarts Bowl');
  assert.equal(o.roundLabel, 'Bowl game');
  assert.equal(o.teams, 'Oklahoma St at Clemson');
  assert.equal(gameOption(ev, games.find(g => g.round === 2)).title, 'Quarterfinals');
  // Default: the earliest game still to kick off (fixture pulled Dec 21: the Myrtle Beach Bowl).
  const next = pickGame(games, null, ev);
  assert.equal(next.status, 'pre');
  assert.equal(next.date, games.filter(g => g.status === 'pre').map(g => g.date).sort()[0]);
  assert.match(next.name, /Myrtle Beach/);
  assert.equal(pickGame(games, popTarts.id, ev).id, popTarts.id);
  // The same ESPN payload for the CFP event still yields only playoff games.
  assert.equal(EVENTS.cfpgame.parse(data, 2026).length, 11);
  assert.equal(EVENTS.bowlgame.requests(2026)[0].url, EVENTS.cfp.requests(2026)[0].url, 'shares the CFP request');
});

test('NFL game: weeks follow ESPN\'s calendar, requests cover this week and the next two', async () => {
  const { EVENTS, nflSlot, nflSlotStart, nflGameRequests, nflKickoff, gameOption, pickGame } = await import('../src/services/events.js');
  const { readFileSync } = await import('node:fs');
  // ESPN's 2026 calendar: Week 1 opens 2026-09-06T07Z, Week 2 2026-09-16T07Z, Week 15 2026-12-16T07Z,
  // Wild Card 2027-01-13T07Z, Super Bowl week 2027-02-10T07Z, off season from Feb 17.
  const at = (s) => new Date(s).getTime();
  assert.equal(nflKickoff(2026).toISOString(), '2026-09-11T00:20:00.000Z', 'Thursday Sep 10, 8:20 PM ET');
  assert.equal(nflSlotStart(2026, 1), at('2026-09-06T07:00:00Z'));
  assert.equal(nflSlotStart(2026, 2), at('2026-09-16T07:00:00Z'));
  assert.equal(nflSlotStart(2026, 15), at('2026-12-16T07:00:00Z'));
  assert.equal(nflSlotStart(2026, 19), at('2027-01-13T07:00:00Z'));
  assert.equal(nflSlotStart(2026, 23), at('2027-02-10T07:00:00Z'));
  assert.equal(nflSlot(2026, new Date('2026-12-22T01:15:00Z')), 15, 'the Week 15 Monday night game');
  assert.equal(nflSlot(2026, new Date('2026-08-01T00:00:00Z')), 0);
  assert.equal(nflSlot(2026, new Date('2027-03-01T00:00:00Z')), 24);
  const q = (d) => nflGameRequests(2026, new Date(d)).map(r => r.url.split('?')[1]);
  assert.deepEqual(q('2026-12-21T15:00:00Z'), ['seasontype=2&week=15&dates=2026', 'seasontype=2&week=16&dates=2026', 'seasontype=2&week=17&dates=2026']);
  assert.deepEqual(q('2026-08-01T00:00:00Z'), ['seasontype=2&week=1&dates=2026', 'seasontype=2&week=2&dates=2026', 'seasontype=2&week=3&dates=2026'], 'before the season: the opening weeks');
  assert.deepEqual(q('2027-01-10T00:00:00Z'), ['seasontype=2&week=18&dates=2026', 'seasontype=3&week=1&dates=2026', 'seasontype=3&week=2&dates=2026']);
  assert.deepEqual(q('2027-02-01T00:00:00Z'), ['seasontype=3&week=3&dates=2026', 'seasontype=3&week=5&dates=2026'], 'the Pro Bowl week has no game');
  assert.deepEqual(q('2027-03-01T00:00:00Z'), [], 'off season: nothing to pick');

  const ev = EVENTS.nflgame;
  const data = JSON.parse(readFileSync(new URL('./fixtures/espn-nfl-week16-2026.json', import.meta.url)));
  const games = ev.parse(data, 2026, ev.requests(2026, new Date('2026-12-24T15:00:00Z'))[0]);
  assert.equal(games.length, 16);
  assert.ok(games.every(g => g.round === 16));
  const first = pickGame(games, null, ev);
  const o = gameOption(ev, first);
  assert.equal(o.title, 'Week 16');
  assert.equal(o.teams, 'Texans at Eagles');
  assert.equal(ev.seasonLabel(2026), '2026 NFL season · single game');
  assert.equal(ev.currentSeason(new Date('2027-02-20T00:00:00Z')), 2026);
  assert.equal(ev.currentSeason(new Date('2027-03-01T00:00:00Z')), 2027);
});
