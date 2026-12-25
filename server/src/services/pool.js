// Squares-pool scoring: pure functions, no I/O. Unit-tested.
//
// Two scoring modes, chosen by the board's event:
//  - "final":    one payout per finished game, columns = winner's last digit, rows = loser's.
//  - "quarters": one game (Super Bowl, or one chosen CFP game), paid on the cumulative score at the end of Q1, Q2,
//                Q3 and the final; columns = home team's last digit, rows = away team's.
import { getEvent, unitsFor, DEFAULT_EVENT, SUPER_BOWL_UNITS } from './events.js';

export const DEFAULT_PAYOUTS = getEvent(DEFAULT_EVENT).defaultPayouts;

export function emptyGrid() {
  return Array.from({ length: 10 }, () => Array(10).fill(''));
}

// Bonus rules (payouts.rules): shares of each unit's amount, whole dollars.
export const TOUCHING_MAX = 4;
export function bonusAmounts(amount, rules) {
  const pct = (k) => (rules?.[k]?.enabled ? Math.round(amount * rules[k].percent / 100) : 0);
  return { reverse: pct('reverse'), touching: pct('touching') };
}

// The most a board can pay: every unit, plus the reverse square and up to four touching squares.
export function poolTotal(payouts, eventId = DEFAULT_EVENT, games = []) {
  let total = 0;
  for (const u of unitsFor(eventId, games)) {
    const cfg = payouts.rounds[u.key];
    if (!cfg?.enabled) continue;
    const b = bonusAmounts(cfg.amount, payouts.rules);
    total += (cfg.amount + b.reverse + TOUCHING_MAX * b.touching) * u.count;
  }
  return total;
}

// Upset bonus (payouts.rules.upset): when the lower seed wins a game, the winning square pays
// points × perPoint on top of the unit. Points by mode: 'diff' = winner seed − loser seed
// (UMBC 16 over Virginia 1 = 15), 'diffRound' = that × the round number (First Four counts as
// round 1), 'seed' = the winner's seed. Nothing when either seed is unknown or the favorite won.
export function upsetPoints(game, mode) {
  const h = game.home, a = game.away;
  if (!h?.seed || !a?.seed || game.status !== 'post') return 0;
  const homeWon = h.winner || (!a.winner && (h.score ?? 0) > (a.score ?? 0));
  const win = homeWon ? h : a, lose = homeWon ? a : h;
  if (win.seed <= lose.seed) return 0;
  const diff = win.seed - lose.seed;
  if (mode === 'seed') return win.seed;
  if (mode === 'diffRound') return diff * Math.max(1, Number(game.round) || 1);
  return diff;
}
export function upsetBonus(game, rules) {
  const u = rules?.upset;
  if (!u?.enabled) return null;
  const points = upsetPoints(game, u.mode);
  if (!points) return null;
  const homeWon = game.home.winner || (!game.away.winner && (game.home.score ?? 0) > (game.away.score ?? 0));
  const win = homeWon ? game.home : game.away, lose = homeWon ? game.away : game.home;
  return { points, prize: points * u.perPoint, winSeed: win.seed, loseSeed: lose.seed, winner: win.short };
}

// Bonus squares for a winning square: the reverse (digits swapped, when different) and the
// touching squares (no wrap-around). Each carries its own holder and prize.
export function bonusSquares(board, sq, colScore, rowScore, amount, final) {
  const rules = board.payouts.rules;
  const b = bonusAmounts(amount, rules);
  const out = [];
  if (b.reverse) {
    const rev = squareFor(board, rowScore, colScore);
    if (rev && (rev.row !== sq.row || rev.col !== sq.col)) out.push({ kind: 'reverse', ...rev, prize: final ? b.reverse : null });
  }
  if (b.touching) {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const row = sq.row + dr, col = sq.col + dc;
      if (row < 0 || row > 9 || col < 0 || col > 9) continue;
      out.push({ kind: 'touching', row, col, winDigit: board.winDigits[col], loseDigit: board.loseDigits[row], holder: board.grid[row][col] || '', prize: final ? b.touching : null });
    }
  }
  return out;
}

/**
 * Which square a scoreline lands on. Columns follow winDigits (the winner's digit, or the
 * home team's for home-away events); rows follow loseDigits (loser's, or away team's).
 */
export function squareFor(board, colScore, rowScore) {
  if (!board.winDigits || !board.loseDigits) return null;
  const winDigit = colScore % 10;
  const loseDigit = rowScore % 10;
  const col = board.winDigits.indexOf(winDigit);
  const row = board.loseDigits.indexOf(loseDigit);
  if (col < 0 || row < 0) return null;
  return { row, col, winDigit, loseDigit, holder: board.grid[row][col] || '' };
}

function sides(game) {
  const h = game.home.score ?? 0;
  const a = game.away.score ?? 0;
  if (game.status === 'post') {
    const homeWon = game.home.winner || (!game.away.winner && h > a);
    return homeWon ? [h, a] : [a, h];
  }
  return h >= a ? [h, a] : [a, h];
}

const sum = (xs, n) => xs.slice(0, n).reduce((s, x) => s + x, 0);

/** Payout units of a quarter-scored game that have a score yet: done ones and the one in progress. */
export function quarterUnits(game) {
  const out = [];
  if (game.status === 'pre') return out;
  const period = game.period ?? 0;
  const hl = game.home.linescores || [];
  const al = game.away.linescores || [];
  for (const u of SUPER_BOWL_UNITS) {
    if (u.period == null) {
      // Final: the game's total (overtime included) once it ends; live total while in progress.
      if (game.home.score == null || game.away.score == null) continue;
      const done = game.status === 'post';
      if (!done && period < 4) continue; // a quarter unit is still in play
      out.push({ ...u, done, home: game.home.score, away: game.away.score });
      continue;
    }
    const done = game.status === 'post' || period > u.period || (period === u.period && game.periodComplete === true);
    const inPlay = game.status === 'in' && period === u.period && !done;
    if (!done && !inPlay) continue;
    // In play: the running score. Done: the score through that quarter.
    const haveLines = hl.length >= u.period && al.length >= u.period;
    // A finished earlier quarter needs its line scores; never guess it from the live total.
    if (done && !haveLines && period !== u.period) continue;
    const home = done && haveLines ? sum(hl, u.period) : game.home.score;
    const away = done && haveLines ? sum(al, u.period) : game.away.score;
    if (home == null || away == null) continue;
    out.push({ ...u, done, home, away });
  }
  return out;
}

export function computeBoardResults(board, games) {
  const event = getEvent(board.event || DEFAULT_EVENT);
  const results = [];
  const tally = new Map();
  let paid = 0;

  const credit = (holder, prize, payoutKey) => {
    if (!prize || !holder) return;
    paid += prize;
    const t = tally.get(holder) || { name: holder, total: 0, wins: 0, byRound: {} };
    t.total += prize;
    t.wins += 1;
    t.byRound[payoutKey] = (t.byRound[payoutKey] || 0) + prize;
    tally.set(holder, t);
  };

  const record = (g, payoutKey, unitLabel, final, colScore, rowScore) => {
    const sq = squareFor(board, colScore, rowScore);
    if (!sq) return;
    const cfg = board.payouts.rounds[payoutKey];
    const prize = final && cfg?.enabled ? cfg.amount : null;
    const extras = cfg?.enabled ? bonusSquares(board, sq, colScore, rowScore, cfg.amount, final) : [];
    // The upset bonus goes to the winning square itself, as a separate line so it reads as a bonus.
    const upset = final && cfg?.enabled && event.scoring !== 'quarters' ? upsetBonus(g, board.payouts.rules) : null;
    if (upset) extras.push({ kind: 'upset', ...sq, prize: upset.prize, upset });
    results.push({
      gameId: g.id, round: g.round, payoutKey, unitLabel, date: g.date,
      status: final ? 'post' : 'in', home: g.home, away: g.away,
      winScore: colScore, loseScore: rowScore, ...sq, prize, extras,
    });
    credit(sq.holder, prize, payoutKey);
    for (const x of extras) credit(x.holder, x.prize, payoutKey);
  };

  for (const g of games) {
    if (g.round == null || g.status === 'pre') continue;
    if (g.home.score == null || g.away.score == null) continue;
    if (event.scoring === 'quarters') {
      for (const u of quarterUnits(g)) record(g, u.key, u.label, u.done, u.home, u.away);
      continue;
    }
    if (g.status === 'in' && g.home.score === 0 && g.away.score === 0) continue;
    const [winScore, loseScore] = sides(g);
    const label = unitsFor(event.id, games).find(u => u.key === String(g.round))?.label || event.rounds[g.round] || '';
    record(g, String(g.round), label, g.status === 'post', winScore, loseScore);
  }

  const leaderboard = [...tally.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const pool = poolTotal(board.payouts, event.id, games);
  return {
    results,
    leaderboard,
    totals: {
      paid,
      pool,
      remaining: Math.max(0, pool - paid),
      gamesFinal: games.filter(g => g.status === 'post' && g.round != null).length,
      gamesLive: games.filter(g => g.status === 'in' && g.round != null).length,
    },
  };
}

export function money(n) { return `$${n.toLocaleString('en-US')}`; }

// ── Organizer-entered scores ─────────────────────────────────────────────────
// An override replaces what the feed says about one game: cumulative scores at the end of each
// period the organizer filled in (one entry for a final-score event), and whether the game is
// over. The result looks like a feed game, so scoring, pushes and the page need no special case.
const ORD = ['1st', '2nd', '3rd', '4th', '5th'];
export function overrideGame(g, ov) {
  const cum = ov.periods;
  const n = cum.length;
  const last = cum[n - 1];
  const lines = (side) => cum.map((p, i) => p[side] - (i ? cum[i - 1][side] : 0));
  const quarters = n > 1 || ov.quarters;
  return {
    ...g,
    status: ov.final ? 'post' : 'in',
    statusText: ov.final ? 'Final' : quarters ? `End of ${ORD[n - 1]} quarter` : 'In progress',
    period: ov.final ? Math.max(4, n) : n,
    periodComplete: !ov.final,
    home: { ...g.home, score: last.home, linescores: quarters ? lines('home') : [], winner: ov.final && last.home > last.away },
    away: { ...g.away, score: last.away, linescores: quarters ? lines('away') : [], winner: ov.final && last.away > last.home },
    override: { at: ov.at || null, final: !!ov.final, note: ov.note || '' },
  };
}

export function applyOverrides(games, overrides) {
  if (!overrides || !Object.keys(overrides).length) return games;
  return games.map(g => (overrides[g.id] ? overrideGame(g, overrides[g.id]) : g));
}

// How many squares a name list covers: "3 squares" / "1 square".
const squares = (n) => `${n} square${n === 1 ? '' : 's'}`;

// One line per audit entry that participants may see. `who` is the organizer's name for admins
// and "The organizer" for everyone else; with `hideNames` the names on the squares stay out of
// the text (the board is hiding them until the draw or kickoff).
export function describeAudit(a, { who = 'The organizer', hideNames = false } = {}) {
  const d = a.detail && typeof a.detail === 'object' ? a.detail : {};
  const fields = d.fields || [];
  const cellsText = () => {
    const cells = d.cells || [];
    const total = d.cellCount || cells.length;
    if (!cells.length) return `${who} updated the names on the board`;
    const added = cells.filter(c => !c.from && c.to), removed = cells.filter(c => c.from && !c.to), changed = cells.filter(c => c.from && c.to);
    if (hideNames) {
      const parts = [];
      if (added.length) parts.push(`added names to ${squares(added.length)}`);
      if (removed.length) parts.push(`cleared ${squares(removed.length)}`);
      if (changed.length) parts.push(`changed the name on ${squares(changed.length)}`);
      return `${who} ${parts.join(', ')}`;
    }
    const byName = (list, key) => { const m = new Map(); for (const c of list) m.set(c[key], (m.get(c[key]) || 0) + 1); return [...m]; };
    const groups = [...byName(added, 'to').map(([n, k]) => `added ${n} to ${squares(k)}`),
      ...byName(removed, 'from').map(([n, k]) => `removed ${n} from ${squares(k)}`),
      ...changed.slice(0, 3).map(c => `changed a square from ${c.from} to ${c.to}`)];
    if (changed.length > 3) groups.push(`changed ${squares(changed.length - 3)} more`);
    if (groups.length > 4 || total > cells.length) {
      return `${who} changed names on ${squares(total)} (${added.length} added, ${removed.length} removed, ${changed.length} changed)`;
    }
    return `${who} ${groups.join('; ')}`;
  };
  switch (a.action) {
    case 'board.create': return 'Board created';
    case 'board.digits_drawn': return 'Numbers drawn at random by the app';
    case 'board.event_changed': return `${who} switched this board to a different event`;
    case 'board.game_changed': return `${who} switched this board to a different game`;
    case 'request.placed': return `${cellsText()} (from a square request)`;
    case 'board.update': {
      const parts = [];
      if (d.cells || fields.includes('grid')) parts.push(cellsText());
      if (fields.includes('winDigits') || fields.includes('loseDigits')) parts.push(`${who} typed the numbers in by hand`);
      if (fields.includes('payouts')) parts.push(`${who} changed the payouts`);
      if (fields.includes('name')) parts.push(`${who} renamed the board`);
      return parts.length ? parts.join(' · ') : `${who} updated the board`;
    }
    case 'board.payments': {
      const parts = [];
      const sq = fields.find(f => /^\d+ squares?$/.test(f));
      if (sq) parts.push(`marked ${sq} paid or unpaid`);
      if (fields.includes('squarePrice')) parts.push('set the price per square');
      if (fields.includes('payHandles')) parts.push('updated how to pay');
      if (fields.includes('paid')) parts.push('updated the paid list');
      return parts.length ? `${who} ${parts.join(', ')}` : `${who} updated payment records`;
    }
    case 'board.rules_changed': return `${who} updated the house rules`;
    case 'board.settings_changed': {
      const parts = [];
      if (fields.includes('hideNames')) parts.push(d.hideNames === 'drawn' ? 'names hidden until the draw' : d.hideNames === 'lock' ? 'names hidden until kickoff' : 'names shown to everyone');
      if (fields.includes('claimsCloseMin')) parts.push(d.claimsCloseMin ? `square requests close ${closeWord(d.claimsCloseMin)} before kickoff` : 'square requests open until kickoff');
      if (fields.includes('sidePot')) parts.push(d.sidePot && d.sidePot.enabled ? `side pot on${d.sidePot.amount ? ` (${money(d.sidePot.amount)})` : ''}` : 'side pot off');
      if (fields.includes('comments')) parts.push(d.comments ? 'comments on' : 'comments off');
      return `${who} changed board settings: ${parts.join('; ') || 'see the editor'}`;
    }
    case 'score.override': return `${who} entered the score by hand${d.game ? ` for ${d.game}` : ''}`;
    case 'score.revert': return `${who} switched${d.game ? ` ${d.game}` : ''} back to the live score feed`;
    default: return null;
  }
}

export function closeWord(min) {
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'}`;
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? '' : 's'}`;
  return `${min} minutes`;
}

// Audit actions participants may see. Everything else (share links, co-admins, the look,
// logos, brand copy) is the organizer's own housekeeping.
const PUBLIC_ACTIONS = new Set(['board.create', 'board.update', 'board.digits_drawn', 'board.event_changed', 'board.game_changed',
  'request.placed', 'board.payments', 'board.rules_changed', 'board.settings_changed', 'score.override', 'score.revert']);

export function buildActivity(results, auditRows, tipoff, nowMs, startWord = 'tipoff', opts = {}) {
  const items = [];
  for (const r of results) {
    const winner = r.home.score >= r.away.score ? r.home : r.away;
    const loser = winner === r.home ? r.away : r.home;
    const line = r.payoutKey?.startsWith('q') || r.payoutKey === 'final'
      ? `${r.home.short} ${r.winScore}, ${r.away.short} ${r.loseScore}`
      : `${winner.short} ${r.winScore}, ${loser.short} ${r.loseScore}`;
    const who = r.holder || 'Unclaimed square';
    if (r.status === 'post') {
      items.push({
        at: r.date, type: 'result', amount: r.prize ?? undefined,
        text: r.prize ? `${who} wins ${money(r.prize)} — ${line} (${r.unitLabel})`
                      : `${who}'s square hit — ${line} (${r.unitLabel}, no payout)`,
      });
      for (const x of r.extras || []) {
        if (!x.prize) continue;
        const kind = x.kind === 'reverse' ? 'the reverse square' : x.kind === 'upset' ? `the upset bonus (${x.upset.winSeed} seed over ${x.upset.loseSeed}, ${x.upset.points} point${x.upset.points === 1 ? '' : 's'})` : 'a touching square';
        items.push({ at: r.date, type: 'result', amount: x.prize, text: `${x.holder || 'Unclaimed square'} wins ${money(x.prize)} for ${kind} — ${line} (${r.unitLabel})` });
      }
    } else {
      items.push({ at: r.date, type: 'live', text: `${who} is holding the square — ${line}, in progress (${r.unitLabel})` });
    }
  }
  for (const a of auditRows) {
    if (!PUBLIC_ACTIONS.has(a.action)) continue;
    const who = opts.role === 'admin' && a.actor ? a.actor : 'The organizer';
    const text = describeAudit(a, { who, hideNames: !!opts.hideNames });
    if (!text) continue;
    const byHand = a.action === 'board.update' && ((a.detail?.fields || []).includes('winDigits') || (a.detail?.fields || []).includes('loseDigits'));
    const type = a.action === 'score.override' || byHand ? 'override' : a.action === 'board.digits_drawn' ? 'draw' : 'board_update';
    items.push({ at: a.at, type, text });
  }
  if (nowMs >= new Date(tipoff).getTime()) {
    items.push({ at: tipoff, type: 'locked', text: `Board locked at ${startWord} — no more changes` });
  }
  return items.sort((a, b) => (b.at || '').localeCompare(a.at || '')).slice(0, 200);
}
