// Where a board stands, and what the person on this device has won on it.
// Pure functions over a BoardView, so they can be tested in Node.

export const filledOf = (board) => (board.namesHidden && board.taken ? board.taken.flat().filter(Boolean).length : board.grid.flat().filter((s) => String(s || '').trim()).length);

/**
 * { key: 'setup'|'ready'|'live'|'playing'|'final', filled, drawn, at }
 *  setup:   before the lock, squares still open or numbers not drawn
 *  ready:   before the lock, full and drawn; `at` is the lock time
 *  live:    a game that pays is in progress
 *  playing: locked, between games; `at` is the next game's start
 *  final:   locked and no game left to play
 */
export function boardStatus(view) {
  const b = view.board;
  const filled = filledOf(b);
  const drawn = !!(b.winDigits && b.loseDigits);
  if (!b.locked) {
    return filled < 100 || !drawn ? { key: 'setup', filled, drawn } : { key: 'ready', filled, drawn, at: b.tipoff };
  }
  if (view.totals && view.totals.gamesLive) return { key: 'live', filled, drawn };
  const next = (view.games || [])
    .filter((g) => g.status === 'pre' && g.round != null)
    .sort((x, y) => new Date(x.date) - new Date(y.date))[0];
  return next ? { key: 'playing', filled, drawn, at: next.date } : { key: 'final', filled, drawn };
}

/** Money won by the squares whose name contains `name` (case-insensitive), as on the board page. */
export function winningsFor(view, name) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return null;
  const rows = (view.leaderboard || []).filter((r) => r.name && r.name.toLowerCase().includes(q));
  const squares = view.board.grid.flat().filter((n) => n && n.toLowerCase().includes(q)).length;
  return { total: rows.reduce((s, r) => s + (r.total || 0), 0), wins: rows.reduce((s, r) => s + (r.wins || 0), 0), squares };
}

/** A pasted share link, or just its token, to the app route that opens it. */
export function shareRouteFrom(text) {
  const s = String(text || '').trim();
  const m = /#\/s\/([\w-]{20,100})/.exec(s) || /^([\w-]{20,100})$/.exec(s);
  return m ? `/s/${m[1]}` : null;
}
