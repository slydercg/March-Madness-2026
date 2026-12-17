// WCAG AA contrast for the design tokens (web/css/tokens.css) and the team-color helper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrast, teamPalette, SURFACES } from '../../web/js/color.js';

const css = readFileSync(new URL('../../web/css/tokens.css', import.meta.url), 'utf8');
function block(selector) {
  const start = css.indexOf(selector + ' {');
  assert.ok(start >= 0, `missing ${selector}`);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map(m => [m[1], m[2].toLowerCase()]));
}
const themes = {
  light: block(':root'),
  dark: block(':root[data-theme="dark"]'),
};

test('the two dark blocks (forced and system) are identical', () => {
  assert.deepEqual(block(':root:not([data-theme="light"])'), themes.dark);
});

test('color.js surfaces match the tokens', () => {
  for (const t of ['light', 'dark']) assert.deepEqual(SURFACES[t], [themes[t].surface, themes[t].bg]);
});

// [foreground, background, minimum]. 4.5 for text, 3 for large text and UI shapes.
const PAIRS = [
  ...['ink', 'ink-2', 'ink-3'].flatMap(f => ['bg', 'surface', 'surface-2'].map(b => [f, b, 4.5])),
  ...['accent', 'money', 'live', 'danger', 'warn'].flatMap(f => ['bg', 'surface'].map(b => [f, b, 4.5])),
  ['accent-ink', 'accent', 4.5], ['accent', 'accent-soft', 4.5], ['ink', 'accent-soft', 4.5],
  ['ink', 'hit', 4.5], ['ink', 'win-1', 4.5], ['ink', 'win-2', 4.5], ['ink-3', 'hit', 4.5],
  ['bg', 'ink', 4.5], // toast
  ['line-strong', 'surface', 1.5], // hairlines are decoration, but must be visible
];

for (const [name, tokens] of Object.entries(themes)) {
  test(`${name} theme meets contrast targets`, () => {
    const fails = PAIRS.filter(([f, b, min]) => contrast(tokens[f], tokens[b]) < min)
      .map(([f, b, min]) => `${f} on ${b}: ${contrast(tokens[f], tokens[b]).toFixed(2)} < ${min}`);
    assert.deepEqual(fails, []);
  });
}

test('any team color becomes readable in both themes', () => {
  const picks = ['#ffd400', '#f2f2f2', '#000000', '#1f3a5f', '#e31837', '#00a86b', '#7fffd4', '#663399', '#ff8c00', '#888888', 'fff'];
  for (const hex of picks) for (const theme of ['light', 'dark']) {
    const p = teamPalette(hex, theme);
    for (const s of SURFACES[theme]) assert.ok(contrast(p.accent, s) >= 4.5, `${hex}/${theme}: accent on ${s} = ${contrast(p.accent, s).toFixed(2)}`);
    assert.ok(contrast(p.accentInk, p.accent) >= 4.5, `${hex}/${theme}: button label ${contrast(p.accentInk, p.accent).toFixed(2)}`);
    assert.ok(contrast(p.accent, p.accentSoft) >= 3, `${hex}/${theme}: accent on soft ${contrast(p.accent, p.accentSoft).toFixed(2)}`);
    assert.ok(contrast(p.ink, p.accentSoft) >= 4.5, `${hex}/${theme}: ink on soft`);
    assert.ok(contrast(p.fillInk, p.fill) >= 4.5, `${hex}/${theme}: filled button label ${contrast(p.fillInk, p.fill).toFixed(2)}`);
  }
  assert.equal(teamPalette('#ffc72c', 'light').fill, '#ffc72c', 'gold buttons stay gold');
  assert.equal(teamPalette('not-a-color', 'light'), null);
});
