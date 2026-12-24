// The historical digit odds shipped with the web app (web/data/digits.json) and the module that
// reads them. The file is built from ESPN scoreboards by a one-off script; this keeps it honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tableFor, heatFor, heatBucket, pct, digitSummary } from '../../web/js/digits.js';

const data = JSON.parse(readFileSync(new URL('../../web/data/digits.json', import.meta.url), 'utf8'));
const sum = (t) => t.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);

test('digits.json: every table is 10×10 and adds up to the games counted', () => {
  for (const league of ['nfl', 'cfb', 'ncaa']) {
    const src = data[league];
    assert.ok(src.games > 100, `${league} has games`);
    assert.ok(src.seasons.length >= 5, `${league} spans seasons`);
    for (const axis of ['homeAway', 'winLose']) {
      if (!src[axis]) continue;
      for (const [k, t] of Object.entries(src[axis])) {
        assert.equal(t.length, 10, `${league}.${axis}.${k} rows`);
        t.forEach(row => assert.equal(row.length, 10));
        assert.equal(sum(t), src.games, `${league}.${axis}.${k} totals`);
      }
    }
  }
  // Winner/loser tables never have the loser's digit "beat" the winner's on a tie-free final: the
  // diagonal is possible (17-7) so no assertion there, but 0-7 must be the NFL's commonest final pair.
  const fin = heatFor(data, { id: 'nflgame', sport: 'football', axis: 'home-away', scoring: 'quarters' }, 'final');
  assert.equal(fin.rank[0][7], 1, 'away 0 / home 7 is the most common NFL final');
});

test('tableFor picks the league, axis and units an event needs', () => {
  const sb = tableFor(data, { id: 'superbowl', sport: 'football', axis: 'home-away', scoring: 'quarters' });
  assert.deepEqual([sb.league, sb.axis, sb.units], ['nfl', 'homeAway', ['q1', 'q2', 'q3', 'final']]);
  const cfp = tableFor(data, { id: 'cfp', sport: 'football', axis: 'win-lose', scoring: 'final' });
  assert.deepEqual([cfp.league, cfp.axis, cfp.units], ['cfb', 'winLose', ['final']]);
  const ncaa = tableFor(data, { id: 'ncaam', sport: 'basketball', axis: 'win-lose', scoring: 'final' });
  assert.deepEqual([ncaa.league, ncaa.axis, ncaa.units], ['ncaa', 'winLose', ['final']]);
  assert.equal(tableFor(null, { id: 'ncaam' }), null);
});

test('heatFor: probabilities sum to 1, ranks cover 1..100, unknown unit falls back to the last', () => {
  const h = heatFor(data, { id: 'nflgame', sport: 'football', axis: 'home-away', scoring: 'quarters' }, 'q2');
  assert.equal(h.unit, 'q2');
  assert.ok(Math.abs(sum(h.probs) - 1) < 1e-9);
  const ranks = h.rank.flat().sort((a, b) => a - b);
  assert.deepEqual(ranks, Array.from({ length: 100 }, (_, i) => i + 1));
  assert.equal(heatFor(data, { id: 'ncaam', sport: 'basketball', axis: 'win-lose', scoring: 'final' }, 'q1').unit, 'final');
  assert.deepEqual([0.001, 0.005, 0.01, 0.02, 0.04].map(heatBucket), [0, 1, 2, 3, 4]);
  assert.deepEqual([0.039, 0.0022, 0.12, 0].map(pct), ['3.9%', '0.22%', '12%', '0%']);
});

test('digitSummary names the best and worst single digits', () => {
  const s = digitSummary(data, { id: 'nflgame', sport: 'football', axis: 'home-away', scoring: 'quarters' });
  assert.equal(s.best.length, 4);
  assert.equal(s.worst.length, 3);
  assert.ok(s.best.includes(0) && s.best.includes(7), 'football: 0 and 7 are the lucky digits');
  assert.ok(s.worst.includes(2) || s.worst.includes(5), 'football: 2 or 5 is unlucky');
  assert.ok(!s.best.some(d => s.worst.includes(d)));
});
