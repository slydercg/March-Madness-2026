// Payment handles → labelled, linkable methods. Shared by the participant board and the admin
// payments page. The app never moves money; these open the organizer's own payment apps.
export function payMethods(handles) {
  if (!handles) return [];
  const out = [];
  if (handles.venmo) out.push({ key: 'venmo', label: 'Venmo', value: '@' + handles.venmo, href: `https://venmo.com/u/${encodeURIComponent(handles.venmo)}` });
  if (handles.cashapp) out.push({ key: 'cashapp', label: 'Cash App', value: '$' + handles.cashapp, href: `https://cash.app/$${encodeURIComponent(handles.cashapp)}` });
  if (handles.paypal) out.push({ key: 'paypal', label: 'PayPal', value: handles.paypal, href: /^[\w.-]+$/.test(handles.paypal) ? `https://paypal.me/${encodeURIComponent(handles.paypal)}` : null });
  if (handles.zelle) out.push({ key: 'zelle', label: 'Zelle', value: handles.zelle, href: null });
  return out;
}

// Squares, paid count and amount due for one name on the board.
export function balanceFor(board, name) {
  const q = (name || '').trim().toLowerCase();
  if (!q) return null;
  let squares = 0, paid = 0;
  board.grid.forEach((row, r) => row.forEach((nm, c) => {
    if (nm && nm.toLowerCase() === q) { squares++; if (board.paid && board.paid[r][c]) paid++; }
  }));
  if (!squares) return null;
  return { squares, paid, owed: (squares - paid) * (board.squarePrice || 0) };
}
