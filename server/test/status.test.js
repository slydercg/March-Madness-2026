import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardStatus, winningsFor, shareRouteFrom } from '../../web/js/status.js';

const grid = (n) => Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => (r * 10 + c < n ? `P${(r * 10 + c) % 7}` : '')));
const D = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const v = (o = {}) => ({
  board: { grid: grid(100), winDigits: D, loseDigits: D, locked: false, tipoff: '2099-01-01T00:00:00Z', ...o.board },
  totals: { gamesLive: 0, ...o.totals }, games: o.games || [], leaderboard: o.leaderboard || [],
});

test('boardStatus walks setup → ready → live / playing → final', () => {
  assert.equal(boardStatus(v({ board: { grid: grid(87) } })).key, 'setup');
  assert.equal(boardStatus(v({ board: { winDigits: null } })).key, 'setup');
  assert.equal(boardStatus(v()).key, 'ready');
  assert.equal(boardStatus(v({ board: { locked: true }, totals: { gamesLive: 1 } })).key, 'live');
  const next = boardStatus(v({ board: { locked: true }, games: [{ status: 'pre', round: 2, date: '2099-02-01T00:00:00Z' }, { status: 'pre', round: 1, date: '2099-01-20T00:00:00Z' }] }));
  assert.deepEqual([next.key, next.at], ['playing', '2099-01-20T00:00:00Z']);
  assert.equal(boardStatus(v({ board: { locked: true }, games: [{ status: 'post', round: 1 }] })).key, 'final');
});

test('winningsFor sums the leaderboard rows that match the chosen name', () => {
  const w = winningsFor(v({ leaderboard: [{ name: 'P1', total: 50, wins: 1 }, { name: 'P2', total: 25, wins: 1 }] }), ' p1 ');
  assert.deepEqual(w, { total: 50, wins: 1, squares: 15 });
  assert.equal(winningsFor(v(), ''), null);
});

test('shareRouteFrom accepts a full link or a bare token, and nothing else', () => {
  const t = 'xztJy8xEc6NAZnMS46Yee7cIiMSiZRCY1kpd5OgngAU';
  assert.equal(shareRouteFrom(`Here you go https://playsquarespool.com/#/s/${t} thanks`), `/s/${t}`);
  assert.equal(shareRouteFrom(t), `/s/${t}`);
  assert.equal(shareRouteFrom('https://evil.example/#/admin'), null);
  assert.equal(shareRouteFrom('hello'), null);
});
