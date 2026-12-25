// Organizer setup helpers with no DOM access, so they can be tested in Node:
// reading a pasted list of names, placing names in open squares, spotting
// near-duplicate spellings, and drawing a QR code as SVG markup.

// The QR encoder (~56 KB) is only needed in the share sheet, so it loads on demand.
let qrcode = null;
export async function loadQr() {
  if (!qrcode) qrcode = (await import('./vendor/qrcode.js')).default;
  return qrcode;
}

export const MAX_NAME = 40;

// "Sam Ortiz x3", "Sam Ortiz ×3", "Sam Ortiz (3)", "3 Sam Ortiz" or "Sam Ortiz, 3" buy several squares.
const COUNT_AFTER = /^(.*?)[\s,]*(?:[x×*]\s*(\d{1,3})|\((\d{1,3})\)|,\s*(\d{1,3}))$/i;
const COUNT_BEFORE = /^(\d{1,3})\s*[x×*]?\s+(.+)$/i;

/**
 * Reads pasted text into [{ name, count }]. One name per line; a single line with
 * commas is read as a comma-separated list. Tabs (spreadsheet columns) count as breaks.
 */
export function parseNameList(text) {
  let lines = String(text || '').replace(/\r/g, '').split(/[\n\t]/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1 && lines[0].includes(',')) {
    // "Sam, Pat, Jordan, 3" → Sam, Pat, Jordan ×3: a bare number belongs to the name before it.
    lines = lines[0].split(',').map((l) => l.trim()).filter(Boolean)
      .reduce((acc, part) => {
        if (/^\d{1,3}$/.test(part) && acc.length) acc[acc.length - 1] += ` x${part}`; else acc.push(part);
        return acc;
      }, []);
  }
  const out = [];
  for (const line of lines) {
    let name = line, count = 1;
    const a = COUNT_AFTER.exec(line);
    const b = !a && COUNT_BEFORE.exec(line);
    if (a && a[1].trim()) { name = a[1]; count = Number(a[2] || a[3] || a[4]); }
    else if (b) { count = Number(b[1]); name = b[2]; }
    name = cleanCell(name.replace(/^[-•*\d.)\s]+(?=\D)/, ''));
    if (!name) continue;
    out.push({ name, count: Math.min(100, Math.max(1, count || 1)) });
  }
  return out;
}

/**
 * A whole grid pasted from a spreadsheet: at least 10 rows of at least 10 cells (tabs, or commas
 * with optional quotes). A first row or column of the ten digits 0–9 becomes the numbers. Returns
 * null when the text is just a list of names.
 */
export function parseGridPaste(text) {
  const raw = String(text || '').replace(/\r/g, '');
  if (!raw.trim()) return null;
  const sep = raw.includes('\t') ? '\t' : raw.includes(',') ? ',' : null;
  if (!sep) return null;
  const rows = raw.split('\n').map((l) => splitRow(l, sep)).filter((r) => r.some((c) => c.trim()));
  const wide = rows.filter((r) => r.length >= 10);
  if (wide.length < 10) return null;
  let block = wide.slice(0, 11);
  const isDigits = (cells) => cells.length === 10 && new Set(cells.map((c) => c.trim())).size === 10 && cells.every((c) => /^\d$/.test(c.trim()));
  let winDigits = null, loseDigits = null;
  // A header row: the ten digits, possibly after a blank corner cell.
  const first = block[0];
  const headRow = first.length >= 11 ? first.slice(1, 11) : first.slice(0, 10);
  if (isDigits(headRow)) { winDigits = headRow.map((c) => Number(c.trim())); block = block.slice(1); }
  block = block.slice(0, 10);
  if (block.length < 10) return null;
  // A header column: the first cell of every row is a digit, ten distinct.
  const col = block.map((r) => r[0]);
  if (isDigits(col) && block.every((r) => r.length >= 11)) { loseDigits = col.map((c) => Number(c.trim())); block = block.map((r) => r.slice(1)); }
  else if (winDigits && first.length >= 11 && block.every((r) => r.length >= 11)) block = block.map((r) => r.slice(1)); // blank corner + label column
  const grid = block.map((r) => r.slice(0, 10).map((c) => cleanCell(c)));
  const names = grid.flat().filter(Boolean).length;
  if (!names) return null;
  return { grid, winDigits, loseDigits, names };
}

function splitRow(line, sep) {
  if (sep === '\t') return line.split('\t');
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === ',' && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

export function cleanCell(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

export const filledCount = (grid) => grid.flat().filter((s) => String(s || '').trim()).length;
export const openCount = (grid) => 100 - filledCount(grid);

/** The message shown when a list has more names than the board has open squares. */
export function wontFitMessage(names, open) {
  const over = names - open;
  return `${names} name${names === 1 ? '' : 's'} but only ${open} open square${open === 1 ? '' : 's'}. `
    + `Remove ${over} name${over === 1 ? '' : 's'} from the list, or clear some squares first.`;
}

/**
 * Puts names into empty squares, in reading order or at random. Returns a new grid
 * and what did not fit. `rand(n)` returns an integer in [0, n) (crypto in the browser).
 */
export function placeNames(grid, entries, { random = false, rand = cryptoRand, start = null } = {}) {
  const next = grid.map((r) => r.slice());
  const open = [];
  next.forEach((row, r) => row.forEach((v, c) => { if (!String(v || '').trim()) open.push([r, c]); }));
  // start: [r, c] — reading order begins at that square and wraps round to the top.
  if (start && !random) {
    const from = start[0] * 10 + start[1];
    const i = open.findIndex(([r, c]) => r * 10 + c >= from);
    if (i > 0) open.push(...open.splice(0, i));
  }
  if (random) {
    for (let i = open.length - 1; i > 0; i--) { const j = rand(i + 1); [open[i], open[j]] = [open[j], open[i]]; }
  }
  const names = entries.flatMap((e) => Array(e.count).fill(e.name));
  const placed = Math.min(open.length, names.length);
  for (let i = 0; i < placed; i++) { const [r, c] = open[i]; next[r][c] = names[i]; }
  return { grid: next, placed, left: names.slice(placed), openAfter: open.length - placed };
}

function cryptoRand(n) {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / n) * n; // reject the tail so every square is equally likely
  do { globalThis.crypto.getRandomValues(buf); } while (buf[0] >= limit);
  return buf[0] % n;
}

const keyOf = (name) => name.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');

/**
 * Spellings that look like the same person ("Sam Ortiz", "sam ortiz", "Sam  Ortiz.").
 * Returns [{ key, spellings: [{ name, count }], best }], most squares first.
 */
export function findDuplicates(grid) {
  const groups = new Map();
  for (const cell of grid.flat()) {
    const name = cleanCell(cell);
    if (!name) continue;
    const k = keyOf(name);
    if (!k) continue;
    const g = groups.get(k) || new Map();
    g.set(name, (g.get(name) || 0) + 1);
    groups.set(k, g);
  }
  const out = [];
  for (const [key, g] of groups) {
    if (g.size < 2) continue;
    const spellings = [...g].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    out.push({ key, spellings, best: spellings[0].name });
  }
  return out.sort((a, b) => b.spellings.length - a.spellings.length);
}

/** Rewrites every spelling in a duplicate group to one name. */
export function mergeSpellings(grid, key, name) {
  return grid.map((row) => row.map((v) => (cleanCell(v) && keyOf(cleanCell(v)) === key ? name : v)));
}

/** A QR code as a standalone SVG string, built only from the code's own modules. */
export function qrSvg(text, { margin = 4, title = 'QR code' } = {}) {
  if (!qrcode) throw new Error('Call loadQr() before qrSvg()');
  const qr = qrcode(0, 'M');
  qr.addData(String(text));
  qr.make();
  const n = qr.getModuleCount();
  const size = n + margin * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
  }
  const safeTitle = String(title).replace(/[<>&"']/g, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="${safeTitle}"><title>${safeTitle}</title><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

/** The ready-to-send group text. */
export function shareMessage({ boardName, eventName, url, open = 0 }) {
  const want = open > 0 ? ' Want in? Tap “Get squares” on the board and I’ll add you.' : '';
  return `Here’s our ${boardName} squares board${eventName ? ` for the ${eventName}` : ''}. Open it and pick your name to see your squares, your numbers and who’s winning.${want} ${url}`;
}
