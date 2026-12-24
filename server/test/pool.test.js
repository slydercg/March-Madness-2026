import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBoardResults, squareFor, poolTotal, DEFAULT_PAYOUTS, buildActivity, bonusAmounts } from '../src/services/pool.js';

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
  assert.ok(items.some(i => i.type === 'draw' && i.text === 'Numbers drawn at random by the app'));
});

test('activity log describes claims, hand-typed numbers and settings; hides names when asked', () => {
  const rows = [
    { action: 'board.update', at: '2026-03-10T00:00:01Z', actor: 'Alice', detail: { fields: ['grid'], cellCount: 3,
      cells: [{ r: 0, c: 0, from: '', to: 'Pat R.' }, { r: 0, c: 1, from: '', to: 'Pat R.' }, { r: 1, c: 0, from: 'Sam', to: '' }] } },
    { action: 'board.update', at: '2026-03-10T00:00:02Z', actor: 'Alice', detail: { fields: ['winDigits', 'loseDigits'] } },
    { action: 'board.settings_changed', at: '2026-03-10T00:00:03Z', detail: { fields: ['hideNames', 'claimsCloseMin'], hideNames: 'drawn', claimsCloseMin: 120 } },
    { action: 'share.create', at: '2026-03-10T00:00:04Z', detail: {} },
    { action: 'board.payments', at: '2026-03-10T00:00:05Z', detail: { fields: ['squares', '2 squares'] } },
  ];
  const items = buildActivity([], rows, '2099-03-17T22:40:00Z', Date.parse('2026-03-11T00:00:00Z'), 'tipoff', { role: 'link' });
  const texts = items.map(i => i.text);
  assert.ok(texts.includes('The organizer added Pat R. to 2 squares; removed Sam from 1 square'), texts.join('\n'));
  assert.ok(texts.includes('The organizer typed the numbers in by hand'));
  assert.equal(items.find(i => /typed the numbers/.test(i.text)).type, 'override');
  assert.ok(texts.includes('The organizer changed board settings: names hidden until the draw; square requests close 2 hours before kickoff'));
  assert.ok(texts.includes('The organizer marked 2 squares paid or unpaid'));
  assert.ok(!texts.some(t => /share link/.test(t)), 'housekeeping stays private');
  // Admins see who; a board hiding names keeps them out of the log.
  const admin = buildActivity([], rows, '2099-03-17T22:40:00Z', Date.now(), 'tipoff', { role: 'admin' }).map(i => i.text);
  assert.ok(admin.includes('Alice added Pat R. to 2 squares; removed Sam from 1 square'));
  const hidden = buildActivity([], rows, '2099-03-17T22:40:00Z', Date.now(), 'tipoff', { role: 'link', hideNames: true }).map(i => i.text);
  assert.ok(hidden.includes('The organizer added names to 2 squares, cleared 1 square'));
  assert.ok(!hidden.some(t => /Pat R\.|Sam/.test(t)));
});

test('bonus rules: the reverse square and touching squares share each payout', () => {
  const b = structuredClone(board);
  b.payouts.rules = { reverse: { enabled: true, percent: 50 }, touching: { enabled: true, percent: 10 } };
  // 75-61: win 5 → col 0, lose 1 → row 0 (a corner: only two touching squares).
  const { results, leaderboard, totals } = computeBoardResults(b, [game('a', 0, 'post', 75, 61, true)]);
  const r = results[0];
  assert.equal(r.prize, 10);
  const rev = r.extras.find(x => x.kind === 'reverse');
  // Reverse: col digit 1 → col 7, row digit 5 → row 8.
  assert.deepEqual([rev.row, rev.col, rev.holder, rev.prize], [8, 7, 'P87', 5]);
  const touch = r.extras.filter(x => x.kind === 'touching');
  assert.deepEqual(touch.map(x => x.holder).sort(), ['P01', 'P10']);
  assert.ok(touch.every(x => x.prize === 1));
  assert.equal(totals.paid, 10 + 5 + 1 + 1);
  assert.equal(leaderboard.find(p => p.name === 'P87').total, 5);
  // Live games carry the squares but no prize yet.
  const live = computeBoardResults(b, [game('b', 1, 'in', 14, 7)]).results[0];
  assert.ok(live.extras.length >= 3);
  assert.ok(live.extras.every(x => x.prize === null));
});

test('bonus rules: no reverse when both digits match; pool total counts the maximum', () => {
  const b = structuredClone(board);
  b.payouts.rules = { reverse: { enabled: true, percent: 50 } };
  const { results } = computeBoardResults(b, [game('a', 6, 'post', 77, 67, true)]); // 7–7
  assert.equal(results[0].extras.length, 0);
  // Default NCAA pool is $1,500; each unit's bonus is rounded to whole dollars on its own.
  const counts = { 0: 4, 1: 32, 2: 16, 3: 8, 4: 4, 5: 2, 6: 1 };
  const expect = (rules) => Object.entries(b.payouts.rounds).reduce((t, [k, c]) => {
    const x = bonusAmounts(c.amount, rules);
    return t + (c.amount + x.reverse + 4 * x.touching) * counts[k];
  }, 0);
  assert.equal(poolTotal(b.payouts), expect(b.payouts.rules));
  assert.ok(poolTotal(b.payouts) > 1500 * 1.49 && poolTotal(b.payouts) < 1500 * 1.51);
  b.payouts.rules.touching = { enabled: true, percent: 10 };
  assert.equal(poolTotal(b.payouts), expect(b.payouts.rules));
  const feed = buildActivity(computeBoardResults(b, [game('a', 0, 'post', 75, 61, true)]).results, [], '2000-01-01T00:00:00Z', Date.now());
  assert.ok(feed.some(i => /reverse square/.test(i.text)));
  assert.ok(feed.some(i => /touching square/.test(i.text)));
});
