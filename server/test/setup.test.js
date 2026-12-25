import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNameList, parseGridPaste, placeNames, findDuplicates, mergeSpellings, qrSvg, loadQr, filledCount, openCount, wontFitMessage } from '../../web/js/setup.js';

const empty = () => Array.from({ length: 10 }, () => Array(10).fill(''));

test('parseNameList reads lines, counts and comma lists', () => {
  assert.deepEqual(parseNameList('Sam Ortiz\n  Pat Kim x3\nJordan (2)\n4 Riley Chen\nCasey Moore, 2\n\n'), [
    { name: 'Sam Ortiz', count: 1 }, { name: 'Pat Kim', count: 3 }, { name: 'Jordan', count: 2 },
    { name: 'Riley Chen', count: 4 }, { name: 'Casey Moore', count: 2 },
  ]);
  assert.deepEqual(parseNameList('Sam, Pat ×2, Jordan, 3').map((e) => `${e.name}:${e.count}`), ['Sam:1', 'Pat:2', 'Jordan:3']);
  assert.deepEqual(parseNameList('1. Sam\n2) Pat\n- Jo\n• Lee').map((e) => e.name), ['Sam', 'Pat', 'Jo', 'Lee']);
  assert.deepEqual(parseNameList('Sam\tPat').map((e) => e.name), ['Sam', 'Pat']);
  assert.equal(parseNameList('x'.repeat(60))[0].name.length, 40);
  assert.equal(parseNameList('Big Spender x500')[0].count, 100);
});

test('placeNames fills only empty squares, in order or at random, and reports leftovers', () => {
  const g = empty(); g[0][0] = 'Keep';
  const r = placeNames(g, [{ name: 'A', count: 2 }, { name: 'B', count: 1 }]);
  assert.equal(r.grid[0][0], 'Keep');
  assert.deepEqual(r.grid[0].slice(1, 4), ['A', 'A', 'B']);
  assert.equal(r.placed, 3); assert.equal(r.openAfter, 96); assert.equal(g[0][1], '', 'input not mutated');

  const full = placeNames(empty(), [{ name: 'Z', count: 100 }, { name: 'Late', count: 2 }]);
  assert.equal(filledCount(full.grid), 100);
  assert.deepEqual(full.left, ['Late', 'Late']);

  let i = 0;
  const rnd = placeNames(empty(), [{ name: 'A', count: 1 }], { random: true, rand: (n) => (i++ === 0 ? 0 : n - 1) });
  assert.equal(filledCount(rnd.grid), 1);
  assert.notEqual(rnd.grid[0][0], 'A', 'random placement shuffles the open squares');
});

test('findDuplicates groups spellings of the same name; mergeSpellings unifies them', () => {
  const g = empty();
  g[0][0] = 'Sam Ortiz'; g[0][1] = 'Sam Ortiz'; g[1][0] = 'sam ortiz'; g[2][2] = 'Sam  Ortiz.'; g[3][3] = 'José'; g[3][4] = 'Jose'; g[4][4] = 'Pat';
  const d = findDuplicates(g);
  assert.equal(d.length, 2);
  assert.equal(d[0].best, 'Sam Ortiz');
  const m = mergeSpellings(g, d[0].key, 'Sam Ortiz');
  assert.equal(m[1][0], 'Sam Ortiz'); assert.equal(m[2][2], 'Sam Ortiz'); assert.equal(m[4][4], 'Pat');
  assert.equal(findDuplicates(m).length, 1);
});

test('qrSvg returns a self-contained SVG with no markup from its input', async () => {
  await loadQr();
  const svg = qrSvg('https://playsquarespool.com/#/s/abc', { title: 'Board <script>' });
  assert.match(svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
  assert.doesNotMatch(svg, /<script/);
  assert.ok(svg.includes('<path d="M'));
});

test('placeNames with start fills open squares from that square on, wrapping, never over names', () => {
  const g = empty(); g[9][8] = 'Keep'; g[0][0] = 'First';
  const r = placeNames(g, [{ name: 'A', count: 3 }], { start: [9, 7] });
  assert.equal(r.grid[9][7], 'A'); assert.equal(r.grid[9][8], 'Keep'); assert.equal(r.grid[9][9], 'A');
  assert.equal(r.grid[0][0], 'First'); assert.equal(r.grid[0][1], 'A', 'wraps to the first open square');
  assert.equal(openCount(r.grid), 95);
});

test('wontFitMessage says how many to remove', () => {
  assert.equal(wontFitMessage(12, 10), '12 names but only 10 open squares. Remove 2 names from the list, or clear some squares first.');
  assert.equal(wontFitMessage(2, 1), '2 names but only 1 open square. Remove 1 name from the list, or clear some squares first.');
});

test('parseGridPaste reads a whole 10×10 sheet, with or without digit headers; lists are not grids', () => {
  assert.equal(parseGridPaste('Sam\nPat x3\nJordan'), null);
  assert.equal(parseGridPaste('Sam, Pat, Jordan'), null);
  const cell = (r, c) => (r * 10 + c) % 3 ? `P${r}${c}` : '';
  const body = Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => cell(r, c)));
  // Tabs, no headers.
  const plain = parseGridPaste(body.map((row) => row.join('\t')).join('\n'));
  assert.deepEqual(plain.grid, body);
  assert.equal(plain.winDigits, null);
  assert.equal(plain.names, body.flat().filter(Boolean).length);
  // Commas with a header row (blank corner) and a header column, quoted cells with commas.
  const W = [3, 7, 0, 4, 9, 1, 6, 2, 8, 5], L = [0, 7, 3, 4, 1, 6, 9, 2, 5, 8];
  const csv = ['', ...W].join(',') + '\n' + body.map((row, r) => [L[r], ...row.map((v, c) => (r === 0 && c === 1 ? '"Kim, Pat"' : v))].join(',')).join('\n');
  const g = parseGridPaste(csv);
  assert.deepEqual(g.winDigits, W);
  assert.deepEqual(g.loseDigits, L);
  assert.equal(g.grid[0][1], 'Kim, Pat');
  assert.equal(g.grid[2][2], body[2][2]);
  // A header row of digits that repeats is not a header.
  const bad = ['', 1, 1, 1, 1, 1, 1, 1, 1, 1, 1].join('\t') + '\n' + body.map((row) => ['x', ...row].join('\t')).join('\n');
  assert.equal(parseGridPaste(bad).winDigits, null);
});
