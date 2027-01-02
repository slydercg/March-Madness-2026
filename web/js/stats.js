// Anonymous page-view counts (docs/API.md "Funnel"): which screens get opened, on the web and
// in the app, batched and sent a few times a minute. No ids, no paths with tokens, no cookies:
// the server keeps one number per day per screen.
import { api, client } from './api.js';

const NAMES = { auth: null, board: 'board', boards: 'boards', recap: 'recap', group: 'group', pickem: 'pickem', admin: 'admin', editor: 'editor', payments: 'payments', account: 'account', health: 'status', updates: 'other', funnel: 'funnel' };
const queue = new Map();
let timer = null;

/** Called by the router with the view and the hash path it matched. */
export function noteView(viewName, path) {
  let route = NAMES[viewName];
  if (viewName === 'auth') route = path.startsWith('/signup') ? 'signup' : path.startsWith('/signin') ? 'signin' : 'home';
  if (viewName === 'board' && path.startsWith('/s/')) route = 'share';
  if (!route) route = 'other';
  queue.set(route, (queue.get(route) || 0) + 1);
  if (!timer) timer = setTimeout(flush, 15000);
}

export function flush() {
  clearTimeout(timer); timer = null;
  if (!queue.size) return;
  const views = [...queue].map(([route, n]) => ({ route, client: client(), n: Math.min(50, n) })).slice(0, 40);
  queue.clear();
  api('/stats/views', { method: 'POST', body: { views }, keepalive: true }).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
window.addEventListener('pagehide', flush);
