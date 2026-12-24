// Scores entered by hand by the organizer (docs/API.md "Scores"): they replace the feed for
// that game, pay the board, reach the activity log, and can be reverted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { fileURLToPath } from 'node:url';
import { eventDef, getEvent, pickGame, gameOption } from '../src/services/events.js';
import { overrideGame, applyOverrides, quarterUnits } from '../src/services/pool.js';

const team = (name, score, linescores = []) => ({ name, short: name, abbr: name.slice(0, 3).toUpperCase(), seed: null, logo: null, score, winner: false, linescores });
// One NFL game, kicked off long ago but with the feed stuck at "pre" (the failure this covers).
const games = [{ id: '900', date: '2000-01-10T00:30:00.000Z', timeValid: true, round: 16, name: 'Week 16', status: 'pre', statusText: '', period: 0, periodComplete: false,
  home: team('Eagles', null), away: team('Texans', null) }];
const ncaaGames = [{ id: '700', date: '2000-03-20T00:30:00.000Z', timeValid: true, round: 1, status: 'in', statusText: '2nd half', period: 2, periodComplete: false,
  home: team('Duke', 40), away: team('Vermont', 38) }];
let tipoff = '2000-01-10T00:30:00.000Z';
const tournament = {
  async get(ev = 'nflgame') {
    const list = ev === 'ncaam' ? ncaaGames : games;
    return { event: ev, season: 2026, source: 'espn', tipoff, locked: Date.now() >= Date.parse(tipoff), games: list, rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() };
  },
  async forBoard(ev, season, gameId) {
    const t = await this.get(ev);
    if (!getEvent(ev).singleGame) return t;
    const g = pickGame(t.games, gameId);
    return { ...t, games: [g], game: g, tipoff: g.date, locked: Date.now() >= Date.parse(g.date) };
  },
  async tipoff(ev, season, gameId) { return (await this.forBoard(ev, season, gameId)).tipoff; },
  async describe(ev, season, gameId) {
    const def = eventDef(ev, season);
    if (getEvent(ev).singleGame) { def.gameOptions = games.map(g => gameOption(getEvent(ev), g)); def.game = gameOption(getEvent(ev), pickGame(games, gameId)); }
    return def;
  },
  async status(ev) { return { event: ev, status: 'ok', gamesFound: 1, tipoff }; },
};

let server, base, db;
before(async () => {
  db = openDb(':memory:');
  server = createApp({ db, tournament, webRoot: fileURLToPath(new URL('../../web', import.meta.url)) }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, path, { token, body, headers = {} } = {}) {
  const h = { 'X-Requested-With': 'fetch', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('overrideGame: cumulative scores become a feed-shaped game that the quarter scorer understands', () => {
  const g = games[0];
  const live = overrideGame(g, { periods: [{ home: 7, away: 3 }, { home: 14, away: 10 }], final: false, quarters: true });
  assert.equal(live.status, 'in');
  assert.equal(live.statusText, 'End of 2nd quarter');
  assert.deepEqual(live.home.linescores, [7, 7]);
  assert.deepEqual(live.away.linescores, [3, 7]);
  assert.deepEqual(quarterUnits(live).map(u => [u.key, u.done, u.home, u.away]), [['q1', true, 7, 3], ['q2', true, 14, 10]]);
  const fin = overrideGame(g, { periods: [{ home: 7, away: 3 }, { home: 14, away: 10 }, { home: 21, away: 10 }, { home: 24, away: 17 }], final: true, quarters: true });
  assert.equal(fin.status, 'post');
  assert.equal(fin.home.winner, true);
  assert.deepEqual(quarterUnits(fin).map(u => u.key), ['q1', 'q2', 'q3', 'final']);
  assert.equal(applyOverrides(games, {})[0], games[0], 'no override: same games');
});

let admin, boardId;
const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
test('setup: a locked single-game board with a stuck feed', async () => {
  tipoff = '2099-01-01T00:00:00.000Z';
  games[0].date = tipoff;
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'org@example.com', password: 'correct horse battery', displayName: 'Org', client: 'native', firstBoard: { name: 'Week 16 Board', event: 'nflgame' } } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
  const grid = Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => `P${r}${c}`));
  const r = await call('PATCH', `/api/admin/boards/${boardId}`, { token: admin, body: { grid, winDigits: digits, loseDigits: digits } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  // Entering a score before kickoff is refused.
  assert.equal((await call('PUT', `/api/admin/boards/${boardId}/scores/900`, { token: admin, body: { periods: [{ home: 7, away: 3 }], final: false } })).status, 400);
  tipoff = '2000-01-10T00:30:00.000Z';
  games[0].date = tipoff;
});

test('an organizer-entered score pays the board, shows on the view and the log, and reverts', async () => {
  const bad = await call('PUT', `/api/admin/boards/${boardId}/scores/900`, { token: admin, body: { periods: [{ home: 7, away: 3 }, { home: 6, away: 10 }], final: false } });
  assert.equal(bad.status, 400, 'scores cannot go down');
  assert.equal((await call('PUT', `/api/admin/boards/${boardId}/scores/900`, { token: admin, body: { periods: [{ home: 7, away: 3 }], final: true } })).status, 400, 'a final needs four quarters');
  assert.equal((await call('PUT', `/api/admin/boards/${boardId}/scores/999`, { token: admin, body: { periods: [{ home: 7, away: 3 }], final: false } })).status, 400, 'unknown game');

  const half = await call('PUT', `/api/admin/boards/${boardId}/scores/900`, { token: admin, body: { periods: [{ home: 7, away: 3 }, { home: 14, away: 10 }], final: false, note: 'Feed stuck at kickoff' } });
  assert.equal(half.status, 200, JSON.stringify(half.json));
  const g = half.json.games[0];
  assert.equal(g.status, 'in');
  assert.equal(g.home.score, 14);
  assert.deepEqual(g.override, { at: g.override.at, final: false, note: 'Feed stuck at kickoff' });
  assert.equal(half.json.feed.overridden, 1);
  // Q1 and halftime paid: home digit across (col), away digit down (row); digits are identity.
  assert.deepEqual(half.json.results.filter(r => r.prize != null).map(r => [r.payoutKey, r.holder]), [['q1', 'P37'], ['q2', 'P04']]);
  assert.ok(half.json.activity.some(a => a.type === 'override' && /entered the score by hand for Texans at Eagles/.test(a.text)), JSON.stringify(half.json.activity.slice(0, 3)));

  // Final: all four quarters.
  const fin = await call('PUT', `/api/admin/boards/${boardId}/scores/900`, { token: admin, body: { periods: [{ home: 7, away: 3 }, { home: 14, away: 10 }, { home: 21, away: 10 }, { home: 24, away: 17 }], final: true } });
  assert.equal(fin.status, 200, JSON.stringify(fin.json));
  assert.equal(fin.json.games[0].status, 'post');
  assert.equal(fin.json.results.filter(r => r.prize != null).length, 4);
  assert.equal(fin.json.board.past, true, 'a hand-entered final closes the pool');

  // Revert: back to what the feed says (nothing).
  const rev = await call('DELETE', `/api/admin/boards/${boardId}/scores/900`, { token: admin });
  assert.equal(rev.status, 200);
  assert.equal(rev.json.games[0].status, 'pre');
  assert.equal(rev.json.games[0].override, undefined);
  assert.equal(rev.json.results.length, 0);
  assert.ok(rev.json.activity.some(a => /switched Texans at Eagles back to the live score feed/.test(a.text)));
});

test('final-score events take one score only', async () => {
  tipoff = '2099-03-20T00:30:00.000Z';
  const c = await call('POST', '/api/admin/boards', { token: admin, body: { name: 'Bracket Board', event: 'ncaam' } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const id = c.json.board.id;
  await call('PATCH', `/api/admin/boards/${id}`, { token: admin, body: { winDigits: digits, loseDigits: digits } });
  tipoff = '2000-03-20T00:30:00.000Z';
  assert.equal((await call('PUT', `/api/admin/boards/${id}/scores/700`, { token: admin, body: { periods: [{ home: 40, away: 38 }, { home: 70, away: 65 }], final: true } })).status, 400);
  const r = await call('PUT', `/api/admin/boards/${id}/scores/700`, { token: admin, body: { periods: [{ home: 71, away: 65 }], final: true } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const res = r.json.results.find(x => x.gameId === '700');
  assert.equal(res.status, 'post');
  assert.deepEqual([res.winScore, res.loseScore], [71, 65]);
  assert.equal(r.json.games[0].statusText, 'Final');
});
