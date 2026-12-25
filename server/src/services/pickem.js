// Playoff pick'em (docs/API.md "Pick'em"): a companion pool for the NFL postseason, for groups
// that want something between Wild Card weekend and the Super Bowl squares board.
//
// Two phases, as fbplayoffs ran it for twenty years:
//   1. Wild Card: pick the winner of each game; each pick locks at that game's kickoff.
//   2. Bracket: once the divisional matchups are set, pick each divisional winner, the two
//      conference champions and the Super Bowl winner, plus the Super Bowl total as a
//      tiebreaker. Every bracket pick locks at the first divisional kickoff.
// Points per correct pick by round (default 1/2/3/4). Standings order: points, then the
// closest Super Bowl total once it is final, then name. Anyone with the link enters by name;
// a token kept on their device lets them change their picks until they lock.
import { z } from 'zod';
import { now } from '../config.js';
import { randomToken, uuid } from '../security/crypto.js';
import { bad, conflict, notFound, HttpError } from '../security/middleware.js';
import { cleanName } from './boardImport.js';
import { getEvent } from './events.js';

export const PICKEM_EVENT = 'nfl';
export const MAX_ENTRIES = 500;
const AFC = new Set(['BUF', 'MIA', 'NE', 'NYJ', 'BAL', 'CIN', 'CLE', 'PIT', 'HOU', 'IND', 'JAX', 'TEN', 'DEN', 'KC', 'LV', 'LAC']);
export const conferenceOf = abbr => (AFC.has(abbr) ? 'AFC' : 'NFC');
const DEFAULT_POINTS = { wc: 1, div: 2, conf: 3, sb: 4 };

const Name = z.string().max(80).transform(cleanName).pipe(z.string().min(2, 'Use at least 2 characters').max(40));
const Abbr = z.string().regex(/^[A-Z]{2,4}$/);
export const PoolBody = z.object({
  name: z.string().trim().min(2, 'Use at least 2 characters').max(60),
  season: z.number().int().min(2020).max(2100).optional(),
  points: z.object({ wc: z.number().int().min(0).max(100), div: z.number().int().min(0).max(100), conf: z.number().int().min(0).max(100), sb: z.number().int().min(0).max(100) }).strict().optional(),
}).strict();
export const PicksBody = z.object({
  name: Name,
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(254).optional().or(z.literal('').transform(() => undefined)),
  entryToken: z.string().min(20).max(100).optional(),
  picks: z.object({
    wc: z.record(z.string().regex(/^\d{1,20}$/), Abbr).optional(),
    div: z.record(z.string().regex(/^\d{1,20}$/), Abbr).optional(),
    conf: z.array(Abbr).max(2).optional(),
    sb: Abbr.nullable().optional(),
    sbTotal: z.number().int().min(0).max(200).nullable().optional(),
  }).strict(),
}).strict();

const nameKey = n => cleanName(n).toLowerCase();
const real = t => t && t.abbr && t.abbr !== 'TBD' && t.name !== 'TBD';
const winnerOf = g => {
  if (g.status !== 'post') return null;
  const homeWon = g.home.winner || (!g.away.winner && (g.home.score ?? 0) > (g.away.score ?? 0));
  return (homeWon ? g.home : g.away).abbr;
};
const loserOf = g => {
  const w = winnerOf(g);
  return w ? (g.home.abbr === w ? g.away.abbr : g.home.abbr) : null;
};
const slim = t => (real(t) ? { abbr: t.abbr, short: t.short, name: t.name, seed: t.seed ?? null, logo: t.logo ?? null, score: t.score ?? null } : null);

/** What the schedule says about each phase, from the feed's games. Pure; unit-tested. */
export function describeSchedule(games, at = now()) {
  const t = at.getTime();
  const byRound = r => games.filter(g => g.round === r && real(g.home) && real(g.away)).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const wc = byRound(1), div = byRound(2), conf = byRound(3), sb = byRound(4);
  const wcAll = games.filter(g => g.round === 1);
  const bracketOpen = div.length === 4 && wcAll.length > 0 && wcAll.every(g => g.status === 'post');
  const bracketDeadline = div.length ? div[0].date : null;
  const bracketLocked = !!bracketDeadline && t >= Date.parse(bracketDeadline);
  const eliminated = new Set();
  for (const g of games) { const l = loserOf(g); if (l) eliminated.add(l); }
  const game = g => ({ id: g.id, round: g.round, date: g.date, status: g.status, statusText: g.statusText || '', home: slim(g.home), away: slim(g.away), winner: winnerOf(g), locked: !!g.date && t >= Date.parse(g.date) });
  return {
    wc: wc.map(game), div: div.map(game), conf: conf.map(game), sb: sb.map(game),
    bracketOpen, bracketDeadline, bracketLocked,
    field: div.length === 4 ? div.flatMap(g => [slim(g.home), slim(g.away)]) : [],
    eliminated: [...eliminated],
    over: sb.length === 1 && sb[0].status === 'post',
    sbTotal: sb.length === 1 && sb[0].status === 'post' ? (sb[0].home.score ?? 0) + (sb[0].away.score ?? 0) : null,
  };
}

/** Points, correct picks and the most still possible for one entry. Pure. */
export function scoreEntry(picks, sched, points = DEFAULT_POINTS) {
  const elim = new Set(sched.eliminated);
  let total = 0, max = 0, correct = 0;
  const won = (round, abbr) => ({ 1: sched.wc, 2: sched.div, 3: sched.conf, 4: sched.sb })[round].some(g => g.winner === abbr);
  const decided = (round, abbr) => won(round, abbr) || elim.has(abbr);
  const count = (round, abbr, pts) => {
    if (!abbr) return;
    if (won(round, abbr)) { total += pts; max += pts; correct++; }
    else if (!decided(round, abbr)) max += pts;
  };
  for (const g of sched.wc) count(1, picks.wc?.[g.id], points.wc);
  for (const g of sched.div) count(2, picks.div?.[g.id], points.div);
  for (const a of picks.conf || []) count(3, a, points.conf);
  count(4, picks.sb || null, points.sb);
  const tiebreak = sched.sbTotal != null && Number.isInteger(picks.sbTotal) ? Math.abs(picks.sbTotal - sched.sbTotal) : null;
  return { points: total, max, correct, tiebreak };
}

export function createPickemStore(db, tournament) {
  const q = {
    insert: db.prepare('INSERT INTO pickem_pools (id, token, name, season, created_by, points, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    get: db.prepare('SELECT * FROM pickem_pools WHERE id = ?'),
    byToken: db.prepare('SELECT * FROM pickem_pools WHERE token = ?'),
    mine: db.prepare('SELECT p.*, (SELECT COUNT(*) FROM pickem_entries e WHERE e.pool_id = p.id) AS entries FROM pickem_pools p WHERE created_by = ? ORDER BY created_at DESC'),
    update: db.prepare('UPDATE pickem_pools SET name = ?, points = ?, updated_at = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM pickem_pools WHERE id = ?'),
    entries: db.prepare('SELECT * FROM pickem_entries WHERE pool_id = ? ORDER BY created_at'),
    entryByKey: db.prepare('SELECT * FROM pickem_entries WHERE pool_id = ? AND name_key = ?'),
    entryCount: db.prepare('SELECT COUNT(*) AS n FROM pickem_entries WHERE pool_id = ?'),
    insertEntry: db.prepare('INSERT INTO pickem_entries (id, pool_id, name_key, name, email, token, picks, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    updateEntry: db.prepare('UPDATE pickem_entries SET name = ?, email = COALESCE(?, email), picks = ?, updated_at = ? WHERE id = ?'),
    removeEntry: db.prepare('DELETE FROM pickem_entries WHERE id = ? AND pool_id = ?'),
  };
  const hydrate = r => r && ({ id: r.id, token: r.token, name: r.name, season: r.season, createdBy: r.created_by, points: JSON.parse(r.points), createdAt: r.created_at, updatedAt: r.updated_at, entries: r.entries });
  const entryOf = r => ({ id: r.id, name: r.name, email: r.email, picks: JSON.parse(r.picks), createdAt: r.created_at, updatedAt: r.updated_at });
  const event = getEvent(PICKEM_EVENT);
  const schedule = async season => describeSchedule((await tournament.get(PICKEM_EVENT, season)).games);

  // Keep only picks that are still open, so a stale submission cannot change a locked one.
  function mergePicks(prev, next, sched) {
    const out = { wc: { ...(prev.wc || {}) }, div: { ...(prev.div || {}) }, conf: prev.conf || [], sb: prev.sb ?? null, sbTotal: prev.sbTotal ?? null };
    const teamsOf = g => [g.home.abbr, g.away.abbr];
    for (const g of sched.wc) {
      const pick = next.wc?.[g.id];
      if (pick === undefined) continue;
      if (g.locked) throw new HttpError(423, 'locked', `${g.away.short} at ${g.home.short} has kicked off; that pick is locked.`);
      if (!teamsOf(g).includes(pick)) throw bad(`${pick} is not playing in that game.`);
      out.wc[g.id] = pick;
    }
    const bracketTouched = next.div !== undefined || next.conf !== undefined || next.sb !== undefined || next.sbTotal !== undefined;
    if (bracketTouched) {
      if (!sched.bracketOpen) throw bad('Bracket picks open once the divisional matchups are set.');
      if (sched.bracketLocked) throw new HttpError(423, 'locked', 'The divisional round has kicked off; bracket picks are locked.');
      if (next.div !== undefined) {
        for (const g of sched.div) {
          const pick = next.div[g.id];
          if (pick === undefined) continue;
          if (!teamsOf(g).includes(pick)) throw bad(`${pick} is not playing in that game.`);
          out.div[g.id] = pick;
        }
      }
      if (next.conf !== undefined) {
        const divPicks = new Set(Object.values(out.div));
        const confs = new Set(next.conf.map(conferenceOf));
        if (next.conf.length && (next.conf.length !== 2 || confs.size !== 2)) throw bad('Pick one AFC champion and one NFC champion.');
        for (const a of next.conf) if (!divPicks.has(a)) throw bad(`${a} is not one of your divisional winners.`);
        out.conf = next.conf;
      }
      if (next.sb !== undefined) {
        if (next.sb && !out.conf.includes(next.sb)) throw bad('The Super Bowl winner has to be one of your conference champions.');
        out.sb = next.sb;
      }
      if (next.sbTotal !== undefined) out.sbTotal = next.sbTotal;
    }
    return out;
  }

  return {
    create(userId, body) {
      const season = body.season ?? event.currentSeason(now());
      const t = now().toISOString();
      const id = uuid();
      q.insert.run(id, randomToken(24), body.name, season, userId, JSON.stringify(body.points || DEFAULT_POINTS), t, t);
      return hydrate(q.get.get(id));
    },
    requireMine(userId, id) {
      const p = hydrate(q.get.get(id));
      if (!p || p.createdBy !== userId) throw notFound('Pick’em pool not found.');
      return p;
    },
    update(userId, id, body) {
      const p = this.requireMine(userId, id);
      q.update.run(body.name ?? p.name, JSON.stringify(body.points || p.points), now().toISOString(), id);
      return hydrate(q.get.get(id));
    },
    remove(userId, id) { this.requireMine(userId, id); q.remove.run(id); },
    listMine(userId) { return q.mine.all(userId).map(hydrate); },
    removeEntry(userId, id, entryId) { this.requireMine(userId, id); q.removeEntry.run(entryId, id); },
    entriesFor(userId, id) { this.requireMine(userId, id); return q.entries.all(id).map(entryOf); },
    byToken(token) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
      return hydrate(q.byToken.get(token));
    },

    /** The public page. `entryToken` reveals that entry's open picks. */
    async view(pool, entryToken = null) {
      const sched = await schedule(pool.season);
      const rows = q.entries.all(pool.id);
      const mine = entryToken ? rows.find(r => r.token === entryToken) : null;
      const lockedWc = new Set(sched.wc.filter(g => g.locked).map(g => g.id));
      const visible = (r) => {
        const p = JSON.parse(r.picks);
        const own = mine && r.id === mine.id;
        return {
          wc: Object.fromEntries(Object.entries(p.wc || {}).filter(([gid]) => own || lockedWc.has(gid))),
          div: own || sched.bracketLocked ? (p.div || {}) : {},
          conf: own || sched.bracketLocked ? (p.conf || []) : [],
          sb: own || sched.bracketLocked ? (p.sb ?? null) : null,
          sbTotal: own || sched.bracketLocked ? (p.sbTotal ?? null) : null,
          hidden: !own && !sched.bracketLocked && Object.keys(p.div || {}).length > 0,
        };
      };
      const entries = rows.map(r => {
        const s = scoreEntry(JSON.parse(r.picks), sched, pool.points);
        return { id: r.id, name: r.name, ...s, picks: visible(r), updatedAt: r.updated_at };
      }).sort((a, b) => b.points - a.points || (a.tiebreak ?? 1e9) - (b.tiebreak ?? 1e9) || b.max - a.max || a.name.localeCompare(b.name));
      let rank = 0, last = null;
      entries.forEach((e, i) => { const k = `${e.points}:${e.tiebreak ?? ''}`; if (k !== last) { rank = i + 1; last = k; } e.rank = rank; });
      return {
        pool: { name: pool.name, season: pool.season, seasonLabel: event.seasonLabel(pool.season), points: pool.points, entries: rows.length },
        schedule: sched,
        entries,
        mine: mine ? { id: mine.id, name: mine.name, email: mine.email, picks: JSON.parse(mine.picks) } : null,
      };
    },

    /** Enter or change picks. Returns the entry token on a new entry. */
    async submit(pool, body) {
      const sched = await schedule(pool.season);
      const key = nameKey(body.name);
      let row = q.entryByKey.get(pool.id, key);
      if (row && row.token !== body.entryToken) throw conflict('That name is already in this pool. If it’s yours, open the pool on the phone you picked on, or use a different name.');
      if (!row && q.entryCount.get(pool.id).n >= MAX_ENTRIES) throw conflict('This pool is full.');
      const prev = row ? JSON.parse(row.picks) : {};
      const picks = mergePicks(prev, body.picks, sched);
      const t = now().toISOString();
      if (row) q.updateEntry.run(body.name, body.email ?? null, JSON.stringify(picks), t, row.id);
      else { q.insertEntry.run(uuid(), pool.id, key, body.name, body.email ?? null, randomToken(24), JSON.stringify(picks), t, t); row = q.entryByKey.get(pool.id, key); }
      return { entryToken: row.token, entry: { id: row.id, name: row.name, picks }, score: scoreEntry(picks, sched, pool.points) };
    },
  };
}
