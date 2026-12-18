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

export function buildActivity(results, auditRows, tipoff, nowMs, startWord = 'tipoff') {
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
        const kind = x.kind === 'reverse' ? 'the reverse square' : 'a touching square';
        items.push({ at: r.date, type: 'result', amount: x.prize, text: `${x.holder || 'Unclaimed square'} wins ${money(x.prize)} for ${kind} — ${line} (${r.unitLabel})` });
      }
    } else {
      items.push({ at: r.date, type: 'live', text: `${who} is holding the square — ${line}, in progress (${r.unitLabel})` });
    }
  }
  for (const a of auditRows) {
    if (['board.update', 'board.digits_drawn', 'board.create', 'board.event_changed', 'board.game_changed'].includes(a.action)) {
      const text = a.action === 'board.digits_drawn' ? 'Numbers were drawn for the grid'
        : a.action === 'board.create' ? 'Board created'
        : a.action === 'board.event_changed' ? 'The admin switched this board to a different event'
        : a.action === 'board.game_changed' ? 'The admin switched this board to a different game'
        : 'The admin updated the board';
      items.push({ at: a.at, type: 'board_update', text });
    }
  }
  if (nowMs >= new Date(tipoff).getTime()) {
    items.push({ at: tipoff, type: 'locked', text: `Board locked at ${startWord} — no more changes` });
  }
  return items.sort((a, b) => (b.at || '').localeCompare(a.at || '')).slice(0, 200);
}
