// App shell: session bootstrap, hash router, and delegated event handling.
// Views export { title?, render(ctx) -> html``, onAction?, onSubmit?, onInput?, onChange?, mounted?, unmount? }.

import { api, setBearer, isNative } from './api.js';
import { html, mount } from './html.js';
import { closeSheet, toast, errorText, backIcon, setRoundNames } from './ui.js';
import { hasStoredSession, unlockStoredSession, clearStoredSession } from './native.js';

import * as authView from './views/auth.js';
import * as boardsView from './views/boards.js';
import * as boardView from './views/board.js';
import * as adminView from './views/admin.js';
import * as editorView from './views/editor.js';
import * as accountView from './views/account.js';

export const state = { user: null, view: null, params: {}, booted: false };

const ROUTES = [
  { re: /^\/?$/, view: authView, params: () => ({ mode: 'landing' }), public: true },
  { re: /^\/signin$/, view: authView, params: () => ({ mode: 'signin' }), public: true },
  { re: /^\/signup$/, view: authView, params: () => ({ mode: 'signup' }), public: true },
  { re: /^\/boards$/, view: boardsView },
  { re: /^\/b\/([\w-]+)$/, view: boardView, params: (m) => ({ id: m[1] }) },
  { re: /^\/s\/([\w-]+)$/, view: boardView, params: (m) => ({ shareToken: m[1] }), public: true },
  { re: /^\/admin$/, view: adminView, admin: true },
  { re: /^\/admin\/b\/([\w-]+)$/, view: editorView, params: (m) => ({ id: m[1] }), admin: true },
  { re: /^\/account$/, view: accountView },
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

export function setUser(user) { state.user = user; renderChrome(); }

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
  if (match.view === authView && state.user && path !== '/signup') { go('/boards'); return; }

  closeSheet();
  if (state.view && state.view.unmount) state.view.unmount();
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
    mount(main, html`<div class="empty"><h2>Can’t open this page</h2><p>${errorText(err)}</p><a class="btn btn-secondary" href="#/boards">Back to my boards</a></div>`);
  }
}

// Re-render the current view in place (keeps route).
export async function rerender() {
  const main = document.getElementById('view');
  try {
    mount(main, await state.view.render(ctx()));
    renderChrome();
    if (state.view.mounted) state.view.mounted(ctx());
  } catch (err) { toast(errorText(err), 'error'); }
}

function ctx() { return { state, params: state.params, go, rerender, setUser, refreshUser }; }

// ── Delegated events ──────────────────────────────────────────────────────
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (action === 'close-sheet') { e.preventDefault(); closeSheet(); return; }
  if (state.view && state.view.onAction) {
    e.preventDefault();
    try { await state.view.onAction(action, el, ctx(), e); } catch (err) { toast(errorText(err), 'error'); }
  }
});
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form || !state.view || !state.view.onSubmit) return;
  e.preventDefault();
  const btn = form.querySelector('[type="submit"]');
  if (btn) btn.disabled = true;
  try { await state.view.onSubmit(form.dataset.form, form, ctx()); }
  catch (err) { showFormError(form, err); }
  finally { if (btn && document.body.contains(btn)) btn.disabled = false; }
});
for (const type of ['input', 'change']) {
  document.addEventListener(type, (e) => {
    const h = type === 'input' ? 'onInput' : 'onChange';
    if (state.view && state.view[h]) state.view[h](e.target, ctx(), e);
  });
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

export function showFormError(form, err) {
  let box = form.querySelector('.form-error');
  if (!box) { box = document.createElement('p'); box.className = 'form-error'; box.setAttribute('role', 'alert'); form.prepend(box); }
  box.textContent = errorText(err);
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
  let usedStored = false;
  if (isNative() && (await hasStoredSession())) {
    const token = await unlockStoredSession();
    if (token) { setBearer(token); usedStored = true; }
  }
  // Round labels come from the server so a renamed round never needs a client release.
  const t = api('/tournament').then((r) => setRoundNames(r && r.rounds)).catch(() => {});
  await Promise.all([refreshUser(), t]);
  if (usedStored && state.authStatus === 401) { await clearStoredSession(); setBearer(null); } // stored token expired/revoked
  state.booted = true;
  route();
}
boot();
