// Score feeds for every supported event, with per-request caching, stale-on-error and
// request coalescing. One upstream load per (event, season) serves every board and viewer.
//
// Failover, in order, per request:
//   1. ESPN's site API (the normal source).
//   2. ESPN's other hosts serving the same JSON (site.web.api.espn.com, cdn.espn.com/core).
//   3. The last good copy of this request, marked stale.
//   4. For college sports with a game today: NCAA.com's scoreboard, overlaid on the games we
//      already know, so scores keep moving even when every ESPN host is down.
// The result says which source answered (`provider`), when data was last fresh (`freshAt`)
// and whether viewers should be told scores are delayed (`delayed`).
import { now } from '../config.js';
import { getEvent, eventDef, DEFAULT_EVENT, pickGame, gameOption } from './events.js';
import { easternDay, buildPhases, ROUND_LABELS } from './tournament.js';
import { ncaaUrl, parseNcaaScoreboard, overlayScores } from './ncaa.js';

const ESPN_SITE = 'https://site.api.espn.com/apis/site/v2/sports/';
const DELAYED_AFTER_MS = 90e3;        // stale this long during a game day counts as "delayed"
const SNAPSHOT_EVERY_MS = 5 * 60e3;   // how often a good load is written to the store

// Other ESPN hosts that serve the same scoreboard JSON. Tried only when the first fails.
export function mirrorsOf(url) {
  if (!url.startsWith(ESPN_SITE)) return [];
  const rest = url.slice(ESPN_SITE.length);                 // "football/nfl/scoreboard?..."
  const [path, query = ''] = rest.split('?');
  const league = path.split('/')[1];
  return [
    { url: `https://site.web.api.espn.com/apis/site/v2/sports/${rest}`, unwrap: d => d },
    { url: `https://cdn.espn.com/core/${league}/scoreboard?xhr=1&${query}`, unwrap: d => d?.content?.sbData || d },
  ];
}

export function createFeedService({ fetchImpl = globalThis.fetch, clock = now, store = null } = {}) {
  const cache = new Map();    // url → { at, ttl, games, stale, provider }
  const inflight = new Map(); // event|season → Promise
  const lastForced = new Map();
  const lastSnapshot = new Map(); // event|season → ms
  const ncaaCache = new Map();    // url → { at, games }

  function ttlFor(games, req, today) {
    if (games.some(g => g.status === 'in')) return 20e3;                       // live
    if (req.day && req.day > today) return 15 * 60e3;                          // future day
    if (games.some(g => g.date && easternDay(g.date) === today)) return 60e3;  // game today
    if (games.length && games.every(g => g.status === 'post')) return 12 * 3600e3;
    return 10 * 60e3;
  }

  async function getJson(url) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
    return res.json();
  }

  async function fetchOne(event, season, req, force) {
    const hit = cache.get(req.url);
    if (!force && hit && clock() - hit.at < hit.ttl) return hit.games;
    const attempts = [{ url: req.url, unwrap: d => d, provider: 'espn' }, ...mirrorsOf(req.url).map(m => ({ ...m, provider: 'espn-mirror' }))];
    let lastErr;
    for (const a of attempts) {
      try {
        const games = event.parse(a.unwrap(await getJson(a.url)), season, req);
        // A mirror answering with nothing while we hold real games is not an answer.
        if (a.provider !== 'espn' && !games.length && hit?.games.length) throw new Error('mirror returned no games');
        cache.set(req.url, { at: clock().getTime(), ttl: ttlFor(games, req, easternDay(clock().toISOString())), games, stale: false, provider: a.provider });
        return games;
      } catch (err) { lastErr = err; }
    }
    if (hit) { hit.stale = true; return hit.games; } // serve stale rather than nothing
    throw lastErr;
  }

  // Backup scores from NCAA.com for games on `day`, cached briefly. Throws when unreachable.
  async function ncaaGames(sport, day) {
    const url = ncaaUrl(sport, day);
    if (!url) return [];
    const hit = ncaaCache.get(url);
    if (hit && clock() - hit.at < 20e3) return hit.games;
    const games = parseNcaaScoreboard(await getJson(url));
    ncaaCache.set(url, { at: clock().getTime(), games });
    return games;
  }

  const snapKey = (eventId, season) => `feed:snapshot:${eventId}|${season}`;
  async function saveSnapshot(eventId, season, games) {
    if (!store || !games.length) return;
    const key = `${eventId}|${season}`;
    if (clock().getTime() - (lastSnapshot.get(key) || 0) < SNAPSHOT_EVERY_MS) return;
    lastSnapshot.set(key, clock().getTime());
    try { await store.put(snapKey(eventId, season), { at: clock().toISOString(), games }); } catch { /* best effort */ }
  }
  async function loadSnapshot(eventId, season) {
    if (!store) return null;
    try { return (await store.get(snapKey(eventId, season))) || null; } catch { return null; }
  }

  function resolveTipoff(event, games, season) {
    const candidates = games.filter(g => g.date).map(g =>
      (g.timeValid === false ? `${easternDay(g.date)}T${event.placeholderUtc}` : g.date));
    if (!candidates.length) return event.projectedTipoff(season);
    return candidates.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
  }

  async function load(eventId, season, force) {
    const event = getEvent(eventId);
    const reqs = event.requests(season, clock());
    const results = await Promise.allSettled(reqs.map(r => fetchOne(event, season, r, force)));
    const seen = new Map();
    let failures = 0;
    for (const r of results) {
      if (r.status === 'rejected') { failures++; continue; }
      for (const g of r.value) seen.set(g.id, structuredClone(g));
    }
    const hits = reqs.map(r => cache.get(r.url)).filter(Boolean);
    let stale = hits.some(h => h.stale);
    let freshAt = hits.length ? new Date(Math.max(...hits.map(h => h.at))).toISOString() : null;
    let provider = hits.some(h => h.provider === 'espn-mirror' && !h.stale) ? 'espn-mirror' : 'espn';
    let games = [...seen.values()];

    // Nothing in memory (fresh process, ESPN down): the last snapshot keeps ids and rounds.
    if (!games.length && failures) {
      const snap = await loadSnapshot(eventId, season);
      if (snap?.games?.length) { games = structuredClone(snap.games); stale = true; freshAt = snap.at; provider = 'snapshot'; }
    }

    // Only ESPN's own answer counts as fresh for the backup decision.
    const nowMs = clock().getTime();
    const today = easternDay(clock().toISOString());
    const gameDay = games.some(g => g.status === 'in' || (g.date && g.status !== 'post' && easternDay(g.date) === today));
    if (stale && gameDay && nowMs - Date.parse(freshAt || 0) > DELAYED_AFTER_MS) {
      // ESPN is out during a game: ask NCAA.com for today's scores and overlay them.
      try {
        const backup = event.backup ? await ncaaGames(event.backup, today) : [];
        const todays = games.filter(g => g.date && easternDay(g.date) === today || g.status === 'in');
        if (overlayScores(todays, backup).length) { provider = 'ncaa'; freshAt = clock().toISOString(); }
      } catch { /* backup down too: stale scores stay, and the result says delayed */ }
    }

    games.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    if (!failures && !stale && games.length) saveSnapshot(eventId, season, games);
    const tipoff = resolveTipoff(event, games, season);
    const delayed = stale && provider !== 'ncaa' && gameDay && nowMs - Date.parse(freshAt || 0) > DELAYED_AFTER_MS;
    return {
      event: eventId,
      season,
      source: games.length ? 'espn' : 'projected',
      provider: games.length ? provider : null,   // espn | espn-mirror | snapshot | ncaa
      tipoff,
      locked: nowMs >= Date.parse(tipoff),
      phases: eventId === 'ncaam' ? buildPhases(games, season) : footballPhases(games, event),
      rounds: eventId === 'ncaam' ? ROUND_LABELS : event.rounds,
      games,
      partial: failures > 0,
      stale,
      delayed,
      freshAt,
      failures,
      requests: reqs.length,
      updatedAt: clock().toISOString(),
    };
  }

  function get(eventId = DEFAULT_EVENT, season, { force = false } = {}) {
    const event = getEvent(eventId);
    const s = season ?? event.currentSeason(clock());
    const key = `${eventId}|${s}`;
    if (force) {
      // At most one forced refresh per event every 30 s; otherwise use the cache.
      const last = lastForced.get(key) || 0;
      if (clock().getTime() - last < 30e3) force = false; else lastForced.set(key, clock().getTime());
    }
    if (!force && inflight.has(key)) return inflight.get(key);
    const p = load(eventId, s, force).finally(() => { if (inflight.get(key) === p) inflight.delete(key); });
    inflight.set(key, p);
    return p;
  }

  /**
   * The feed as one board sees it. Single-game events narrow to the board's game, so its
   * results, lock time and matchup come from that game alone. Other events pass through.
   */
  async function forBoard(eventId, season, gameId) {
    const t = await get(eventId, season);
    const event = getEvent(eventId);
    if (!event.singleGame) return t;
    const g = pickGame(t.games, gameId, event);
    if (!g) return { ...t, game: null };
    const tipoff = resolveTipoff(event, [g], t.season);
    return {
      ...t, games: [g], game: g, tipoff, locked: clock().getTime() >= Date.parse(tipoff),
      phases: footballPhases([g], event),
    };
  }

  return {
    get,
    forBoard,
    async tipoff(eventId, season, gameId) { return (await forBoard(eventId, season, gameId)).tipoff; },
    /** Feed health for the admin panel. */
    async status(eventId, { force = false } = {}) {
      const event = getEvent(eventId);
      const season = event.currentSeason(clock());
      let t;
      try {
        t = await get(eventId, season, { force });
      } catch {
        return { event: eventId, season, seasonLabel: event.seasonLabel(season), provider: 'ESPN', endpoint: event.endpoint,
          status: 'error', message: 'Could not reach ESPN. Scores will appear once it responds.', gamesFound: 0,
          gamesByRound: {}, tipoff: event.projectedTipoff(season), locked: false, nextGame: null, lastFinal: null,
          updatedAt: null, checkedAt: clock().toISOString() };
      }
      const gamesByRound = {};
      for (const g of t.games) if (g.round != null) gamesByRound[g.round] = (gamesByRound[g.round] || 0) + 1;
      const allFailed = t.failures === t.requests && !t.games.length;
      const status = allFailed ? 'error' : (t.partial || t.stale) ? 'degraded' : t.games.length ? 'ok' : 'projected';
      const nowMs = clock().getTime();
      const live = t.games.filter(g => g.status === 'in').length;
      const PROVIDER = { espn: 'ESPN', 'espn-mirror': 'an ESPN mirror', snapshot: 'the last saved copy', ncaa: 'NCAA.com (backup)' };
      const degradedWhy = t.provider === 'ncaa' ? ` (ESPN is down; live scores from NCAA.com, quarter splits paused)`
        : t.delayed ? ` (ESPN and the backup are both failing; scores last fresh ${relAge(nowMs - Date.parse(t.freshAt || 0))} ago)`
        : t.stale ? ' (ESPN failed; showing the last saved scores)'
        : t.provider === 'espn-mirror' ? ' (via an ESPN mirror host)' : ' (some requests failed; showing saved scores)';
      const message = status === 'error' ? 'Could not reach ESPN or the backup source. Scores will appear once one responds.'
        : status === 'projected' ? `ESPN hasn't published the schedule yet. Dates shown are projected.`
        : `${t.games.length} game${t.games.length === 1 ? '' : 's'} found${live ? `, ${live} live now` : ''}${status === 'degraded' || t.provider === 'espn-mirror' ? degradedWhy : ''}`;
      return {
        event: eventId, season, seasonLabel: event.seasonLabel(season), provider: PROVIDER[t.provider] || 'ESPN', endpoint: event.endpoint,
        status, message, gamesFound: t.games.length, gamesByRound, tipoff: t.tipoff, locked: t.locked,
        stale: t.stale, delayed: t.delayed, freshAt: t.freshAt, source: t.provider,
        nextGame: t.games.find(g => g.status !== 'post' && (!g.date || Date.parse(g.date) >= nowMs - 6 * 3600e3)) || null,
        lastFinal: [...t.games].reverse().find(g => g.status === 'post') || null,
        updatedAt: t.updatedAt, checkedAt: clock().toISOString(),
      };
    },
    /**
     * EventDef plus what the feed knows: the matchup for one-game events, and for
     * single-game events the games a board can pick (`gameOptions`) and the chosen one.
     */
    async describe(eventId, season, gameId) {
      const event = getEvent(eventId);
      let games = [];
      try { games = (await get(eventId, season)).games; } catch { /* defaults */ }
      const def = eventDef(eventId, season, {}, games);
      let g = games[0];
      if (event.singleGame) {
        def.gameOptions = games.filter(x => x.round != null).map(x => gameOption(event, x));
        g = pickGame(games, gameId, event);
        def.game = g ? gameOption(event, g) : null;
      }
      if (def.axis === 'home-away' && g && g.home.name !== 'TBD' && g.away.name !== 'TBD') {
        def.matchup = { home: g.home, away: g.away };
      }
      return def;
    },
  };
}

function relAge(ms) {
  const m = Math.max(0, Math.round(ms / 60e3));
  return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function footballPhases(games, event) {
  const by = {};
  for (const g of games) {
    if (g.round == null || !g.date) continue;
    const day = easternDay(g.date);
    const p = (by[g.round] ??= { start: day, end: day });
    if (day < p.start) p.start = day;
    if (day > p.end) p.end = day;
  }
  return Object.entries(by).map(([round, p]) => ({ round: Number(round), label: event.rounds[round], ...p }))
    .sort((a, b) => a.round - b.round);
}
