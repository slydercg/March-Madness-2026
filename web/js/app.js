// App shell: session bootstrap, hash router, and delegated event handling.
// Views export { title?, render(ctx) -> html``, onAction?, onSubmit?, onInput?, onChange?, mounted?, unmount? }.

import { api, setBearer, isNative, apiBase } from './api.js';
import { html, mount } from './html.js';
import { closeSheet, openSheet, toast, errorText, backIcon } from './ui.js';
import { themeButton, themeSheetContent, setTheme } from './theme.js';
import { loadEvents } from './events.js';
import { hasStoredSession, unlockStoredSession, clearStoredSession, sessionLocked, lastUnlockMiss } from './native.js';
import { WEB_BUILD } from './version.js';
import { resumePush } from './push.js';
import { installErrorReporting, reportError } from './errors.js';

installErrorReporting();

import * as authView from './views/auth.js';
import * as boardsView from './views/boards.js';
import * as boardView from './views/board.js';
import * as adminView from './views/admin.js';
import * as editorView from './views/editor.js';
import * as paymentsView from './views/payments.js';
import * as accountView from './views/account.js';
import * as healthView from './views/health.js';
import * as funnelView from './views/funnel.js';
import { noteView } from './stats.js';
import * as recapView from './views/recap.js';
import * as groupView from './views/group.js';
import * as updatesView from './views/updates.js';
import * as pickemView from './views/pickem.js';

export const state = { user: null, view: null, params: {}, booted: false };

const ROUTES = [
  { re: /^\/?$/, view: authView, params: () => ({ mode: 'landing' }), public: true },
  { re: /^\/signin$/, view: authView, params: () => ({ mode: 'signin' }), public: true },
  { re: /^\/signup$/, view: authView, params: () => ({ mode: 'signup' }), public: true },
  { re: /^\/signup\/(run|join)$/, view: authView, params: (m) => ({ mode: 'signup', role: m[1] }), public: true },
  { re: /^\/forgot$/, view: authView, params: () => ({ mode: 'forgot' }), public: true },
  { re: /^\/find$/, view: authView, params: () => ({ mode: 'find' }), public: true },
  { re: /^\/reset\/([\w-]+)$/, view: authView, params: (m) => ({ mode: 'reset', token: m[1] }), public: true },
  { re: /^\/verify\/([\w-]+)$/, view: authView, params: (m) => ({ mode: 'verify', token: m[1] }), public: true },
  { re: /^\/boards$/, view: boardsView },
  { re: /^\/b\/([\w-]+)$/, view: boardView, params: (m) => ({ id: m[1] }) },
  { re: /^\/s\/([\w-]+)$/, view: boardView, params: (m) => ({ shareToken: m[1] }), public: true },
  // A shared what-if scenario: the board, then /w/<column score>-<row score>[/<unit>].
  { re: /^\/b\/([\w-]+)\/w\/(\d{1,3})-(\d{1,3})(?:\/(q1|q2|q3|final))?$/, view: boardView, params: (m) => ({ id: m[1], whatIf: { col: +m[2], row: +m[3], unit: m[4] || null } }) },
  { re: /^\/s\/([\w-]+)\/w\/(\d{1,3})-(\d{1,3})(?:\/(q1|q2|q3|final))?$/, view: boardView, params: (m) => ({ shareToken: m[1], whatIf: { col: +m[2], row: +m[3], unit: m[4] || null } }), public: true },
  // The season recap, the public group standings page, and the email-update links.
  { re: /^\/b\/([\w-]+)\/recap$/, view: recapView, params: (m) => ({ id: m[1] }) },
  { re: /^\/s\/([\w-]+)\/recap$/, view: recapView, params: (m) => ({ shareToken: m[1] }), public: true },
  { re: /^\/g\/([\w-]+)$/, view: groupView, params: (m) => ({ token: m[1] }), public: true },
  { re: /^\/p\/([\w-]+)$/, view: pickemView, params: (m) => ({ token: m[1] }), public: true },
  { re: /^\/updates\/(confirm|stop)\/([\w-]+)$/, view: updatesView, params: (m) => ({ action: m[1], token: m[2] }), public: true },
  { re: /^\/pickem\/stop\/([\w-]+)$/, view: updatesView, params: (m) => ({ action: 'pickem-stop', token: m[1] }), public: true },
  { re: /^\/tips\/stop\/([\w-]+)$/, view: updatesView, params: (m) => ({ action: 'tips-stop', token: m[1] }), public: true },
  { re: /^\/admin$/, view: adminView, admin: true },
  { re: /^\/admin\/b\/([\w-]+)$/, view: editorView, params: (m) => ({ id: m[1] }), admin: true },
  { re: /^\/admin\/b\/([\w-]+)\/payments$/, view: paymentsView, params: (m) => ({ id: m[1] }), admin: true },
  { re: /^\/account$/, view: accountView },
  { re: /^\/status$/, view: healthView, public: true },
  { re: /^\/funnel(?:\/(\d{1,3}))?$/, view: funnelView, params: (m) => ({ days: m[1] }) },
];

export function go(path) {
  if (location.hash === '#' + path) route();
  else location.hash = path;
}

export async function refreshUser() {
  try { state.user = (await api('/auth/me')).user; state.authStatus = 200; }
  catch (err) { state.user = null; state.authStatus = err.status; }
  return state.user;
}

export function setUser(user) {
  state.user = user;
  renderChrome();
  if (user) resumePush(go); // re-register this iPhone if notifications were turned on before
}

function renderChrome() {
  const bar = document.getElementById('topbar');
  const v = state.view;
  const title = v && typeof v.title === 'function' ? v.title(state.params) : (v && v.title) || '';
  const back = v && typeof v.back === 'function' ? v.back(state.params) : null;
  const signedIn = !!state.user;
  mount(bar, html`
    <div class="topbar-inner">
      <div class="topbar-left">
        ${back ? html`<a class="icon-btn" href="#${back}" aria-label="Back">${backIcon()}</a>`
               : html`<a class="brand" href="#${signedIn ? '/boards' : '/'}"><img src="assets/icon.svg" alt="" width="28" height="28"><span class="brand-name">Squares Pool</span></a>`}
      </div>
      <div class="topbar-title" aria-live="polite">${back ? title : ''}</div>
      <nav class="topbar-right" aria-label="Account">
        ${themeButton()}
        ${signedIn && state.user.isAdmin && !back ? html`<a class="topbar-link" href="#/admin">Manage</a>` : ''}
        ${signedIn ? html`<a class="topbar-link" href="#/account">Account</a>`
                   : html`<a class="topbar-link" href="#/signin">Sign in</a>`}
      </nav>
    </div>`);
}

let routeSeq = 0;
export async function route() {
  const seq = ++routeSeq;
  const path = location.hash.replace(/^#/, '') || '/';
  let match = null, m = null;
  for (const r of ROUTES) { m = path.match(r.re); if (m) { match = r; break; } }
  if (!match) { go(state.user ? '/boards' : '/'); return; }

  if (!match.public && !state.user) { sessionStorage.setItem('afterLogin', path); go('/signin'); return; }
  if (match.admin && !state.user.isAdmin) { go('/boards'); return; }
  if (match.view === authView && state.user && !path.startsWith('/signup') && !path.startsWith('/reset/')) { go('/boards'); return; }

  closeSheet();
  if (state.view && state.view.unmount) state.view.unmount();
  noteView(match.view.name, path);
  state.view = match.view;
  state.params = match.params ? match.params(m) : {};
  renderChrome();

  const main = document.getElementById('view');
  main.dataset.view = match.view.name || '';
  mount(main, html`<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Loading</div>`);
  try {
    const tpl = await match.view.render(ctx());
    if (seq !== routeSeq) return; // a newer navigation won
    mount(main, tpl);
    renderChrome();
    if (match.view.mounted) match.view.mounted(ctx());
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } catch (err) {
    if (seq !== routeSeq) return;
    if (err.status === 401 && !match.public) { state.user = null; go('/signin'); return; }
    reportError(err, { source: `render:${match.view.name}` });
    mount(main, errorPage(err, path));
  }
}

// A page that failed to load: say what happened in plain words and offer the one useful next step.
function errorPage(err, path) {
  const home = state.user ? html`<a class="btn btn-secondary" href="#/boards">My boards</a>` : html`<a class="btn btn-secondary" href="#/">Home</a>`;
  const retry = html`<button class="btn btn-primary" data-action="retry">Try again</button>`;
  let title = 'Something went wrong', body = errorText(err), actions = html`${retry}${home}`;
  if (err.status === 0 || err.code === 'network') {
    title = 'You’re offline';
    body = 'We couldn’t reach Squares Pool. Check your Wi-Fi or cell signal, then try again.';
  } else if (err.status === 404 && path.startsWith('/s/')) {
    title = 'This link doesn’t work anymore';
    body = 'The organizer may have turned it off or sent a new one. Ask them for the current link.';
    actions = home;
  } else if (err.status === 404) {
    title = 'We can’t find that board';
    body = 'It may have been deleted, or you may not have access to it.';
    actions = home;
  } else if (err.status === 429 || err.code === 'rate_limited') {
    title = 'Slow down a moment';
    body = 'Too many requests from this device. Wait a minute, then try again.';
  } else if (err.status >= 500) {
    title = 'Our side hiccupped';
    body = 'The server had a problem loading this page. It’s usually fixed by trying again in a moment.';
  }
  return html`<div class="empty is-error" role="alert"><h2>${title}</h2><p>${body}</p><div class="btn-row center">${actions}</div></div>`;
}

// ── Offline banner: shown only while the server really can't be reached ──
// Browsers fire 'offline' (and report navigator.onLine false) on brief Wi-Fi or VPN
// changes and after sleep, and don't always fire 'online' afterwards. So the browser's
// word only starts a check; the banner shows when that check fails, and any request
// that reaches the server clears it.
function setOffline(off) {
  let bar = document.getElementById('offline-bar');
  if (off && !bar) {
    bar = document.createElement('p');
    bar.id = 'offline-bar';
    bar.className = 'offline-bar';
    bar.setAttribute('role', 'status');
    bar.textContent = 'You’re offline. Scores and names may be out of date until you reconnect.';
    document.getElementById('topbar').after(bar);
  } else if (!off && bar) {
    bar.remove();
    // A page that failed while offline loads again by itself.
    if (document.querySelector('#view .is-error')) route(); else toast('Back online.');
  }
}
let probing = null;
function checkConnection() {
  probing ||= fetch(apiBase() + '/healthz', { cache: 'no-store', credentials: 'omit', mode: 'no-cors' })
    .then(() => setOffline(false), () => setOffline(true))
    .finally(() => { probing = null; });
  return probing;
}
window.addEventListener('offline', () => setTimeout(checkConnection, 1500));
window.addEventListener('online', checkConnection);
window.addEventListener('api:unreachable', checkConnection);
window.addEventListener('api:reachable', () => setOffline(false));
document.addEventListener('visibilitychange', () => { if (!document.hidden && document.getElementById('offline-bar')) checkConnection(); });
if (!navigator.onLine) checkConnection();

// Re-render the current view in place (keeps route).
export async function rerender() {
  const main = document.getElementById('view');
  try {
    mount(main, await state.view.render(ctx()));
    renderChrome();
    if (state.view.mounted) state.view.mounted(ctx());
  } catch (err) { reportError(err, { source: 'rerender' }); toast(errorText(err), 'error'); }
}

function ctx() { return { state, params: state.params, go, rerender, setUser, refreshUser }; }

// ── Delegated events ──────────────────────────────────────────────────────
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (action === 'close-sheet') { e.preventDefault(); closeSheet(); return; }
  if (action === 'retry') { e.preventDefault(); route(); return; }
  if (action === 'theme-sheet') { e.preventDefault(); openSheet('Appearance', themeSheetContent()); return; }
  if (action === 'theme') { e.preventDefault(); setTheme(el.dataset.themeSet); return; }
  if (state.view && state.view.onAction) {
    e.preventDefault();
    try { await state.view.onAction(action, el, ctx(), e); } catch (err) { reportError(err, { source: `action:${action}` }); toast(errorText(err), 'error'); }
  }
});
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form || !state.view || !state.view.onSubmit) return;
  e.preventDefault();
  const btn = form.querySelector('[type="submit"]');
  if (btn) btn.disabled = true;
  try { await state.view.onSubmit(form.dataset.form, form, ctx()); }
  catch (err) { reportError(err, { source: `form:${form.dataset.form}` }); showFormError(form, err); }
  finally { if (btn && document.body.contains(btn)) btn.disabled = false; }
});
for (const type of ['input', 'change']) {
  document.addEventListener(type, (e) => {
    const h = type === 'input' ? 'onInput' : 'onChange';
    if (state.view && state.view[h]) state.view[h](e.target, ctx(), e);
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeSheet(); return; }
  // Tab lists (board sections, game days): Left/Right, Home and End move between tabs and
  // select, as the ARIA tabs pattern asks; Tab itself leaves the list.
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  const tab = e.target.closest?.('[role="tab"]');
  const list = tab && tab.closest('[role="tablist"]');
  if (!list) return;
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const i = tabs.indexOf(tab);
  const next = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs[tabs.length - 1]
    : tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
  if (!next || next === tab) return;
  e.preventDefault();
  next.focus();
  next.click();
  // Selecting a tab repaints the view, which replaces the buttons: put focus back on the
  // same tab by id once the new markup is in.
  const id = next.id;
  if (id) setTimeout(() => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.focus(); }, 120);
});

export function showFormError(form, err) {
  let box = form.querySelector('.form-error');
  if (!box) { box = document.createElement('p'); box.className = 'form-error'; box.setAttribute('role', 'alert'); form.prepend(box); }
  // A field-level message is more useful than "check the highlighted fields" on a one-field form.
  const fieldMsgs = err && err.fields ? Object.values(err.fields).filter(Boolean) : [];
  box.textContent = fieldMsgs.length && err.code === 'validation' ? fieldMsgs.join(' ') : errorText(err);
  if (err && err.fields) {
    for (const [name, msg] of Object.entries(err.fields)) {
      const input = form.querySelector(`[name="${CSS.escape(name)}"]`);
      if (input) { input.setAttribute('aria-invalid', 'true'); input.title = msg; }
    }
  }
}

window.addEventListener('hashchange', route);

// ── Boot ──────────────────────────────────────────────────────────────────
async function boot() {
  let usedStored = false, restore = 'none';
  if (isNative() && (await hasStoredSession())) {
    const token = await unlockStoredSession();
    if (token) { setBearer(token); usedStored = true; restore = sessionLocked() ? 'locked-ok' : 'plain-ok'; }
    else restore = sessionLocked() ? `locked-${lastUnlockMiss() || 'miss'}` : 'plain-miss'; // locked-cancelled: Face ID/passcode dismissed; locked-missing: Keychain empty
  }
  // Events (names, rounds, payout units) come from the server so a new season never needs a client release.
  await Promise.all([refreshUser(), loadEvents()]);
  if (usedStored && state.authStatus === 401) { await clearStoredSession(); setBearer(null); restore = 'rejected'; } // stored token expired/revoked
  state.booted = true;
  route();
  if (isNative()) bootDiagnostics(restore);
}

// One line per app launch so a sign-in that did not survive a relaunch is visible in
// Sentry: which web build the app bundles, which native plugins resolved, how the stored
// session was restored. A clean restore reports once a day; anything else, every time.
function bootDiagnostics(restore) {
  const cap = window.Capacitor || {};
  const plugins = Array.isArray(cap.PluginHeaders) ? cap.PluginHeaders.map((h) => h && h.name).filter(Boolean) : [];
  const day = new Date().toISOString().slice(0, 10);
  const clean = restore === 'plain-ok' || restore === 'locked-ok';
  if (clean && localStorage.getItem('diag:boot') === day) return;
  localStorage.setItem('diag:boot', day);
  const detail = `web ${WEB_BUILD}; platform ${typeof cap.getPlatform === 'function' ? cap.getPlatform() : 'native'}; plugins ${plugins.join(',') || 'none'}; restore ${restore}; auth ${state.authStatus || 'n/a'}; locked ${sessionLocked()}`;
  api('/client-errors', { method: 'POST', body: { message: `iOS app boot: ${restore}`, detail, level: 'info', platform: 'native', version: WEB_BUILD } }).catch(() => {});
}

// Retry the stored session without a password: used by the sign-in page's Unlock button
// when Face ID or the passcode prompt was dismissed at launch.
export async function retryStoredSession() {
  const token = await unlockStoredSession();
  if (!token) return false;
  setBearer(token);
  const user = await refreshUser();
  if (!user) { setBearer(null); return false; }
  setUser(user);
  return true;
}

// Coming back from another app: if the WebView was reloaded meanwhile the boot above already
// ran; if not, nothing to do. Only when the session is somehow gone while one is stored
// (a request that lost the bearer) is it restored here, silently.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !isNative() || state.user || !state.booted) return;
  if (sessionLocked() || !(await hasStoredSession())) return;
  if (await retryStoredSession()) route();
});
boot();
