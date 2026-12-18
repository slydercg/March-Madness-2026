// Payment handles → labelled, linkable methods. Shared by the participant board and the admin
// payments page. The app never moves money; these open the organizer's own payment apps.
// `amount` (dollars) and `note` prefill the payment where the app allows it, so a person
// taps once and lands on "Pay @organizer $30 · Boosters squares x3".
export function payMethods(handles, { amount = 0, note = '' } = {}) {
  if (!handles) return [];
  const out = [];
  const amt = amount > 0 ? String(Math.round(amount * 100) / 100) : '';
  if (handles.venmo) {
    const h = encodeURIComponent(handles.venmo);
    const href = amt
      ? `https://account.venmo.com/pay?txn=pay&recipients=${h}&amount=${amt}${note ? `&note=${encodeURIComponent(note)}` : ''}`
      : `https://venmo.com/u/${h}`;
    out.push({ key: 'venmo', label: 'Venmo', value: '@' + handles.venmo, href });
  }
  if (handles.cashapp) out.push({ key: 'cashapp', label: 'Cash App', value: '$' + handles.cashapp, href: `https://cash.app/$${encodeURIComponent(handles.cashapp)}${amt ? `/${amt}` : ''}` });
  if (handles.paypal) {
    const ok = /^[\w.-]+$/.test(handles.paypal);
    out.push({ key: 'paypal', label: 'PayPal', value: handles.paypal, href: ok ? `https://paypal.me/${encodeURIComponent(handles.paypal)}${amt ? `/${amt}USD` : ''}` : null });
  }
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
