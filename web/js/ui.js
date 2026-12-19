// Shared formatting + small UI primitives (toast, bottom sheet, confirm).

import { html, mount, raw } from './html.js';

export const money = (n) => '$' + Number(n || 0).toLocaleString('en-US');

// Label for a round / payout unit key of an event ("Wild Card", "Halftime").
export function unitName(ev, key) {
  if (key == null) return '';
  const k = String(key);
  const u = ((ev && ev.payoutUnits) || []).find((x) => String(x.key) === k);
  return (ev && ev.rounds && ev.rounds[k]) || (u && u.label) || `Round ${k}`;
}

// How the grid's axes read for an event. Columns hold `winDigits`, rows `loseDigits`.
export function axes(ev) {
  if (ev && ev.axis === 'home-away') {
    const m = ev.matchup || {};
    const nm = (t, d) => (t && (t.short || t.abbr || t.name)) || d;
    const ab = (t, d) => (t && (t.abbr || t.short)) || d;
    return {
      homeAway: true,
      col: nm(m.home, 'Home'), row: nm(m.away, 'Away'),
      colShort: ab(m.home, 'Home'), rowShort: ab(m.away, 'Away'),
      colWho: m.home ? `${nm(m.home, 'Home')} (home)` : 'the home team',
      rowWho: m.away ? `${nm(m.away, 'Away')} (away)` : 'the away team',
      named: !!(m.home && m.away),
    };
  }
  const l = (ev && ev.axisLabels) || {};
  return {
    homeAway: false,
    col: l.col || 'Winner', row: l.row || 'Loser', colShort: 'Win', rowShort: 'Lose',
    colWho: 'the winning team', rowWho: 'the losing team', named: false,
  };
}

export function fmtDay(iso) {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}
export function fmtDayLong(iso) {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}
export function fmtTime(iso) {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
// "Fri, Dec 18, 8:00 PM"
export function fmtWhen(iso, { dateOnly = false } = {}) {
  const o = { weekday: 'short', month: 'short', day: 'numeric' };
  if (!dateOnly) Object.assign(o, { hour: 'numeric', minute: '2-digit' });
  return new Date(iso).toLocaleString('en-US', o);
}
export function fmtDateTime(iso) {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export function dayKey(iso) {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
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
  mount(el, html`<div class="toast toast-${kind}" role="${kind === 'error' ? 'alert' : 'status'}">${message}</div>`);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

// Bottom sheet (modal). Content is an html`` template. While it is open the page behind is
// inert (no focus, no VoiceOver swipes into it), Tab cycles inside the sheet, focus starts on
// the title so a screen reader announces what opened, and goes back where it was on close.
let lastFocus = null;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const BEHIND = () => ['topbar', 'view', 'ad-root'].map((id) => document.getElementById(id)).filter(Boolean);
function trapTab(e) {
  if (e.key !== 'Tab') return;
  const sheet = document.querySelector('#sheet-root .sheet');
  if (!sheet) return;
  const items = [...sheet.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (!items.length) { e.preventDefault(); return; }
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && (document.activeElement === first || document.activeElement === sheet.querySelector('.sheet-title'))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}
export function openSheet(title, content) {
  const root = document.getElementById('sheet-root');
  if (root.hidden) lastFocus = document.activeElement;
  mount(root, html`
    <div class="sheet-backdrop" data-action="close-sheet"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      <div class="sheet-grip" aria-hidden="true"></div>
      <div class="sheet-head">
        <h2 id="sheet-title" class="sheet-title" tabindex="-1">${title}</h2>
        <button class="icon-btn" data-action="close-sheet" aria-label="Close">${closeIcon()}</button>
      </div>
      <div class="sheet-body">${content}</div>
    </div>`);
  root.hidden = false;
  document.body.classList.add('no-scroll');
  for (const el of BEHIND()) el.inert = true;
  document.addEventListener('keydown', trapTab, true);
  const auto = root.querySelector('.sheet [autofocus]');
  (auto || root.querySelector('.sheet-title')).focus({ preventScroll: true });
}
export function closeSheet() {
  const root = document.getElementById('sheet-root');
  if (root.hidden) return;
  root.hidden = true;
  root.innerHTML = '';
  document.body.classList.remove('no-scroll');
  for (const el of BEHIND()) el.inert = false;
  document.removeEventListener('keydown', trapTab, true);
  if (lastFocus && lastFocus.focus && document.body.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
  lastFocus = null;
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

// Sport-themed tab icons: board / games / money, per board theme (css/themes.css).
export const sportIcons = {
  court: {
    board: () => svg(raw('<circle cx="12" cy="12" r="9"/><path d="M3.5 9.5c3 .8 5.5.6 8.5-1.5s5.5-2.3 8.5-1.5M3.5 14.5c3-.8 5.5-.6 8.5 1.5s5.5 2.3 8.5 1.5M12 3v18"/>')),
    games: () => svg(raw('<path d="M4 4v16M4 6h16v6a8 8 0 0 1-16 0z"/><path d="M8 12h8M9 12l1 7M15 12l-1 7"/>')),
    money: () => svg(raw('<path d="M8 4h8v3a4 4 0 0 1-8 0zM6 4H4v2a3 3 0 0 0 3 3M18 4h2v2a3 3 0 0 1-3 3M12 11v4M9 20h6M12 15v5"/>')),
  },
  gridiron: {
    board: () => svg(raw('<path d="M3 15.5C3 9 9 3 15.5 3 19 3 21 5 21 8.5 21 15 15 21 8.5 21 5 21 3 19 3 15.5z"/><path d="M8 16l8-8M9.5 12.5l2 2M12.5 9.5l2 2"/>')),
    games: () => svg(raw('<path d="M4 4v16M20 4v16M4 10h16M12 10v10"/>')),
    money: () => svg(raw('<path d="M8 4h8v3a4 4 0 0 1-8 0zM6 4H4v2a3 3 0 0 0 3 3M18 4h2v2a3 3 0 0 1-3 3M12 11v4M9 20h6M12 15v5"/>')),
  },
  diamond: {
    board: () => svg(raw('<circle cx="12" cy="12" r="9"/><path d="M6.5 5.5c2 2.5 2 10.5 0 13M17.5 5.5c-2 2.5-2 10.5 0 13M7.8 8.5l1.4.3M7.6 11l1.6 0M7.8 13.5l1.4-.3M16.2 8.5l-1.4.3M16.4 11l-1.6 0M16.2 13.5l-1.4-.3"/>')),
    games: () => svg(raw('<path d="M12 4l8 8-8 8-8-8z"/><path d="M12 20V12M12 12L4 12M12 12l8 0"/><circle cx="12" cy="12" r="1.2"/>')),
    money: () => svg(raw('<path d="M8 4h8v3a4 4 0 0 1-8 0zM6 4H4v2a3 3 0 0 0 3 3M18 4h2v2a3 3 0 0 1-3 3M12 11v4M9 20h6M12 15v5"/>')),
  },
  pitch: {
    board: () => svg(raw('<circle cx="12" cy="12" r="9"/><path d="M12 7l4 3-1.5 4.5h-5L8 10z"/><path d="M12 7V3.5M16 10l3.4-1M14.5 14.5l2 3M9.5 14.5l-2 3M8 10L4.6 9"/>')),
    games: () => svg(raw('<path d="M3 20V7h18v13"/><path d="M3 20h18M3 7l18 13M21 7L3 20M12 7v13"/><circle cx="8" cy="20" r="1.6" fill="currentColor"/>')),
    money: () => svg(raw('<path d="M8 4h8v3a4 4 0 0 1-8 0zM6 4H4v2a3 3 0 0 0 3 3M18 4h2v2a3 3 0 0 1-3 3M12 11v4M9 20h6M12 15v5"/>')),
  },
};
// Small filled badge next to a themed board's title.
export function emblem(sport) {
  if (sport === 'court') return html`<svg class="emblem" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10" fill="#e8742a"/><path d="M2.5 9c3 1 6 1 9.5-1.5S18.5 5 21.5 6M2.5 15c3-1 6-1 9.5 1.5s6.5 2.5 9.5 1.5M12 2v20" stroke="#4a2410" stroke-width="1.4" fill="none"/></svg>`;
  if (sport === 'diamond') return html`<svg class="emblem" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10" fill="#f4f1ea" stroke="#c9c2b4" stroke-width="1"/><path d="M6 4.5c2.6 2.8 2.6 12.2 0 15M18 4.5c-2.6 2.8-2.6 12.2 0 15" stroke="#d7263d" stroke-width="1.6" fill="none"/><path d="M7.4 7.5l1.6.4M7 10l1.7.1M7 12.5l1.7-.1M7.4 15l1.6-.4M16.6 7.5l-1.6.4M17 10l-1.7.1M17 12.5l-1.7-.1M16.6 15l-1.6-.4" stroke="#d7263d" stroke-width="1.2"/></svg>`;
  if (sport === 'pitch') return html`<svg class="emblem" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10" fill="#f4f4f4" stroke="#333" stroke-width="1"/><path d="M12 6.5l4.3 3.1-1.6 5h-5.4l-1.6-5z" fill="#222"/><path d="M12 6.5V2.5M16.3 9.6l3.8-1.2M14.7 14.6l2.4 3.2M9.3 14.6l-2.4 3.2M7.7 9.6L3.9 8.4" stroke="#222" stroke-width="1.4"/></svg>`;
  if (sport === 'gridiron') return html`<svg class="emblem" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 15.5C3 9 9 3 15.5 3 19 3 21 5 21 8.5 21 15 15 21 8.5 21 5 21 3 19 3 15.5z" fill="#8a4b1f" stroke="#5a2e10" stroke-width="1"/><path d="M8 16l8-8M9.5 12.5l2 2M13 9l2 2" stroke="#fff" stroke-width="1.5"/></svg>`;
  return '';
}

export function errorText(err) {
  if (!err) return 'Something went wrong.';
  if (err.code === 'locked') return 'This board is locked because its first game has started. Names, numbers and payouts can no longer change.';
  if (err.code === 'rate_limited') return 'Too many attempts. Wait a minute and try again.';
  return err.message || 'Something went wrong.';
}

export function liveDot() { return html`<span class="live"><span class="live-dot" aria-hidden="true"></span>Live</span>`; }
