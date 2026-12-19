// NCAA Men's tournament data from ESPN's public scoreboard, made season-agnostic so the
// app needs no code change from one March to the next.
//
// Facts verified against the live API (2026 tournament):
//  - `dates=YYYYMMDD-YYYYMMDD` ranges return HTTP 400 on this endpoint → fetch per day.
//  - Tournament games carry competitions[0].tournamentId === 22 (First Four included).
//  - Round = last segment of the note headline, e.g.
//    "NCAA Men's Basketball Championship - West Region - First Four",
//    "... - Sweet 16", "... - National Championship".
//  - Seed lives in competitors[].curatedRank.current.
import { config, now } from '../config.js';

const SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard';
export const NCAA_MENS_TOURNAMENT_ID = 22;

export const ROUND_LABELS = {
  0: 'First Four', 1: 'Round of 64', 2: 'Round of 32', 3: 'Sweet 16',
  4: 'Elite Eight', 5: 'Final Four', 6: 'Championship',
};
export const GAMES_PER_ROUND = { 0: 4, 1: 32, 2: 16, 3: 8, 4: 4, 5: 2, 6: 1 };

// Ordered most-specific first; matched against the lowercased note headline.
const ROUND_PATTERNS = [
  [/first four|opening round|play-?in/, 0],
  [/1st round|first round|round of 64/, 1],
  [/2nd round|second round|round of 32/, 2],
  [/sweet 16|sweet sixteen|regional semifinal/, 3],
  [/elite 8|elite eight|regional final/, 4],
  [/final four|national semifinal/, 5],
  [/national championship|championship game|title game/, 6],
];

// Known published schedules. Anything else falls back to the formula below, and once
// ESPN publishes games (Selection Sunday) real data always wins over both.
const KNOWN_SCHEDULE = {
  2026: { firstFour: '2026-03-17', championship: '2026-04-06' },
  2027: { firstFour: '2027-03-16', championship: '2027-04-05' },
};

/** Tournament year the app should target: this spring's until mid-April, else next. */
export function currentSeason(date = now()) {
  if (config.seasonOverride) return config.seasonOverride;
  const y = date.getUTCFullYear();
  const cutoff = Date.UTC(y, 3, 20); // Apr 20 — after every possible title game
  return date.getTime() <= cutoff ? y : y + 1;
}

function isoDay(d) { return d.toISOString().slice(0, 10); }
function addDays(dayIso, n) {
  const d = new Date(dayIso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return isoDay(d);
}

/** Projected window used before ESPN has the bracket. */
export function projectedSchedule(season) {
  if (KNOWN_SCHEDULE[season]) return { ...KNOWN_SCHEDULE[season] };
  // Title game is normally the first Monday of April; First Four starts 20 days earlier.
  const apr1 = new Date(Date.UTC(season, 3, 1, 12));
  const offset = (8 - apr1.getUTCDay()) % 7; // days until Monday (0 if Apr 1 is Monday)
  const championship = addDays(isoDay(apr1), offset);
  return { firstFour: addDays(championship, -20), championship };
}

/** Days to query: a small margin either side of the projected window. */
export function scanDays(season) {
  const { firstFour, championship } = projectedSchedule(season);
  const days = [];
  for (let d = addDays(firstFour, -3); d <= addDays(championship, 2); d = addDays(d, 1)) days.push(d);
  return days;
}

/** First Four tips around 6:40 PM ET (22:40 UTC in March, EDT). Used only as a projection. */
export function projectedTipoff(season) {
  return `${projectedSchedule(season).firstFour}T22:40:00.000Z`;
}

export function detectRound(headline) {
  const h = String(headline || '').toLowerCase();
  for (const [re, round] of ROUND_PATTERNS) if (re.test(h)) return round;
  return null;
}

function team(c) {
  const t = c?.team || {};
  const score = Number.parseInt(c?.score ?? '', 10);
  const seed = Number(c?.curatedRank?.current ?? c?.seed);
  return {
    name: t.displayName || t.name || 'TBD',
    short: t.shortDisplayName || t.location || t.displayName || 'TBD',
    abbr: t.abbreviation || '',
    seed: Number.isInteger(seed) && seed >= 1 && seed <= 16 ? seed : null,
    // Only allow ESPN CDN logos through to clients (matches the CSP img-src).
    logo: typeof t.logo === 'string' && t.logo.startsWith('https://a.espncdn.com/') ? t.logo : null,
    score: Number.isFinite(score) ? score : null,
    winner: c?.winner === true,
    linescores: (c?.linescores || []).map(l => Number(l.value)).filter(Number.isFinite),
  };
}

/** Normalise one ESPN scoreboard payload to tournament games. Pure; unit-tested. */
export function parseScoreboard(data, season) {
  const games = [];
  for (const ev of data?.events || []) {
    const comp = ev.competitions?.[0];
    if (!comp) continue;
    const headline = (comp.notes || ev.notes || []).map(n => n.headline || n.text || '').join(' ');
    const isTourney = comp.tournamentId === NCAA_MENS_TOURNAMENT_ID
      || /men's basketball championship/i.test(headline);
    if (!isTourney) continue;
    if (season && ev.season?.year && ev.season.year !== season) continue;

    const home = comp.competitors?.find(c => c.homeAway === 'home') || comp.competitors?.[0];
    const away = comp.competitors?.find(c => c.homeAway === 'away') || comp.competitors?.[1];
    if (!home || !away) continue;

    const st = ev.status?.type || comp.status?.type || {};
    const status = st.completed || st.state === 'post' ? 'post' : st.state === 'in' ? 'in' : 'pre';
    const region = (headline.match(/\b(East|West|South|Midwest)\s+Region/i) || [])[1] || null;

    games.push({
      id: String(ev.id),
      date: ev.date ? new Date(ev.date).toISOString() : null,
      // ESPN publishes placeholder games (TBD vs TBD at midnight ET) months ahead
      // with timeValid:false. Their date is real; their time is not.
      timeValid: comp.timeValid !== false,
      round: detectRound(headline),
      region,
      status,
      statusText: st.shortDetail || st.detail || '',
      period: Number.isFinite(Number(ev.status?.period)) ? Number(ev.status.period) : null,
      // ESPN keeps `period` on the quarter that just ended through the break ("End of 2nd
      // Quarter", "Halftime"), so without this the halftime winner would wait for the 3rd-quarter
      // kickoff. Only the detail text says the quarter is over; a 0:00 clock can still have an
      // untimed down to play.
      periodComplete: status === 'in' && /\bend of\b|halftime/i.test(`${st.detail || ''} ${st.shortDetail || ''}`),
      home: team(home),
      away: team(away),
    });
  }
  return games;
}

/** Fill missing rounds from the date window when a headline was unparseable. */
function inferRounds(games) {
  const known = games.filter(g => g.round != null && g.date);
  for (const g of games) {
    if (g.round != null || !g.date) continue;
    // Use the round of the nearest-in-time game that has one.
    let best = null;
    for (const k of known) {
      const d = Math.abs(new Date(k.date) - new Date(g.date));
      if (!best || d < best.d) best = { d, round: k.round };
    }
    if (best && best.d < 36 * 3600e3) g.round = best.round;
  }
}

export function buildPhases(games, season) {
  const byRound = {};
  for (const g of games) {
    if (g.round == null || !g.date) continue;
    const day = easternDay(g.date);
    const p = (byRound[g.round] ??= { start: day, end: day });
    if (day < p.start) p.start = day;
    if (day > p.end) p.end = day;
  }
  if (Object.keys(byRound).length === 0) {
    const { firstFour, championship } = projectedSchedule(season);
    const ff = firstFour;
    // Standard cadence relative to First Four Tuesday.
    Object.assign(byRound, {
      0: { start: ff, end: addDays(ff, 1) },
      1: { start: addDays(ff, 2), end: addDays(ff, 3) },
      2: { start: addDays(ff, 4), end: addDays(ff, 5) },
      3: { start: addDays(ff, 9), end: addDays(ff, 10) },
      4: { start: addDays(ff, 11), end: addDays(ff, 12) },
      5: { start: addDays(championship, -2), end: addDays(championship, -2) },
      6: { start: championship, end: championship },
    });
  }
  return Object.entries(byRound)
    .map(([round, p]) => ({ round: Number(round), label: ROUND_LABELS[round], ...p }))
    .sort((a, b) => a.round - b.round);
}

/**
 * Tipoff = earliest game with a confirmed start time. A game whose time ESPN
 * hasn't set yet counts as that Eastern day at the usual First Four start
 * (6:40 PM ET), so placeholders never lock boards early.
 */
export function resolveTipoff(games, season) {
  const candidates = games.filter(g => g.date).map(g =>
    g.timeValid === false ? `${easternDay(g.date)}T22:40:00.000Z` : g.date);
  if (!candidates.length) return projectedTipoff(season);
  return candidates.reduce((a, b) => (new Date(a) <= new Date(b) ? a : b));
}

export function easternDay(iso) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(iso));
}

// ─── Fetching with per-day caching ──────────────────────────────────────────
export function createTournamentService({ fetchImpl = globalThis.fetch, clock = now } = {}) {
  const dayCache = new Map(); // key season|day → { at, ttl, games }
  let inflight = null;

  function ttlFor(day, games, today) {
    if (day > today) return 15 * 60e3;                    // future: bracket may appear
    if (games.some(g => g.status === 'in')) return 20e3;  // live
    if (day === today) return 60e3;
    if (games.length && games.every(g => g.status === 'post')) return 12 * 3600e3;
    return 10 * 60e3;
  }

  async function fetchDay(season, day) {
    const key = `${season}|${day}`;
    const hit = dayCache.get(key);
    if (hit && clock() - hit.at < hit.ttl) return hit.games;
    const url = `${SCOREBOARD}?dates=${day.replaceAll('-', '')}&groups=100&limit=200`;
    try {
      const ctrl = AbortSignal.timeout(8000);
      const res = await fetchImpl(url, { signal: ctrl, headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`ESPN ${res.status}`);
      const games = parseScoreboard(await res.json(), season);
      const today = easternDay(clock().toISOString());
      dayCache.set(key, { at: clock().getTime(), ttl: ttlFor(day, games, today), games });
      return games;
    } catch (err) {
      // Serve stale data rather than nothing if ESPN hiccups.
      if (hit) return hit.games;
      throw err;
    }
  }

  async function load(season = currentSeason(clock())) {
    const days = scanDays(season);
    const results = await Promise.allSettled(days.map(d => fetchDay(season, d)));
    const seen = new Map();
    let failures = 0;
    for (const r of results) {
      if (r.status === 'rejected') { failures++; continue; }
      for (const g of r.value) seen.set(g.id, g);
    }
    const games = [...seen.values()].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    inferRounds(games);
    const tipoff = resolveTipoff(games, season);
    return {
      season,
      source: games.length ? 'espn' : 'projected',
      tipoff,
      locked: clock().getTime() >= new Date(tipoff).getTime(),
      phases: buildPhases(games, season),
      rounds: ROUND_LABELS,
      games,
      partial: failures > 0,
      updatedAt: clock().toISOString(),
    };
  }

  return {
    // Coalesce concurrent callers onto one upstream refresh.
    async get(season) {
      if (!inflight) inflight = load(season).finally(() => { inflight = null; });
      return inflight;
    },
    /** Tipoff for a season without needing the full game list. */
    async tipoff(season) {
      return (await this.get(season)).tipoff;
    },
  };
}
