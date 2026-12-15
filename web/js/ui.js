// Shared formatting + small UI primitives (toast, bottom sheet, confirm).

import { html, mount, raw } from './html.js';

// Defaults; replaced at boot by `rounds` from GET /api/tournament.
export const ROUND_NAMES = { 0: 'First Four', 1: 'Round of 64', 2: 'Round of 32', 3: 'Sweet 16', 4: 'Elite Eight', 5: 'Final Four', 6: 'Championship' };
export const GAMES_PER_ROUND = { 0: 4, 1: 32, 2: 16, 3: 8, 4: 4, 5: 2, 6: 1 };

export function setRoundNames(r) { if (r && typeof r === 'object') Object.assign(ROUND_NAMES, r); }

export const money = (n) => '$' + Number(n || 0).toLocaleString('en-US');
export const roundName = (r) => (r == null ? '' : ROUND_NAMES[r] || `Round ${r}`);

export function fmtDay(iso) {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' });
}
export function fmtDayLong(iso) {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'America/New_York' });
}
export function fmtTime(iso) {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
export function fmtDateTime(iso) {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export function dayKey(iso) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}
export function relTime(iso) {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return fmtDateTime(iso);
}

let toastTimer;
export function toast(message, kind = 'info') {
  const el = document.getElementById('toast');
  mount(el, html`<div class="toast toast-${kind}" role="status">${message}</div>`);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

// Bottom sheet (modal). Content is an html`` template.
let lastFocus = null;
export function openSheet(title, content) {
  const root = document.getElementById('sheet-root');
  lastFocus = document.activeElement;
  mount(root, html`
    <div class="sheet-backdrop" data-action="close-sheet"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      <div class="sheet-grip" aria-hidden="true"></div>
      <div class="sheet-head">
        <h2 id="sheet-title" class="sheet-title">${title}</h2>
        <button class="icon-btn" data-action="close-sheet" aria-label="Close">${closeIcon()}</button>
      </div>
      <div class="sheet-body">${content}</div>
    </div>`);
  root.hidden = false;
  document.body.classList.add('no-scroll');
  const btn = root.querySelector('.sheet [data-action="close-sheet"]');
  if (btn) btn.focus();
}
export function closeSheet() {
  const root = document.getElementById('sheet-root');
  if (root.hidden) return;
  root.hidden = true;
  root.innerHTML = '';
  document.body.classList.remove('no-scroll');
  if (lastFocus && lastFocus.focus) lastFocus.focus();
}

export function confirmDialog(message, { ok = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    openSheet('Are you sure?', html`
      <p class="sheet-text">${message}</p>
      <div class="btn-row">
        <button class="btn btn-secondary" data-action="confirm-no">Cancel</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-action="confirm-yes">${ok}</button>
      </div>`);
    const root = document.getElementById('sheet-root');
    const handler = (e) => {
      const a = e.target.closest('[data-action]');
      if (!a) return;
      const act = a.dataset.action;
      if (act === 'confirm-yes' || act === 'confirm-no' || act === 'close-sheet') {
        root.removeEventListener('click', handler, true);
        closeSheet();
        resolve(act === 'confirm-yes');
        e.stopPropagation();
      }
    };
    root.addEventListener('click', handler, true);
  });
}

// Small inline SVG icons (stroke style, no emoji).
const svg = (d, label) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${d}</svg>${label ? html`<span class="sr-only">${label}</span>` : ''}`;
export const closeIcon = () => svg(raw('<path d="M6 6l12 12M18 6L6 18"/>'));
export const backIcon = () => svg(raw('<path d="M15 5l-7 7 7 7"/>'));
export const chevronIcon = () => svg(raw('<path d="M9 5l7 7-7 7"/>'));
export const tabIcons = {
  scores: () => svg(raw('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14M3 12h4M17 12h4"/>')),
  grid: () => svg(raw('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>')),
  standings: () => svg(raw('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>')),
  payouts: () => svg(raw('<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>')),
  activity: () => svg(raw('<path d="M3 12h4l3-8 4 16 3-8h4"/>')),
};

export function errorText(err) {
  if (!err) return 'Something went wrong.';
  if (err.code === 'locked') return 'This board locked at tipoff. Names, numbers and payouts can no longer change.';
  if (err.code === 'rate_limited') return 'Too many attempts. Wait a minute and try again.';
  return err.message || 'Something went wrong.';
}

export function liveDot() { return html`<span class="live"><span class="live-dot" aria-hidden="true"></span>Live</span>`; }
