// Historical digit odds. web/data/digits.json holds, for each league, how often each pair of last
// digits came up at the end of each quarter and at the final, counted from ESPN scoreboards
// (NFL 2015–2024, FBS college football 2019–2024, every NCAA tournament game 2015–2025). The
// board page uses it two ways: before the draw, which digits have historically been best and worst;
// after it, a heat map over the grid and a line in each square's details. Past results only; a
// square's odds are a fun fact, not a prediction. No DOM here so tests can import it.

let data = null, loading = null;
export function loadDigits() {
  if (data) return Promise.resolve(data);
  return (loading ||= fetch('/data/digits.json').then((r) => (r.ok ? r.json() : null)).then((d) => (data = d)).catch(() => null));
}

const UNIT_LABEL = { q1: 'end-of-1st-quarter', q2: 'halftime', q3: 'end-of-3rd-quarter', final: 'final' };

/** The table that fits an event: league, axis (home/away or winner/loser) and the units it has. */
export function tableFor(d, ev) {
  if (!d || !ev) return null;
  const league = ev.sport === 'basketball' ? 'ncaa' : /^(cfp|bowl)/.test(ev.id || '') ? 'cfb' : 'nfl';
  const src = d[league];
  if (!src) return null;
  const axis = ev.axis === 'home-away' && src.homeAway ? 'homeAway' : 'winLose';
  const tables = src[axis];
  if (!tables) return null;
  const units = ev.scoring === 'quarters' ? ['q1', 'q2', 'q3', 'final'].filter((k) => tables[k]) : ['final'];
  const name = { nfl: 'NFL', cfb: 'college football', ncaa: 'NCAA tournament' }[league];
  return { league, name, axis, tables, units, games: src.games, seasons: src.seasons };
}

/** Per-square probabilities (by row digit, then column digit) and ranks for one unit. */
export function heatFor(d, ev, unit) {
  const t = tableFor(d, ev);
  if (!t) return null;
  const key = t.units.includes(unit) ? unit : t.units[t.units.length - 1];
  const counts = t.tables[key];
  const total = counts.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  if (!total) return null;
  const probs = counts.map((row) => row.map((n) => n / total));
  const flat = [];
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) flat.push([probs[r][c], r, c]);
  flat.sort((a, b) => b[0] - a[0]);
  const rank = Array.from({ length: 10 }, () => Array(10).fill(0));
  flat.forEach(([, r, c], i) => { rank[r][c] = i + 1; });
  return { ...t, unit: key, unitLabel: UNIT_LABEL[key] || key, probs, rank, total };
}

/** 0..4: how a probability compares with the 1% a square would have if every pair were equal. */
export function heatBucket(p) {
  return p >= 0.025 ? 4 : p >= 0.015 ? 3 : p >= 0.008 ? 2 : p >= 0.003 ? 1 : 0;
}

export function pct(p) {
  return !p ? '0%' : p >= 0.1 ? `${Math.round(p * 100)}%` : p >= 0.01 ? `${(p * 100).toFixed(1)}%` : `${(p * 100).toFixed(2)}%`;
}

/** Which single digits have been best and worst at the final, both axes together. */
export function digitSummary(d, ev) {
  const t = tableFor(d, ev);
  if (!t) return null;
  const counts = t.tables.final;
  const score = Array(10).fill(0);
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) { score[r] += counts[r][c]; score[c] += counts[r][c]; }
  const order = score.map((n, i) => [n, i]).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
  return { best: order.slice(0, 4), worst: order.slice(-3).reverse(), name: t.name, games: t.games, seasons: t.seasons };
}

export function seasonSpan(seasons) {
  return seasons && seasons.length ? `${seasons[0]}–${seasons[seasons.length - 1]}` : '';
}
