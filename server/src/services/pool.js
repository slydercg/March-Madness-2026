// Squares-pool scoring: pure functions, no I/O. Unit-tested.
import { GAMES_PER_ROUND, ROUND_LABELS } from './tournament.js';

export const DEFAULT_PAYOUTS = {
  rounds: {
    0: { enabled: true, amount: 10 },
    1: { enabled: true, amount: 10 },
    2: { enabled: true, amount: 15 },
    3: { enabled: true, amount: 30 },
    4: { enabled: true, amount: 50 },
    5: { enabled: true, amount: 105 },
    6: { enabled: true, amount: 250 },
  },
};

export function emptyGrid() {
  return Array.from({ length: 10 }, () => Array(10).fill(''));
}

export function poolTotal(payouts) {
  let total = 0;
  for (const [r, cfg] of Object.entries(payouts.rounds)) {
    if (cfg.enabled) total += cfg.amount * (GAMES_PER_ROUND[r] || 0);
  }
  return total;
}

/**
 * Which square a scoreline lands on. Columns follow winDigits (winning team's last
 * digit), rows follow loseDigits. During a live game the current leader is "winning".
 */
export function squareFor(board, winScore, loseScore) {
  if (!board.winDigits || !board.loseDigits) return null;
  const winDigit = winScore % 10;
  const loseDigit = loseScore % 10;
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

export function computeBoardResults(board, games) {
  const results = [];
  const tally = new Map();
  let paid = 0;
  for (const g of games) {
    if (g.round == null || g.status === 'pre') continue;
    if (g.home.score == null || g.away.score == null) continue;
    if (g.status === 'in' && g.home.score === 0 && g.away.score === 0) continue;
    const [winScore, loseScore] = sides(g);
    const sq = squareFor(board, winScore, loseScore);
    if (!sq) continue;
    const cfg = board.payouts.rounds[g.round];
    const prize = g.status === 'post' && cfg?.enabled ? cfg.amount : null;
    results.push({
      gameId: g.id, round: g.round, date: g.date, status: g.status,
      home: g.home, away: g.away, winScore, loseScore, ...sq, prize,
    });
    if (prize && sq.holder) {
      paid += prize;
      const t = tally.get(sq.holder) || { name: sq.holder, total: 0, wins: 0, byRound: {} };
      t.total += prize;
      t.wins += 1;
      t.byRound[g.round] = (t.byRound[g.round] || 0) + prize;
      tally.set(sq.holder, t);
    }
  }
  const leaderboard = [...tally.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const pool = poolTotal(board.payouts);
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

export function buildActivity(results, auditRows, tipoff, nowMs) {
  const items = [];
  for (const r of results) {
    const winner = r.home.score >= r.away.score ? r.home : r.away;
    const loser = winner === r.home ? r.away : r.home;
    const line = `${winner.short} ${r.winScore}, ${loser.short} ${r.loseScore}`;
    const who = r.holder || 'Unclaimed square';
    if (r.status === 'post') {
      items.push({
        at: r.date, type: 'result', amount: r.prize ?? undefined,
        text: r.prize ? `${who} wins ${money(r.prize)} — ${line} (${ROUND_LABELS[r.round]})`
                      : `${who}'s square hit — ${line} (${ROUND_LABELS[r.round]}, no payout)`,
      });
    } else {
      items.push({ at: r.date, type: 'live', text: `${who} is holding the square — ${line}, in progress` });
    }
  }
  for (const a of auditRows) {
    if (a.action === 'board.update' || a.action === 'board.digits_drawn' || a.action === 'board.create') {
      const text = a.action === 'board.digits_drawn' ? 'Numbers were drawn for the grid'
        : a.action === 'board.create' ? 'Board created' : 'The admin updated the board';
      items.push({ at: a.at, type: 'board_update', text });
    }
  }
  if (nowMs >= new Date(tipoff).getTime()) {
    items.push({ at: tipoff, type: 'locked', text: 'Board locked at tipoff — no more changes' });
  }
  return items.sort((a, b) => (b.at || '').localeCompare(a.at || '')).slice(0, 200);
}
