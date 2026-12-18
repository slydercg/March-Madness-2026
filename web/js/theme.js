// Appearance: Light, Dark or System. The choice is per device (localStorage); tokens.css reads
// <html data-theme> and otherwise follows prefers-color-scheme. theme-boot.js applies the saved
// choice before first paint; this module owns the control and later changes.
import { html, raw } from './html.js';

const KEY = 'theme';
export const THEMES = [
  ['system', 'System', raw('<path d="M4 6h16v10H4zM8 20h8M12 16v4"/>')],
  ['light', 'Light', raw('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>')],
  ['dark', 'Dark', raw('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>')],
];

export function getTheme() {
  try { const t = localStorage.getItem(KEY); return t === 'light' || t === 'dark' ? t : 'system'; } catch { return 'system'; }
}

// What is on screen right now, resolved through the device setting when the choice is System.
export function effectiveTheme() {
  const t = getTheme();
  if (t !== 'system') return t;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function setTheme(mode) {
  const t = mode === 'light' || mode === 'dark' ? mode : 'system';
  try { if (t === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch { /* private mode */ }
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  paintControls();
  document.dispatchEvent(new CustomEvent('themechange', { detail: { theme: t } }));
  return t;
}

const icon = (d) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${d}</svg>`;

// A three-way segmented control. Clicks are handled globally in app.js (data-action="theme").
export function themeControl({ compact = false } = {}) {
  const cur = getTheme();
  return html`
    <div class="theme-seg ${compact ? 'is-compact' : ''}" role="group" aria-label="Appearance">
      ${THEMES.map(([k, label, d]) => html`
        <button type="button" class="theme-opt ${cur === k ? 'is-on' : ''}" data-action="theme" data-theme-set="${k}" aria-pressed="${cur === k ? 'true' : 'false'}">
          ${icon(d)}<span>${label}</span>
        </button>`)}
    </div>`;
}

// The topbar button shows the theme in effect; the sheet it opens holds the full control.
export function themeButton() {
  const eff = effectiveTheme();
  const [, , d] = THEMES.find(([k]) => k === eff) || THEMES[0];
  return html`<button class="icon-btn theme-btn" data-action="theme-sheet" aria-label="Appearance: ${getTheme() === 'system' ? 'system' : eff}" title="Appearance">${icon(d)}</button>`;
}

export function themeSheetContent() {
  return html`
    <div class="theme-sheet">
      ${themeControl()}
      <p class="hint">System follows your device’s light and dark setting. Your choice is remembered on this device.</p>
    </div>`;
}

// Refresh every control and button on the page after a change, without a full re-render.
function paintControls() {
  const cur = getTheme();
  document.querySelectorAll('[data-theme-set]').forEach((b) => {
    const on = b.dataset.themeSet === cur;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  document.querySelectorAll('.theme-btn').forEach((b) => { b.replaceWith(mountable(themeButton())); });
}
function mountable(tpl) { const t = document.createElement('template'); t.innerHTML = String(tpl); return t.content.firstElementChild; }

// Keep the topbar icon honest when the device flips while "System" is chosen.
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (getTheme() === 'system') paintControls(); });
