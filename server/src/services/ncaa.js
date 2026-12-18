// Backup score source: NCAA.com's public scoreboard JSON (one file per sport and day). Used
// only when ESPN is failing, and only to refresh the scores of games we already know from
// ESPN: ids, rounds, logos and the schedule stay ESPN's, so boards pinned to a game keep
// working. NCAA covers college sports only (CFP, the NCAA tournament); the NFL has no
// independent public feed, so those events fall back to ESPN's mirror hosts alone.
//
// Shape (data.ncaa.com/casablanca/scoreboard/<sport>/<division>/YYYY/MM/DD/scoreboard.json):
//   { games: [ { game: { gameID, gameState: "pre"|"live"|"final", currentPeriod, contestClock,
//       finalMessage, startTimeEpoch, startDate, title,
//       home: { score, winner, names: { short, seo, full, char6 } }, away: {...} } } ] }
// Field names follow the public scoreboard JSON; the parser is lenient (missing scores, unknown
// states) and covered by test/fixtures/ncaa-fbs-2026-12-18.json. Check it against the live file
// on the first game day it is needed (docs/MONITORING.md → Score feed failover).

export const NCAA_PATH = { football: 'football/fbs', basketball: 'basketball-men/d1' };

export function ncaaUrl(sport, easternDay) {
  const path = NCAA_PATH[sport];
  if (!path) return null;
  const [y, m, d] = easternDay.split('-');
  return `https://data.ncaa.com/casablanca/scoreboard/${path}/${y}/${m}/${d}/scoreboard.json`;
}

const norm = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();

// How well an NCAA side matches an ESPN side: 2 = a name is identical ("BYU", "Indiana",
// "Texas Tech"), 1 = ESPN's full name starts with NCAA's short name ("Texas Tech Red Raiders"
// starts with "Texas Tech"), 0 = no. A prefix alone can confuse Texas with Texas Tech, so a
// game only matches when both sides agree and at least one is exact.
export function teamMatch(ncaaSide, espnSide) {
  const n = ncaaSide?.names || {};
  const cands = [n.short, n.seo?.replace(/-/g, ' '), n.full].filter(Boolean).map(norm).filter(Boolean);
  const mine = [espnSide?.short, espnSide?.name, espnSide?.abbr].filter(Boolean).map(norm).filter(Boolean);
  if (cands.some(c => mine.includes(c))) return 2;
  const full = norm(espnSide?.name);
  return cands.some(c => c.length >= 3 && full.startsWith(c + ' ')) ? 1 : 0;
}
export const sameTeam = (a, b) => teamMatch(a, b) > 0;

function gameMatch(n, g) {
  const straight = [teamMatch(n.home, g.home), teamMatch(n.away, g.away)];
  const flipped = [teamMatch(n.home, g.away), teamMatch(n.away, g.home)];
  const ok = p => p[0] > 0 && p[1] > 0 && (p[0] === 2 || p[1] === 2);
  if (ok(straight)) return { score: straight[0] + straight[1], flipped: false };
  if (ok(flipped)) return { score: flipped[0] + flipped[1], flipped: true };
  return null;
}

export function parseNcaaScoreboard(data) {
  const out = [];
  for (const wrap of data?.games || []) {
    const g = wrap?.game || wrap;
    if (!g || !g.home || !g.away) continue;
    const state = String(g.gameState || '').toLowerCase();
    const status = state === 'final' ? 'post' : state === 'live' || state === 'in_progress' ? 'in' : 'pre';
    const periodNum = Number.parseInt(String(g.currentPeriod || ''), 10);
    const half = /half/i.test(g.currentPeriod || '');
    const epoch = Number(g.startTimeEpoch);
    out.push({
      ncaaId: String(g.gameID || g.id || ''),
      date: Number.isFinite(epoch) && epoch > 0 ? new Date(epoch * 1000).toISOString() : null,
      status,
      statusText: status === 'post' ? (g.finalMessage || 'Final') : status === 'in' ? [g.currentPeriod, g.contestClock].filter(Boolean).join(' ') : (g.startTime || ''),
      period: Number.isFinite(periodNum) ? periodNum : half ? 2 : null,
      periodComplete: status === 'in' && (half || /^end/i.test(String(g.currentPeriod || ''))),
      home: side(g.home),
      away: side(g.away),
    });
  }
  return out;
}

function side(s) {
  const score = Number.parseInt(s?.score ?? '', 10);
  return { names: s?.names || {}, score: Number.isFinite(score) ? score : null, winner: s?.winner === true || s?.winner === 'true' };
}

// Overlay NCAA scores onto ESPN games of the same day. Returns the ids it refreshed.
// Linescores are not in this feed, so quarter-by-quarter results keep ESPN's last values.
export function overlayScores(games, ncaaGames) {
  const touched = [];
  for (const g of games) {
    let best = null;
    for (const n of ncaaGames) {
      const m = gameMatch(n, g);
      if (m && (!best || m.score > best.score)) best = { ...m, n };
    }
    if (!best) continue;
    const m = best.n;
    const h = best.flipped ? m.away : m.home, a = best.flipped ? m.home : m.away;
    if (h.score == null || a.score == null) continue;
    // Never move a game backwards (final → live) on a backup read.
    if (g.status === 'post' && m.status !== 'post') continue;
    g.home = { ...g.home, score: h.score, winner: m.status === 'post' ? (h.winner || h.score > a.score) : false };
    g.away = { ...g.away, score: a.score, winner: m.status === 'post' ? (a.winner || a.score > h.score) : false };
    g.status = m.status;
    g.statusText = m.statusText || g.statusText;
    if (m.period != null) g.period = m.period;
    g.periodComplete = m.periodComplete;
    g.provider = 'ncaa';
    touched.push(g.id);
  }
  return touched;
}
