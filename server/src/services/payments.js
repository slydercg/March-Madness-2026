// Who has paid for their squares. Pure arithmetic over a hydrated board; no money moves
// through the app, the organizer collects it and ticks squares off here.

// Per-name roll-up plus totals. Names are compared as the grid stores them (already cleaned).
export function paymentSummary(board) {
  const price = board.squarePrice || 0;
  const byName = new Map();
  let sold = 0, paidCount = 0;
  board.grid.forEach((row, r) => row.forEach((nm, c) => {
    if (!nm) return;
    sold++;
    const paid = !!(board.paid && board.paid[r] && board.paid[r][c]);
    if (paid) paidCount++;
    const e = byName.get(nm) || { name: nm, squares: 0, paid: 0, cells: [] };
    e.squares++;
    if (paid) e.paid++;
    e.cells.push({ r, c, paid });
    byName.set(nm, e);
  }));
  const rem = board.reminders || {};
  const remindedAt = nm => { const k = Object.keys(rem).find(x => x.toLowerCase() === nm.toLowerCase()); return k ? rem[k] : null; };
  const people = [...byName.values()]
    .map(e => ({ ...e, owed: (e.squares - e.paid) * price, remindedAt: remindedAt(e.name) }))
    .sort((a, b) => (b.owed - a.owed) || a.name.localeCompare(b.name));
  return {
    price,
    handles: board.payHandles || null,
    sold,
    paid: paidCount,
    unpaid: sold - paidCount,
    collected: paidCount * price,
    outstanding: (sold - paidCount) * price,
    people,
  };
}

// What one participant sees about their own squares: never other people's balances.
export function paymentFor(board, name) {
  if (!name) return null;
  const s = paymentSummary(board);
  const me = s.people.find(p => p.name.toLowerCase() === name.toLowerCase());
  return me ? { squares: me.squares, paid: me.paid, owed: me.owed } : null;
}
