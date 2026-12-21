// Supported events. Each event says where its scores come from (an ESPN scoreboard),
// how squares are read, how payouts are counted and how to find "this season".
// Adding a sport = adding an entry here with a loader; nothing else hard-codes events.
//
// ESPN facts verified against the live API (Dec 2026):
//  - NFL postseason: /football/nfl/scoreboard?seasontype=3&week=N&dates=<season year>.
//    Week 1 Wild Card (6 games), 2 Divisional (4), 3 Conference (2), 4 Pro Bowl (skipped),
//    5 Super Bowl (1). Placeholders arrive weeks early as "TBD at TBD", 05:00Z, timeValid:false.
//  - College Football Playoff: /football/college-football/scoreboard?seasontype=3&dates=<year>
//    &groups=80 lists every bowl; CFP games carry headlines "College Football Playoff First
//    Round Game", "... Quarterfinal at the Rose Bowl", "... Semifinal ...", "... National
//    Championship ...". `season` is the fall year (2026 = games Dec 2026 – Jan 2027).
//  - Every football game has competitors[].linescores (points per quarter, OT appended).
import { config } from '../config.js';
import * as ncaa from './tournament.js';

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const ROMAN = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
const roman = (n) => ROMAN.reduce((s, [v, r]) => { while (n >= v) { s += r; n -= v; } return s; }, '');

function payoutDefaults(units, amounts) {
  return { rounds: Object.fromEntries(units.map((u, i) => [u.key, { enabled: true, amount: amounts[i] }])) };
}

/** Football seasons are named by their fall year; playoffs finish the next Jan/Feb. */
function footballSeason(date, lastMonthIdx, lastDay) {
  if (config.seasonOverride) return config.seasonOverride;
  const y = date.getUTCFullYear();
  return date.getTime() <= Date.UTC(y, lastMonthIdx, lastDay) ? y - 1 : y;
}

/** Second Sunday of February of `year` at 23:30Z (the Super Bowl's usual kickoff). */
export function projectedSuperBowl(season) {
  const year = season + 1;
  const feb1 = new Date(Date.UTC(year, 1, 1));
  const firstSunday = 1 + ((7 - feb1.getUTCDay()) % 7);
  return new Date(Date.UTC(year, 1, firstSunday + 7, 23, 30)).toISOString();
}

// ── NCAA men's basketball tournament ────────────────────────────────────────
const NCAAM_UNITS = Object.entries(ncaa.ROUND_LABELS).map(([key, label]) => ({ key, label, count: ncaa.GAMES_PER_ROUND[key] }));

// ── College Football Playoff ────────────────────────────────────────────────
const CFP_ROUNDS = { 1: 'First Round', 2: 'Quarterfinals', 3: 'Semifinals', 4: 'National Championship' };
const CFP_UNITS = [
  { key: '1', label: 'First Round', count: 4 }, { key: '2', label: 'Quarterfinals', count: 4 },
  { key: '3', label: 'Semifinals', count: 2 }, { key: '4', label: 'National Championship', count: 1 },
];
export function cfpRound(headline) {
  const h = String(headline || '').toLowerCase();
  if (!/college football playoff/.test(h)) return null;
  if (/national championship/.test(h)) return 4;
  if (/semifinal/.test(h)) return 3;
  if (/quarterfinal/.test(h)) return 2;
  if (/first round/.test(h)) return 1;
  return null;
}

/** Second Monday of January after the season at 00:30Z next day (7:30 PM ET kickoff). */
export function projectedCfpFinal(season) {
  const jan1 = new Date(Date.UTC(season + 1, 0, 1));
  const firstMonday = 1 + ((8 - jan1.getUTCDay()) % 7);
  return new Date(Date.UTC(season + 1, 0, firstMonday + 7 + 1, 0, 30)).toISOString();
}

/**
 * The game a single-game board covers: the chosen one if ESPN still lists it, otherwise the
 * event's default. For a playoff that is the last round (the National Championship); for
 * events that list a whole slate (`pickDefault: 'next'`) it is the next game yet to kick off,
 * otherwise the latest game.
 */
export function pickGame(games, gameId, event = null) {
  if (gameId) {
    const g = games.find(x => x.id === gameId);
    if (g) return g;
  }
  if (event?.pickDefault === 'next') {
    const next = games.filter(g => g.status === 'pre' && g.date).sort((a, b) => a.date.localeCompare(b.date))[0];
    if (next) return next;
  }
  const maxRound = Math.max(...games.map(g => g.round ?? -1));
  return games.filter(g => g.round === maxRound).at(-1) || games.at(-1) || null;
}

/**
 * Short description of a game for pickers: "Semifinal · Ohio State vs Texas · Jan 9".
 * `title` is what to call the game: its round ("Week 16", "Semifinals"), or for a bowl game
 * outside the playoff the bowl's name ("Pop-Tarts Bowl").
 */
export function gameOption(event, g) {
  const teams = g.home.name === 'TBD' && g.away.name === 'TBD' ? 'Teams TBD' : `${g.away.short} at ${g.home.short}`;
  const side = (t) => ({ name: t.name, short: t.short, abbr: t.abbr });
  const roundLabel = event.rounds[g.round] || '';
  const title = event.id === 'bowlgame' && g.round === 0 && g.name ? g.name : roundLabel;
  return {
    id: g.id, round: g.round, roundLabel, title, name: g.name || null, teams, date: g.date, timeValid: g.timeValid,
    status: g.status, home: side(g.home), away: side(g.away),
  };
}

// ── Any FBS bowl game ───────────────────────────────────────────────────────
// Every postseason game ESPN lists for FBS (groups=80): the 35-odd bowls plus the CFP games.
// Round 0 is "a bowl"; CFP games keep their playoff round so the picker can say which.
const BOWL_ROUNDS = { 0: 'Bowl game', ...CFP_ROUNDS };

// ── NFL playoffs / Super Bowl ───────────────────────────────────────────────
const NFL_ROUNDS = { 1: 'Wild Card', 2: 'Divisional', 3: 'Conference Championships', 4: 'Super Bowl' };
const NFL_UNITS = [
  { key: '1', label: 'Wild Card', count: 6 }, { key: '2', label: 'Divisional', count: 4 },
  { key: '3', label: 'Conference Championships', count: 2 }, { key: '4', label: 'Super Bowl', count: 1 },
];
const NFL_WEEK_TO_ROUND = { 1: 1, 2: 2, 3: 3, 5: 4 };
const SB_UNITS = [
  { key: 'q1', label: 'End of 1st quarter', count: 1, period: 1 },
  { key: 'q2', label: 'Halftime', count: 1, period: 2 },
  { key: 'q3', label: 'End of 3rd quarter', count: 1, period: 3 },
  { key: 'final', label: 'Final score', count: 1, period: null },
];

// ── Any NFL game ────────────────────────────────────────────────────────────
// ESPN numbers NFL weeks 1–18 (seasontype=2) and postseason weeks 1, 2, 3, 5 (seasontype=3).
// Here a "slot" is one calendar week of the season: slots 1–18 are the regular season and
// 19–23 the postseason (22 is the Pro Bowl week, which has no game to pool). ESPN's weeks
// run Wednesday 00:00 Pacific to the next Tuesday; week 1 holds the Thursday after Labor Day.
const NFL_SLOT_LABELS = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [i + 1, `Week ${i + 1}`]));
Object.assign(NFL_SLOT_LABELS, { 19: 'Wild Card', 20: 'Divisional', 21: 'Conference Championships', 23: 'Super Bowl' });
const NFL_SLOT_TO_POST_WEEK = { 19: 1, 20: 2, 21: 3, 23: 5 };

/** Thursday of NFL week 1 of `season`: the Thursday after Labor Day (first Monday of September). */
function nflWeekOneThursday(season) {
  const sep1 = new Date(Date.UTC(season, 8, 1));
  const laborDay = 1 + ((8 - sep1.getUTCDay()) % 7);
  return Date.UTC(season, 8, laborDay + 3, 7); // 07:00Z = midnight Pacific, ESPN's day boundary
}
export function nflKickoff(season) {
  return new Date(nflWeekOneThursday(season) + 17 * 3600e3 + 20 * 60e3); // 8:20 PM ET = 00:20Z next day
}

/** Start (UTC) of the ESPN week in `slot`: week 1 opens the Sunday before kickoff, later weeks on Wednesday. */
export function nflSlotStart(season, slot) {
  const thu = nflWeekOneThursday(season);
  return slot <= 1 ? thu - 4 * 864e5 : thu + (6 + 7 * (slot - 2)) * 864e5;
}

/** Which week of `season` the date falls in: 0 before the season, 1–23 during it, 24 after. */
export function nflSlot(season, at) {
  const t = at.getTime();
  if (t < nflSlotStart(season, 1)) return 0;
  for (let slot = 1; slot <= 23; slot++) if (t < nflSlotStart(season, slot + 1)) return slot;
  return 24;
}

/** The scoreboard requests for this week and the next two (three slates of games to pick from). */
export function nflGameRequests(season, at) {
  const cur = Math.max(1, nflSlot(season, at));
  const slots = [cur, cur + 1, cur + 2].filter(s => s <= 23 && s !== 22);
  return slots.map(slot => (slot <= 18
    ? { url: `${ESPN}/football/nfl/scoreboard?seasontype=2&week=${slot}&dates=${season}`, slot }
    : { url: `${ESPN}/football/nfl/scoreboard?seasontype=3&week=${NFL_SLOT_TO_POST_WEEK[slot]}&dates=${season}`, slot }));
}

export const EVENTS = {
  ncaam: {
    id: 'ncaam', name: "NCAA Men's Basketball Tournament", short: 'College basketball', sport: 'basketball',
    axis: 'win-lose', scoring: 'final', startWord: 'tipoff',
    rounds: ncaa.ROUND_LABELS, payoutUnits: NCAAM_UNITS,
    defaultPayouts: payoutDefaults(NCAAM_UNITS, [10, 10, 15, 30, 50, 105, 250]), // $1,500
    // Placeholder games (no time yet) count as this UTC time on their Eastern day.
    placeholderUtc: '22:40:00.000Z',
    currentSeason: (d) => ncaa.currentSeason(d),
    seasonLabel: (s) => `${s} tournament`,
    projectedTipoff: (s) => ncaa.projectedTipoff(s),
    endpoint: 'mens-college-basketball scoreboard (tournament days)',
    backup: 'basketball', // NCAA.com scoreboard, used when ESPN is down
    requests: (s) => ncaa.scanDays(s).map(day => ({
      url: `${ESPN}/basketball/mens-college-basketball/scoreboard?dates=${day.replaceAll('-', '')}&groups=100&limit=200`,
      day,
    })),
    parse: (data, s) => ncaa.parseScoreboard(data, s),
  },
  cfp: {
    id: 'cfp', name: 'College Football Playoff', short: 'CFP', sport: 'football',
    axis: 'win-lose', scoring: 'final', startWord: 'kickoff',
    rounds: CFP_ROUNDS, payoutUnits: CFP_UNITS,
    defaultPayouts: payoutDefaults(CFP_UNITS, [25, 50, 100, 500]), // $1,000
    placeholderUtc: '17:00:00.000Z', // noon ET: never later than a real CFP kickoff
    currentSeason: (d) => footballSeason(d, 1, 10), // until Feb 10: last fall's playoff
    seasonLabel: (s) => `${s}–${String(s + 1).slice(2)} College Football Playoff`,
    projectedTipoff: (s) => `${s}-12-19T17:00:00.000Z`,
    endpoint: 'college-football scoreboard (postseason)',
    backup: 'football',
    requests: (s) => [{ url: `${ESPN}/football/college-football/scoreboard?seasontype=3&dates=${s}&groups=80&limit=300` }],
    parse: (data, s) => parseFootball(data, s, ev => cfpRound(headlineOf(ev))),
  },
  // One CFP game (any round, National Championship by default), paid by quarter.
  // Shares the CFP scoreboard request, so it adds no ESPN traffic.
  cfpgame: {
    id: 'cfpgame', name: 'CFP · single game', short: 'CFP game', sport: 'football',
    axis: 'home-away', scoring: 'quarters', startWord: 'kickoff', singleGame: true,
    rounds: CFP_ROUNDS, payoutUnits: SB_UNITS.map(({ period, ...u }) => u),
    defaultPayouts: payoutDefaults(SB_UNITS, [200, 200, 200, 400]), // $1,000
    placeholderUtc: '00:30:00.000Z', // 7:30 PM ET the evening before (UTC date rolls over)
    currentSeason: (d) => footballSeason(d, 1, 10),
    seasonLabel: (s) => `${s}–${String(s + 1).slice(2)} CFP · single game`,
    // Before ESPN lists the title game: the second Monday of January, 7:30 PM ET.
    projectedTipoff: (s) => projectedCfpFinal(s),
    endpoint: 'college-football scoreboard (postseason)',
    backup: 'football',
    requests: (s) => [{ url: `${ESPN}/football/college-football/scoreboard?seasontype=3&dates=${s}&groups=80&limit=300` }],
    parse: (data, s) => parseFootball(data, s, ev => cfpRound(headlineOf(ev))),
  },
  // Any FBS bowl game, paid by quarter. Shares the CFP scoreboard request (every bowl is in it).
  bowlgame: {
    id: 'bowlgame', name: 'College bowls · single game', short: 'Bowl game', sport: 'football',
    axis: 'home-away', scoring: 'quarters', startWord: 'kickoff', singleGame: true, pickDefault: 'next',
    rounds: BOWL_ROUNDS, payoutUnits: SB_UNITS.map(({ period, ...u }) => u),
    defaultPayouts: payoutDefaults(SB_UNITS, [200, 200, 200, 400]), // $1,000
    placeholderUtc: '17:00:00.000Z',
    currentSeason: (d) => footballSeason(d, 1, 10),
    seasonLabel: (s) => `${s}–${String(s + 1).slice(2)} college bowls · single game`,
    projectedTipoff: (s) => `${s}-12-14T17:00:00.000Z`, // bowl season opens mid-December
    endpoint: 'college-football scoreboard (postseason)',
    backup: 'football',
    requests: (s) => [{ url: `${ESPN}/football/college-football/scoreboard?seasontype=3&dates=${s}&groups=80&limit=300` }],
    parse: (data, s) => parseFootball(data, s, ev => cfpRound(headlineOf(ev)) ?? 0),
  },
  nfl: {
    id: 'nfl', name: 'NFL Playoffs', short: 'NFL playoffs', sport: 'football',
    axis: 'win-lose', scoring: 'final', startWord: 'kickoff',
    rounds: NFL_ROUNDS, payoutUnits: NFL_UNITS,
    defaultPayouts: payoutDefaults(NFL_UNITS, [25, 50, 100, 450]), // $1,000
    placeholderUtc: '17:00:00.000Z',
    currentSeason: (d) => footballSeason(d, 1, 25), // until Feb 25: last fall's playoffs
    seasonLabel: (s) => `${s}–${String(s + 1).slice(2)} NFL playoffs`,
    // Wild Card weekend: the Saturday four weeks before the Super Bowl Sunday, minus a day.
    projectedTipoff: (s) => new Date(Date.parse(projectedSuperBowl(s)) - 29 * 864e5 - 6 * 3600e3).toISOString(),
    endpoint: 'nfl scoreboard (postseason weeks 1, 2, 3, 5)',
    requests: (s) => Object.keys(NFL_WEEK_TO_ROUND).map(week => ({
      url: `${ESPN}/football/nfl/scoreboard?seasontype=3&week=${week}&dates=${s}`, week: Number(week),
    })),
    parse: (data, s, req) => parseFootball(data, s, () => NFL_WEEK_TO_ROUND[req.week] ?? null),
  },
  superbowl: {
    id: 'superbowl', name: 'Super Bowl', short: 'Super Bowl', sport: 'football',
    axis: 'home-away', scoring: 'quarters', startWord: 'kickoff',
    rounds: { 1: 'Super Bowl' }, payoutUnits: SB_UNITS.map(({ period, ...u }) => u),
    defaultPayouts: payoutDefaults(SB_UNITS, [200, 200, 200, 400]), // $1,000
    placeholderUtc: '23:30:00.000Z',
    currentSeason: (d) => footballSeason(d, 1, 25),
    seasonLabel: (s) => `Super Bowl ${roman(s - 1965)} · Feb ${s + 1}`,
    projectedTipoff: (s) => projectedSuperBowl(s),
    endpoint: 'nfl scoreboard (postseason week 5)',
    requests: (s) => [{ url: `${ESPN}/football/nfl/scoreboard?seasontype=3&week=5&dates=${s}`, week: 5 }],
    parse: (data, s) => parseFootball(data, s, () => 1),
  },
};

// Any NFL game, regular season or playoffs, paid by quarter. The picker offers this week's
// slate and the next two; the board follows the one game it is set to.
EVENTS.nflgame = {
  id: 'nflgame', name: 'NFL · single game', short: 'NFL game', sport: 'football',
  axis: 'home-away', scoring: 'quarters', startWord: 'kickoff', singleGame: true, pickDefault: 'next',
  rounds: NFL_SLOT_LABELS, payoutUnits: SB_UNITS.map(({ period, ...u }) => u),
  defaultPayouts: payoutDefaults(SB_UNITS, [200, 200, 200, 400]), // $1,000
  placeholderUtc: '17:00:00.000Z',
  currentSeason: (d) => footballSeason(d, 1, 25),
  seasonLabel: (s) => `${s} NFL season · single game`,
  projectedTipoff: (s) => nflKickoff(s).toISOString(),
  endpoint: 'nfl scoreboard (this week and the next two)',
  requests: (s, at = new Date()) => nflGameRequests(s, at),
  parse: (data, s, req) => parseFootball(data, s, () => req.slot),
};

export const EVENT_IDS = Object.keys(EVENTS);
export const DEFAULT_EVENT = 'ncaam';
export const SUPER_BOWL_UNITS = SB_UNITS;

/**
 * Payout units adjusted to the published schedule. The NCAA play-in round has been 4 games
 * (First Four), but ESPN's 2027 placeholders list 12 "Opening Round" games (a 76-team field).
 * Count what ESPN publishes instead of assuming; fall back to the default before it does.
 */
export function unitsFor(id, games = []) {
  const e = getEvent(id);
  if (id !== 'ncaam') return e.payoutUnits;
  const n = games.filter(g => g.round === 0).length;
  if (!n || n === 4) return e.payoutUnits;
  return e.payoutUnits.map(u => (u.key === '0' ? { ...u, count: n, label: 'Opening Round' } : u));
}

export function getEvent(id) {
  const e = EVENTS[id];
  if (!e) throw new Error(`Unknown event ${id}`);
  return e;
}

/** Client-facing description of an event for one season. */
export function eventDef(id, season, extra = {}, games) {
  const e = getEvent(id);
  const units = unitsFor(id, games);
  const rounds = id === 'ncaam' && units[0].label !== e.payoutUnits[0].label ? { ...e.rounds, 0: units[0].label } : e.rounds;
  return {
    id: e.id, name: e.name, short: e.short, sport: e.sport,
    axis: e.axis, scoring: e.scoring, startWord: e.startWord, singleGame: e.singleGame === true,
    axisLabels: e.axis === 'home-away' ? { col: 'Home', row: 'Away' } : { col: 'Winner', row: 'Loser' },
    rounds, payoutUnits: units, defaultPayouts: e.defaultPayouts,
    season, seasonLabel: e.seasonLabel(season),
    matchup: null,
    ...extra,
  };
}

function headlineOf(ev) {
  const comp = ev.competitions?.[0] || {};
  return (comp.notes || ev.notes || []).map(n => n.headline || n.text || '').join(' ');
}

function footballTeam(c) {
  const t = c?.team || {};
  const score = Number.parseInt(c?.score ?? '', 10);
  const seed = Number(c?.curatedRank?.current ?? c?.seed);
  return {
    name: t.displayName || t.name || 'TBD',
    short: t.shortDisplayName || t.location || t.displayName || 'TBD',
    abbr: t.abbreviation || '',
    seed: Number.isInteger(seed) && seed >= 1 && seed <= 25 ? seed : null,
    logo: typeof t.logo === 'string' && t.logo.startsWith('https://a.espncdn.com/') ? t.logo : null,
    score: Number.isFinite(score) ? score : null,
    winner: c?.winner === true,
    linescores: (c?.linescores || []).map(l => Number(l.value)).filter(Number.isFinite),
  };
}

/** Normalise an ESPN football scoreboard. `roundOf(event)` returns a round number or null (skip). */
export function parseFootball(data, season, roundOf) {
  const games = [];
  for (const ev of data?.events || []) {
    const comp = ev.competitions?.[0];
    if (!comp) continue;
    const round = roundOf(ev);
    if (round == null) continue;
    if (season && ev.season?.year && ev.season.year !== season) continue;
    const home = comp.competitors?.find(c => c.homeAway === 'home') || comp.competitors?.[0];
    const away = comp.competitors?.find(c => c.homeAway === 'away') || comp.competitors?.[1];
    if (!home || !away) continue;
    const st = ev.status?.type || comp.status?.type || {};
    const status = st.completed || st.state === 'post' ? 'post' : st.state === 'in' ? 'in' : 'pre';
    games.push({
      id: String(ev.id),
      date: ev.date ? new Date(ev.date).toISOString() : null,
      timeValid: comp.timeValid !== false,
      round,
      region: null,
      name: headlineOf(ev) || null,
      status,
      statusText: st.shortDetail || st.detail || '',
      period: Number.isFinite(Number(ev.status?.period)) ? Number(ev.status.period) : null,
      // Between quarters ESPN keeps the period number. Sometimes the status name says so
      // (STATUS_END_PERIOD, STATUS_HALFTIME); during the Dec 19 2026 CFP game it stayed
      // STATUS_IN_PROGRESS with detail "End of 2nd Quarter", so read the text too. A 0:00
      // clock alone is not enough: an untimed down can still be played.
      periodComplete: status === 'in' && (/HALFTIME|END_PERIOD/.test(st.name || '') || /\bend of\b|halftime/i.test(`${st.detail || ''} ${st.shortDetail || ''}`)),
      home: footballTeam(home),
      away: footballTeam(away),
    });
  }
  return games;
}
