// Board editor (admins only). Content edits are refused by the server after
// tipoff (423); the UI mirrors that by disabling inputs and saying why.

import { api } from '../api.js';
import { html, mount } from '../html.js';
import {
  money, roundName, fmtDayLong, fmtTime, fmtDateTime, openSheet, closeSheet, toast,
  confirmDialog, GAMES_PER_ROUND, errorText,
} from '../ui.js';
import { shareLink, smsHref, copyText } from '../native.js';
import { refreshUser } from '../app.js';

export const name = 'editor';
export const back = () => '/admin';
export const title = () => (data ? data.board.name : 'Edit board');

let data = null;   // { board, admins, shareLinks, audit }
let draft = null;  // editable copy
let imported = null; // { cells:Set, confidence, notes }
let dirty = false;

const emptyGrid = () => Array.from({ length: 10 }, () => Array(10).fill(''));

async function load(id) {
  const res = await api(`/admin/boards/${encodeURIComponent(id)}`);
  data = {
    board: res.board,
    admins: res.admins || [],
    shareLinks: res.shareLinks || [],
    audit: res.audit || [],
    importEnabled: res.importEnabled !== false,
  };
  resetDraft();
}

function resetDraft() {
  const b = data.board;
  draft = {
    name: b.name,
    grid: (b.grid && b.grid.length === 10 ? b.grid : emptyGrid()).map((r) => r.map((c) => c || '')),
    winDigits: b.winDigits ? b.winDigits.map(String) : Array(10).fill(''),
    loseDigits: b.loseDigits ? b.loseDigits.map(String) : Array(10).fill(''),
    payouts: JSON.parse(JSON.stringify(b.payouts || { rounds: {} })),
  };
  for (const rk of Object.keys(GAMES_PER_ROUND)) draft.payouts.rounds[rk] ||= { enabled: false, amount: 0 };
  imported = null;
  dirty = false;
}

export async function render({ params }) {
  if (!data || data.board.id !== params.id || !dirty) await load(params.id);
  return tpl();
}

const locked = () => !!data.board.locked;

function poolTotal() {
  let t = 0;
  for (const [rk, n] of Object.entries(GAMES_PER_ROUND)) {
    const c = draft.payouts.rounds[rk];
    if (c && c.enabled) t += (Number(c.amount) || 0) * n;
  }
  return t;
}

function tpl() {
  const b = data.board;
  const dis = locked() ? 'disabled' : '';
  return html`
    <section class="page editor">
      <header class="page-head">
        <h1 class="page-title">${b.name}</h1>
        <p class="page-sub">${b.season} tournament · <a href="#/b/${b.id}">View as participants see it</a></p>
      </header>

      ${locked()
        ? html`<p class="banner banner-strong">Locked at tipoff (${fmtDayLong(b.tipoff)}). Names, numbers and payouts can no longer change.</p>`
        : html`<p class="banner">You can edit until tipoff: ${fmtDayLong(b.tipoff)}, ${fmtTime(b.tipoff)}. After that the board locks for everyone, including admins.</p>`}

      <form data-form="save" class="card" id="board-form" novalidate>
        <h2 class="card-title">Board name</h2>
        <label class="field"><span class="sr-only">Board name</span>
          <input name="boardName" value="${draft.name}" maxlength="60" required ${dis}></label>
      </form>

      <div class="card">
        <div class="card-head">
          <h2 class="card-title">Names and numbers</h2>
          <div class="btn-row tight">
            ${data.importEnabled ? html`<label class="btn btn-secondary btn-sm ${locked() ? 'is-disabled' : ''}">
              Import from photo
              <input class="visually-hidden-file" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" data-action-change="import" ${dis}>
            </label>` : ''}
            <button class="btn btn-secondary btn-sm" data-action="draw" ${dis}>Draw numbers</button>
          </div>
        </div>
        ${imported ? html`
          <div class="banner banner-review" role="status">
            <b>Review the imported board.</b> Highlighted squares came from the photo${imported.confidence != null ? html` (confidence ${Math.round(imported.confidence * 100)}%)` : ''}. Fix anything that looks wrong, then save.
            ${imported.notes ? html`<br><span class="muted">${imported.notes}</span>` : ''}
          </div>` : ''}
        <p class="hint">Top row: winning team’s last digit. Left column: losing team’s last digit. Each must use 0–9 once. Tip: paste a column of names from a spreadsheet into any square.</p>
        <div class="grid-scroll edit-scroll">
          <table class="pool pool-edit">
            <thead><tr><th class="corner"><span class="axis-w">Win</span><span class="axis-l">Lose</span></th>
              ${draft.winDigits.map((d, c) => html`<th><input class="digit num" data-axis="win" data-i="${c}" value="${d}" inputmode="numeric" maxlength="1" aria-label="Winning digit, column ${c + 1}" ${dis}></th>`)}
            </tr></thead>
            <tbody>
              ${draft.grid.map((row, r) => html`<tr>
                <th><input class="digit num" data-axis="lose" data-i="${r}" value="${draft.loseDigits[r]}" inputmode="numeric" maxlength="1" aria-label="Losing digit, row ${r + 1}" ${dis}></th>
                ${row.map((nm, c) => html`<td class="${imported && imported.cells.has(r + ':' + c) ? 'is-imported' : ''}"><input class="name-in" data-r="${r}" data-c="${c}" value="${nm}" maxlength="40" aria-label="Square row ${r + 1} column ${c + 1}" ${dis}></td>`)}
              </tr>`)}
            </tbody>
          </table>
        </div>
        <p class="digit-error form-error" id="digit-error" hidden></p>
      </div>

      <div class="card">
        <h2 class="card-title">Payouts</h2>
        <p class="hint">Amount paid to the square holder for each game in a round. Turn a round off to skip it — for example, the First Four.</p>
        <ul class="payout-edit">
          ${Object.keys(GAMES_PER_ROUND).map((rk) => {
            const c = draft.payouts.rounds[rk];
            return html`<li class="payout-line">
              <label class="switch"><input type="checkbox" data-pay-enabled="${rk}" ${c.enabled ? 'checked' : ''} ${dis}><span class="switch-ui" aria-hidden="true"></span>
                <span class="payout-name">${roundName(Number(rk))}</span></label>
              <span class="muted num">${GAMES_PER_ROUND[rk]} × </span>
              <label class="money-in"><span aria-hidden="true">$</span>
                <input class="num" type="number" min="0" max="100000" step="1" inputmode="numeric" data-pay-amount="${rk}" value="${c.amount}" aria-label="${roundName(Number(rk))} amount per game" ${c.enabled && !locked() ? '' : 'disabled'}></label>
            </li>`;
          })}
        </ul>
        <div class="total-row"><span>Total pool</span><span class="num" id="pool-total">${money(poolTotal())}</span></div>
      </div>

      ${!locked() ? html`
        <div class="savebar ${dirty ? 'is-dirty' : ''}" id="savebar">
          <span class="savebar-text">${dirty ? 'Unsaved changes' : 'All changes saved'}</span>
          <button class="btn btn-ghost btn-sm" data-action="discard" ${dirty ? '' : 'disabled'}>Discard</button>
          <button class="btn btn-primary btn-sm" data-action="save" ${dirty ? '' : 'disabled'}>Save</button>
        </div>` : ''}

      <div class="card">
        <div class="card-head"><h2 class="card-title">Share a read-only link</h2>
          <button class="btn btn-primary btn-sm" data-action="new-link">New link</button></div>
        <p class="hint">Anyone with the link can view this board only. They can’t edit it or see your other boards. Revoke a link at any time.</p>
        ${data.shareLinks.length ? html`<ul class="list">
          ${data.shareLinks.map((l) => html`<li class="list-row static">
            <span class="list-main"><span class="list-title">${l.label || 'Untitled link'}</span>
              <span class="list-meta">${l.revokedAt ? 'Revoked ' + fmtDateTime(l.revokedAt) : 'Created ' + fmtDateTime(l.createdAt) + (l.lastUsedAt ? ' · last opened ' + fmtDateTime(l.lastUsedAt) : ' · not opened yet')}</span></span>
            ${l.revokedAt ? '' : html`<button class="btn btn-ghost btn-sm" data-action="revoke" data-id="${l.id}">Revoke</button>`}
          </li>`)}</ul>` : html`<p class="muted">No links yet.</p>`}
      </div>

      <div class="card">
        <div class="card-head"><h2 class="card-title">Admins</h2><span class="muted">${data.admins.length} of 2</span></div>
        <ul class="list">
          ${data.admins.map((a) => html`<li class="list-row static">
            <span class="list-main"><span class="list-title">${a.displayName}</span><span class="list-meta">${a.email}</span></span>
            ${data.admins.length > 1 ? html`<button class="btn btn-ghost btn-sm" data-action="remove-admin" data-id="${a.id}" data-name="${a.displayName}">Remove</button>` : ''}
          </li>`)}
        </ul>
        ${data.admins.length < 2 ? html`
          <form data-form="add-admin" class="inline-form" novalidate>
            <label class="sr-only" for="admin-email">Co-admin email</label>
            <input id="admin-email" name="email" type="email" placeholder="Co-admin’s email" required autocomplete="off">
            <button class="btn btn-secondary btn-sm" type="submit">Add</button>
          </form>
          <p class="hint">They need an account first. A board can have at most two admins.</p>` : html`<p class="hint">This board has the maximum of two admins.</p>`}
      </div>

      <div class="card">
        <h2 class="card-title">History</h2>
        ${data.audit.length ? html`<ol class="feed compact">${data.audit.map((a) => html`
          <li class="feed-item"><span class="feed-marker" aria-hidden="true"></span><div class="feed-body">
            <p class="feed-text">${a.text || describe(a)}</p>
            <time class="feed-time" datetime="${a.at}">${fmtDateTime(a.at)}</time></div></li>`)}</ol>`
          : html`<p class="muted">No changes yet.</p>`}
      </div>

      <div class="card card-danger">
        <h2 class="card-title">Delete board</h2>
        <p class="hint">Removes the board and all its links for everyone. You must keep at least one board.</p>
        <button class="btn btn-danger btn-sm" data-action="delete-board">Delete this board</button>
      </div>
    </section>`;
}

const FIELD = { name: 'the name', grid: 'names', winDigits: 'numbers', loseDigits: 'numbers', payouts: 'payouts' };
function describe(a) {
  const who = a.actor || a.userName || 'An admin';
  const fields = (a.detail && a.detail.fields) || [];
  const WHAT = {
    'board.create': 'created the board',
    'board.update': fields.length ? `changed ${[...new Set(fields.map((f) => FIELD[f] || f))].join(', ')}` : 'updated the board',
    'board.digits_drawn': 'drew the numbers',
    'board.import_draft': 'imported names from a photo',
    'share.create': 'made a share link',
    'share.revoke': 'revoked a share link',
    'admin.add': 'added a co-admin',
    'admin.remove': 'removed a co-admin',
  };
  return `${who} ${WHAT[a.action] || 'updated the board'}`;
}

// ── Validation ────────────────────────────────────────────────────────────
function digitsState(arr) {
  if (arr.every((d) => d === '')) return { ok: true, value: null };
  const nums = arr.map((d) => (/^\d$/.test(d) ? Number(d) : NaN));
  const ok = nums.every((n) => !Number.isNaN(n)) && new Set(nums).size === 10;
  return { ok, value: ok ? nums : null };
}

function validate() {
  const w = digitsState(draft.winDigits);
  const l = digitsState(draft.loseDigits);
  const both = (w.value === null) === (l.value === null);
  const err = !w.ok ? 'Top row must use each digit 0–9 exactly once.'
    : !l.ok ? 'Left column must use each digit 0–9 exactly once.'
    : !both ? 'Fill in both rows of numbers, or leave both empty.'
    : !draft.name.trim() ? 'Board name can’t be empty.' : '';
  const box = document.getElementById('digit-error');
  if (box) { box.hidden = !err; box.textContent = err; }
  return err ? null : { w: w.value, l: l.value };
}

// ── Save bar / dirty tracking ─────────────────────────────────────────────
function markDirty() {
  dirty = true;
  const bar = document.getElementById('savebar');
  if (!bar) return;
  bar.classList.add('is-dirty');
  bar.querySelector('.savebar-text').textContent = 'Unsaved changes';
  bar.querySelectorAll('button').forEach((b) => { b.disabled = false; });
}

function repaint() {
  const main = document.getElementById('view');
  const sx = main.querySelector('.edit-scroll')?.scrollLeft || 0;
  const sy = window.scrollY;
  mount(main, tpl());
  const s = main.querySelector('.edit-scroll'); if (s) s.scrollLeft = sx;
  window.scrollTo(0, sy);
}

export function onInput(t) {
  if (!draft) return;
  if (t.name === 'boardName') { draft.name = t.value; markDirty(); }
  else if (t.classList.contains('name-in')) { draft.grid[+t.dataset.r][+t.dataset.c] = t.value; markDirty(); }
  else if (t.classList.contains('digit')) {
    t.value = t.value.replace(/\D/g, '').slice(-1);
    (t.dataset.axis === 'win' ? draft.winDigits : draft.loseDigits)[+t.dataset.i] = t.value;
    markDirty(); validate();
    if (t.value) { // advance to next digit field
      const next = document.querySelector(`.digit[data-axis="${t.dataset.axis}"][data-i="${+t.dataset.i + 1}"]`);
      if (next) next.focus();
    }
  } else if (t.dataset.payAmount) {
    draft.payouts.rounds[t.dataset.payAmount].amount = Math.max(0, Math.round(Number(t.value) || 0));
    markDirty();
    document.getElementById('pool-total').textContent = money(poolTotal());
  }
}

export async function onChange(t, ctx) {
  if (t.dataset.payEnabled) {
    draft.payouts.rounds[t.dataset.payEnabled].enabled = t.checked;
    markDirty(); repaint();
  } else if (t.dataset.actionChange === 'import' && t.files && t.files[0]) {
    await importPhoto(t.files[0]);
    t.value = '';
  }
}

async function importPhoto(file) {
  if (file.size > 8 * 1024 * 1024) { toast('That photo is over 8 MB. Try a smaller one.', 'error'); return; }
  openSheet('Reading the board', html`<div class="loading"><span class="spinner" aria-hidden="true"></span>Reading names and numbers from your photo. This can take up to a minute.</div>`);
  const form = new FormData();
  form.append('image', file);
  try {
    const { draft: d } = await api(`/admin/boards/${data.board.id}/import-image`, { method: 'POST', form });
    closeSheet();
    const cells = new Set();
    if (Array.isArray(d.grid)) {
      d.grid.slice(0, 10).forEach((row, r) => (row || []).slice(0, 10).forEach((nm, c) => {
        const v = String(nm || '').slice(0, 40);
        if (v && v !== draft.grid[r][c]) cells.add(r + ':' + c);
        draft.grid[r][c] = v;
      }));
    }
    if (Array.isArray(d.winDigits) && d.winDigits.length === 10) draft.winDigits = d.winDigits.map((x) => (x == null ? '' : String(x)));
    if (Array.isArray(d.loseDigits) && d.loseDigits.length === 10) draft.loseDigits = d.loseDigits.map((x) => (x == null ? '' : String(x)));
    imported = { cells, confidence: d.confidence ?? null, notes: d.notes || '' };
    dirty = true;
    repaint();
    validate();
    toast('Imported. Review, then save.');
  } catch (err) { closeSheet(); toast(errorText(err), 'error'); }
}

export async function onAction(action, el, ctx) {
  const id = data.board.id;
  if (action === 'save') {
    const v = validate();
    if (!v) { toast('Fix the highlighted problem before saving.', 'error'); return; }
    const body = {
      name: draft.name.trim(),
      grid: draft.grid.map((r) => r.map((s) => s.trim())),
      winDigits: v.w, loseDigits: v.l,
      payouts: draft.payouts,
    };
    // Send only what changed, so the board history says what actually happened.
    const b = data.board;
    const same = (k, cur) => JSON.stringify(body[k]) === JSON.stringify(cur ?? null);
    if (same('name', b.name)) delete body.name;
    if (same('grid', b.grid)) delete body.grid;
    if (same('winDigits', b.winDigits) && same('loseDigits', b.loseDigits)) { delete body.winDigits; delete body.loseDigits; }
    if (same('payouts', b.payouts)) delete body.payouts;
    if (!Object.keys(body).length) { dirty = false; repaint(); return; }
    await api(`/admin/boards/${id}`, { method: 'PATCH', body });
    dirty = false;
    await load(id);
    repaint();
    toast('Saved.');
  } else if (action === 'discard') {
    resetDraft(); repaint();
  } else if (action === 'draw') {
    if (dirty && !(await confirmDialog('Drawing numbers saves the board’s numbers right away. Your other unsaved changes stay in the editor.', { ok: 'Draw numbers' }))) return;
    if (!dirty && data.board.winDigits && !(await confirmDialog('This replaces the numbers already drawn for this board.', { ok: 'Draw again' }))) return;
    const res = await api(`/admin/boards/${id}/randomize-digits`, { method: 'POST', body: {} });
    const b = res.board || res;
    if (b.winDigits) { draft.winDigits = b.winDigits.map(String); draft.loseDigits = b.loseDigits.map(String); data.board.winDigits = b.winDigits; data.board.loseDigits = b.loseDigits; }
    repaint(); toast('Numbers drawn.');
  } else if (action === 'new-link') {
    openSheet('New read-only link', html`
      <form data-form="new-link" class="form" novalidate>
        <label class="field"><span>Label (for you)</span><input name="label" maxlength="40" placeholder="e.g. Team parents group text"></label>
        <button class="btn btn-primary btn-block" type="submit">Create link</button>
      </form>`);
  } else if (action === 'text-link') {
    const url = el.dataset.url;
    const text = `Here’s the ${data.board.name} squares board:`;
    const r = await shareLink({ title: data.board.name, text, url });
    if (r === 'fallback') location.href = smsHref(text, url);
  } else if (action === 'copy-link') {
    toast((await copyText(el.dataset.url)) ? 'Link copied.' : 'Couldn’t copy. Press and hold the link to copy it.');
  } else if (action === 'revoke') {
    if (!(await confirmDialog('People using this link will lose access right away.', { ok: 'Revoke link', danger: true }))) return;
    await api(`/admin/boards/${id}/share-links/${el.dataset.id}`, { method: 'DELETE' });
    await reload(); toast('Link revoked.');
  } else if (action === 'remove-admin') {
    if (!(await confirmDialog(`Remove ${el.dataset.name} as an admin of this board?`, { ok: 'Remove', danger: true }))) return;
    await api(`/admin/boards/${id}/admins/${el.dataset.id}`, { method: 'DELETE' });
    await reload(); await refreshUser(); toast('Admin removed.');
    if (!ctx.state.user || !data.admins.some((a) => a.id === ctx.state.user.id)) ctx.go('/boards');
  } else if (action === 'delete-board') {
    if (!(await confirmDialog(`Delete “${data.board.name}”? This can’t be undone.`, { ok: 'Delete board', danger: true }))) return;
    await api(`/admin/boards/${id}`, { method: 'DELETE' });
    data = null; toast('Board deleted.'); ctx.go('/admin');
  }
}

async function reload() {
  const keep = dirty ? draft : null;
  const keepImported = imported;
  await load(data.board.id);
  if (keep) { draft = keep; dirty = true; imported = keepImported; }
  repaint();
}

export async function onSubmit(form, el) {
  const f = Object.fromEntries(new FormData(el));
  if (form === 'save') return onAction('save', el, null);
  if (form === 'new-link') {
    const link = await api(`/admin/boards/${data.board.id}/share-links`, { method: 'POST', body: { label: (f.label || '').trim() } });
    openSheet('Link ready', html`
      <p class="sheet-text">This is the only time the full link is shown. Send it now, or create another later.</p>
      <p class="linkbox" tabindex="0">${link.url}</p>
      <div class="btn-row">
        <button class="btn btn-secondary" data-action="copy-link" data-url="${link.url}">Copy</button>
        <button class="btn btn-primary" data-action="text-link" data-url="${link.url}">Text it</button>
      </div>`);
    const keep = dirty ? draft : null;
    await load(data.board.id);
    if (keep) { draft = keep; dirty = true; }
    // repaint underneath without closing the sheet
    const main = document.getElementById('view'); const sy = window.scrollY; mount(main, tpl()); window.scrollTo(0, sy);
  }
  if (form === 'add-admin') {
    await api(`/admin/boards/${data.board.id}/admins`, { method: 'POST', body: { email: f.email.trim() } });
    await reload(); toast('Co-admin added.');
  }
}

// Paste a column/row of names (from Sheets/Excel/Notes) into the grid.
function onPaste(e) {
  const t = e.target;
  if (!t.classList || !t.classList.contains('name-in') || locked()) return;
  const text = (e.clipboardData || window.clipboardData).getData('text');
  if (!/[\n\t]/.test(text)) return;
  e.preventDefault();
  const rows = text.replace(/\r/g, '').split('\n').filter((l, i, a) => l !== '' || i < a.length - 1);
  const r0 = +t.dataset.r, c0 = +t.dataset.c;
  rows.forEach((line, dr) => line.split('\t').forEach((cell, dc) => {
    const r = r0 + dr, c = c0 + dc;
    if (r < 10 && c < 10) draft.grid[r][c] = cell.trim().slice(0, 40);
  }));
  dirty = true; repaint();
}

function beforeUnload(e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } }

export function mounted() {
  document.addEventListener('paste', onPaste);
  window.addEventListener('beforeunload', beforeUnload);
}
export function unmount() {
  document.removeEventListener('paste', onPaste);
  window.removeEventListener('beforeunload', beforeUnload);
}
