// Per-board team color. An organizer can pick any color (Hornets gold, a pale pastel...);
// we adjust it so that, in each theme, accent text and links reach 4.5:1 against the page,
// and the label on a filled accent button reaches 4.5:1 too. Pure functions are exported
// for tests; applyTeamColor() is the only one that touches the DOM.

// Surfaces the accent must read against; keep in sync with css/tokens.css.
export const SURFACES = {
  light: ['#fffcf5', '#f3efe6'],
  dark: ['#1d1b17', '#14130f'],
};
const INK = { light: '#1c1a16', dark: '#f1ede4' };
const AA = 4.5;

export function parseHex(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, c => c + c) : m[1];
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
}

export const toHex = rgb => '#' + rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');

export function luminance(hex) {
  const [r, g, b] = parseHex(hex).map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export function mix(a, b, t) {
  const A = parseHex(a), B = parseHex(b);
  return toHex(A.map((v, i) => v + (B[i] - v) * t));
}

// Move the color toward black (light theme) or white (dark theme) in small steps until it
// reads on every surface of that theme. Hue survives; only lightness changes.
export function readableOn(hex, theme) {
  const toward = theme === 'dark' ? '#ffffff' : '#000000';
  let c = toHex(parseHex(hex));
  for (let i = 0; i < 40 && SURFACES[theme].some(s => contrast(c, s) < AA); i++) c = mix(c, toward, 0.06);
  return c;
}

// Variables for one theme:
//   accent / accentSoft / focus: text, links, selected tints, focus ring (adjusted to 4.5:1).
//   fill / fillInk: filled buttons and chips. Keeps the team's true color when a black or
//   white label reads on it at 4.5:1 (Hornets gold stays gold); otherwise uses the accent.
export function teamPalette(hex, theme) {
  if (!parseHex(hex)) return null;
  const accent = readableOn(hex, theme);
  const white = contrast('#ffffff', accent), black = contrast('#111111', accent);
  const accentInk = white >= black ? '#ffffff' : '#111111';
  const accentSoft = mix(SURFACES[theme][0], accent, theme === 'dark' ? 0.2 : 0.13);
  const base = toHex(parseHex(hex));
  const onBase = contrast('#ffffff', base) >= contrast('#111111', base) ? '#ffffff' : '#111111';
  const [fill, fillInk] = contrast(onBase, base) >= AA ? [base, onBase] : [accent, accentInk];
  return { accent, accentInk, accentSoft, focus: accent, fill, fillInk, ink: INK[theme] };
}

const media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
export function currentTheme() {
  const forced = document.documentElement.dataset.theme;
  if (forced === 'dark' || forced === 'light') return forced;
  return media && media.matches ? 'dark' : 'light';
}

// Apply (or clear, with a falsy color) a team color to an element and its subtree.
export function applyTeamColor(el, hex) {
  if (!el) return;
  const p = hex && teamPalette(hex, currentTheme());
  for (const [prop, key] of [['--accent', 'accent'], ['--accent-ink', 'accentInk'], ['--accent-soft', 'accentSoft'], ['--focus', 'focus'], ['--accent-fill', 'fill'], ['--accent-fill-ink', 'fillInk']]) {
    if (p) el.style.setProperty(prop, p[key]); else el.style.removeProperty(prop);
  }
  if (p) el.dataset.team = hex; else delete el.dataset.team;
}

// Re-apply when the theme changes, so the color is recomputed for the other theme.
export function refreshTeamColors() {
  document.querySelectorAll('[data-team]').forEach(el => applyTeamColor(el, el.dataset.team));
}
if (media) media.addEventListener('change', refreshTeamColors);
