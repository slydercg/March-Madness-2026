import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBoardResults, squareFor, poolTotal, DEFAULT_PAYOUTS, buildActivity } from '../src/services/pool.js';

const grid = Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => `P${r}${c}`));
const board = {
  grid,
  winDigits: [5, 0, 8, 2, 7, 3, 9, 1, 6, 4],
  loseDigits: [1, 6, 4, 9, 0, 8, 2, 7, 5, 3],
  payouts: structuredClone(DEFAULT_PAYOUTS),
};
const team = (score, winner = false) => ({ name: 'T', short: 'T', abbr: 'T', score, winner });
const game = (id, round, status, home, away, hw) =>
  ({ id, round, status, date: '2026-03-20T00:00:00Z', home: team(home, hw === true), away: team(away, hw === false) });

test('square lookup uses winner last digit for column, loser for row', () => {
  const sq = squareFor(board, 75, 61); // win 5 → col 0, lose 1 → row 0
  assert.deepEqual([sq.row, sq.col, sq.holder], [0, 0, 'P00']);
  assert.equal(squareFor({ ...board, winDigits: null }, 75, 61), null);
});

test('final games pay the configured round amount; play-in (First Four) included', () => {
  const games = [
    game('a', 0, 'post', 75, 61, true),   // First Four → $10
    game('b', 1, 'post', 60, 72, false),  // away wins 72-60 → win 2 col 3, lose 0 row 4
    game('c', 6, 'post', 81, 79, true),   // championship $250
  ];
  const { results, leaderboard, totals } = computeBoardResults(board, games);
  assert.equal(results.length, 3);
  assert.equal(results[0].prize, 10);
  assert.equal(results[1].holder, 'P43');
  assert.equal(totals.paid, 10 + 10 + 250);
  assert.equal(leaderboard[0].total, 250);
});

test('disabled rounds and live games do not pay; live shows current leader', () => {
  const b = structuredClone(board);
  b.payouts.rounds[0].enabled = false;
  const { results, totals } = computeBoardResults(b, [
    game('a', 0, 'post', 75, 61, true),
    game('l', 2, 'in', 40, 33),
    game('z', 2, 'in', 0, 0),             // 0-0 tip is ignored
    game('p', 2, 'pre', null, null),
  ]);
  assert.equal(results.length, 2);
  assert.equal(results[0].prize, null);
  assert.equal(results[1].status, 'in');
  assert.equal(results[1].prize, null);
  assert.equal(totals.paid, 0);
});

test('pool total follows games per round and enabled flags', () => {
  assert.equal(poolTotal(DEFAULT_PAYOUTS), 4 * 10 + 32 * 10 + 16 * 15 + 8 * 30 + 4 * 50 + 2 * 105 + 250);
  const p = structuredClone(DEFAULT_PAYOUTS);
  p.rounds[0].enabled = false;
  assert.equal(poolTotal(p), poolTotal(DEFAULT_PAYOUTS) - 40);
});

test('activity feed lists results newest first and the lock event', () => {
  const { results } = computeBoardResults(board, [game('a', 1, 'post', 75, 61, true)]);
  const items = buildActivity(results, [{ action: 'board.digits_drawn', at: '2026-03-10T00:00:00Z' }],
    '2026-03-17T22:40:00Z', Date.parse('2026-03-21T00:00:00Z'));
  assert.equal(items[0].type, 'result');
  assert.match(items[0].text, /P00 wins \$10/);
  assert.ok(items.some(i => i.type === 'locked'));
  assert.ok(items.some(i => i.text === 'Numbers were drawn for the grid'));
});
