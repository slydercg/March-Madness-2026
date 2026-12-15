// Score feeds for every supported event, with per-request caching, stale-on-error and
// request coalescing. One upstream load per (event, season) serves every board and viewer.
import { now } from '../config.js';
import { getEvent, eventDef, DEFAULT_EVENT, pickGame, gameOption } from './events.js';
import { easternDay, buildPhases, ROUND_LABELS } from './tournament.js';

export function createFeedService({ fetchImpl = globalThis.fetch, clock = now } = {}) {
  const cache = new Map();    // url → { at, ttl, games }
  const inflight = new Map(); // event|season → Promise
  const lastForced = new Map();

  function ttlFor(games, req, today) {
    if (games.some(g => g.status === 'in')) return 20e3;                       // live
    if (req.day && req.day > today) return 15 * 60e3;                          // future day
    if (games.some(g => g.date && easternDay(g.date) === today)) return 60e3;  // game today
    if (games.length && games.every(g => g.status === 'post')) return 12 * 3600e3;
    return 10 * 60e3;
  }

  async function fetchOne(event, season, req, force) {
    const hit = cache.get(req.url);
    if (!force && hit && clock() - hit.at < hit.ttl) return hit.games;
    try {
      const res = await fetchImpl(req.url, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`ESPN ${res.status}`);
      const games = event.parse(await res.json(), season, req);
      cache.set(req.url, { at: clock().getTime(), ttl: ttlFor(games, req, easternDay(clock().toISOString())), games });
      return games;
    } catch (err) {
      if (hit) { hit.stale = true; return hit.games; } // serve stale rather than nothing
      throw err;
    }
  }

  function resolveTipoff(event, games, season) {
    const candidates = games.filter(g => g.date).map(g =>
      (g.timeValid === false ? `${easternDay(g.date)}T${event.placeholderUtc}` : g.date));
    if (!candidates.length) return event.projectedTipoff(season);
    return candidates.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
  }

  async function load(eventId, season, force) {
    const event = getEvent(eventId);
    const reqs = event.requests(season);
    const results = await Promise.allSettled(reqs.map(r => fetchOne(event, season, r, force)));
    const seen = new Map();
    let failures = 0;
    for (const r of results) {
      if (r.status === 'rejected') { failures++; continue; }
      for (const g of r.value) seen.set(g.id, g);
    }
    const stale = reqs.some(r => cache.get(r.url)?.stale);
    const games = [...seen.values()].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const tipoff = resolveTipoff(event, games, season);
    return {
      event: eventId,
      season,
      source: games.length ? 'espn' : 'projected',
      tipoff,
      locked: clock().getTime() >= Date.parse(tipoff),
      phases: eventId === 'ncaam' ? buildPhases(games, season) : footballPhases(games, event),
      rounds: eventId === 'ncaam' ? ROUND_LABELS : event.rounds,
      games,
      partial: failures > 0,
      stale,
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
    const g = pickGame(t.games, gameId);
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
      const message = status === 'error' ? 'Could not reach ESPN. Scores will appear once it responds.'
        : status === 'projected' ? `ESPN hasn't published the schedule yet. Dates shown are projected.`
        : `${t.games.length} game${t.games.length === 1 ? '' : 's'} found${live ? `, ${live} live now` : ''}${status === 'degraded' ? ' (some requests failed; showing saved scores)' : ''}`;
      return {
        event: eventId, season, seasonLabel: event.seasonLabel(season), provider: 'ESPN', endpoint: event.endpoint,
        status, message, gamesFound: t.games.length, gamesByRound, tipoff: t.tipoff, locked: t.locked,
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
        g = pickGame(games, gameId);
        def.game = g ? gameOption(event, g) : null;
      }
      if (def.axis === 'home-away' && g && g.home.name !== 'TBD' && g.away.name !== 'TBD') {
        def.matchup = { home: g.home, away: g.away };
      }
      return def;
    },
  };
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
