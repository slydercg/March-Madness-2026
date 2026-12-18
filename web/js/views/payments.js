// Admin: who has paid for their squares. Price per square, the organizer's payment handles,
// and a tick per square. Editable after the board locks: money is collected during the games.

import { api } from '../api.js';
import { html, mount } from '../html.js';
import { money, toast, openSheet, closeSheet, chevronIcon, errorText, relTime } from '../ui.js';
import { payMethods } from '../pay.js';

export const name = 'payments';
export const back = (p) => `/admin/b/${p.id}`;
export const title = () => 'Payments';

let data = null;      // { board, payments, priceLocked, requests }
let showAll = false;  // list everyone, not just people who still owe
let queue = null;     // "Remind everyone": { names: [...], i } while the sheet is open

async function load(id) {
  const res = await api(`/admin/boards/${encodeURIComponent(id)}`);
  data = { board: res.board, payments: res.payments, priceLocked: !!res.priceLocked, requests: res.requests || { pending: [], recent: [] } };
}
const take = (res) => { data = { ...data, board: res.board, payments: res.payments, priceLocked: !!res.priceLocked }; };

export async function render({ params }) {
  await load(params.id);
  return tpl();
}

function repaint() { mount(document.getElementById('view'), tpl()); }

function tpl() {
  const b = data.board, p = data.payments;
  const h = b.payHandles || {};
  const owing = p.people.filter((x) => x.owed > 0 || x.paid < x.squares);
  const list = showAll ? p.people : owing;
  return html`
    <section class="page">
      <header class="page-head">
        <h1 class="page-title">${b.name}</h1>
        <p class="page-sub">Payments · tracked here, collected by you. This app never moves money.</p>
      </header>

      <form class="card" data-form="pay-setup" novalidate>
        <div class="card-head"><h2 class="card-title">Price and how to pay</h2><span class="muted" id="pay-status" role="status" aria-live="polite"></span></div>
        <label class="field"><span>Price per square</span>
          <span class="money-in"><span aria-hidden="true">$</span><input class="num" name="squarePrice" type="number" min="0" max="10000" step="1" inputmode="numeric" value="${p.price}" ${data.priceLocked ? 'disabled' : ''} aria-describedby="price-hint"></span></label>
        <p class="hint" id="price-hint">${data.priceLocked
          ? `Locked at ${money(p.price)}: ${p.paid} square${p.paid === 1 ? ' is' : 's are'} already marked paid at this price. Unmark them to change it.`
          : 'Each change saves on its own. The price locks the moment you mark a square paid, so set it before collecting.'}</p>
        <div class="pay-grid">
          <label class="field"><span>Venmo</span><input name="venmo" maxlength="60" value="${h.venmo || ''}" placeholder="@username" autocomplete="off" autocapitalize="off"></label>
          <label class="field"><span>Cash App</span><input name="cashapp" maxlength="60" value="${h.cashapp || ''}" placeholder="$cashtag" autocomplete="off" autocapitalize="off"></label>
          <label class="field"><span>PayPal</span><input name="paypal" maxlength="60" value="${h.paypal || ''}" placeholder="paypal.me name or email" autocomplete="off" autocapitalize="off"></label>
          <label class="field"><span>Zelle</span><input name="zelle" maxlength="60" value="${h.zelle || ''}" placeholder="phone or email" autocomplete="off" autocapitalize="off"></label>
        </div>
        <p class="hint">Shown to everyone on the board next to their squares, so they know what they owe and where to send it.</p>
      </form>

      ${p.price ? html`
      <div class="stats">
        <div class="stat"><span class="stat-val num">${money(p.collected)}</span><span class="stat-label">Collected</span></div>
        <div class="stat"><span class="stat-val num">${money(p.outstanding)}</span><span class="stat-label">Still owed</span></div>
        <div class="stat"><span class="stat-val num">${p.paid}/${p.sold}</span><span class="stat-label">Squares paid</span></div>
      </div>` : ''}

      <div class="card">
        <div class="card-head">
          <h2 class="card-title">${showAll ? 'Everyone' : 'Who still owes'} <span class="muted">${list.length}</span></h2>
          <div class="btn-row tight">
            ${owing.some((x) => x.owed) ? html`<button class="btn btn-primary btn-sm" data-action="remind-all">Remind everyone who owes</button>` : ''}
            ${owing.length ? html`<button class="btn btn-secondary btn-sm" data-action="mark-all">Mark everyone paid</button>` : ''}
            <button class="btn btn-ghost btn-sm" data-action="toggle-all">${showAll ? 'Only unpaid' : 'Show everyone'}</button>
          </div>
        </div>
        ${!p.sold ? html`<p class="muted">No names on the board yet.</p>`
          : !list.length ? html`<div class="empty"><h2>Everyone has paid</h2><p>${p.sold} square${p.sold === 1 ? '' : 's'}, ${money(p.collected)} collected.</p></div>`
          : html`<ul class="list">
            ${list.map((x) => html`<li class="list-row static ${x.paid === x.squares ? 'is-settled' : ''}">
              <button class="list-main as-button" data-action="person" data-name="${x.name}" aria-label="${x.name}, squares">
                <span class="list-title">${x.name}</span>
                <span class="list-meta">${x.squares} square${x.squares === 1 ? '' : 's'} · ${x.paid === x.squares ? 'all paid' : x.paid ? `${x.paid} paid` : 'none paid'}${x.owed ? ` · owes ${money(x.owed)}` : ''}${x.owed && x.remindedAt ? html` · <span class="reminded">reminded ${relTime(x.remindedAt)}</span>` : ''}</span>
              </button>
              ${x.paid === x.squares
                ? html`<button class="btn btn-ghost btn-sm" data-action="unpay" data-name="${x.name}">Undo</button>`
                : html`<span class="btn-row tight">
                    ${x.owed ? html`<button class="btn btn-secondary btn-sm" data-action="remind" data-name="${x.name}" aria-label="Text ${x.name} a reminder">Remind</button>` : ''}
                    <button class="btn btn-primary btn-sm" data-action="pay" data-name="${x.name}">Paid</button></span>`}
            </li>`)}
          </ul>`}
        <p class="hint">“Paid” ticks all of someone’s squares. Tap a name to tick squares one at a time. “Remind” opens a text with what they owe and how to pay${hasContacts() ? ', addressed to the number they gave when they asked for squares' : ''}.</p>
      </div>
    </section>`;
}

function person(nm) { return data.payments.people.find((x) => x.name === nm); }

// ── Reminders ─────────────────────────────────────────────────────────────
// A reminder is a text message the organizer sends from their own phone: what is owed, a
// pay link with the amount filled in, and the board link. We never message anyone ourselves.
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const isPhone = (c) => /^[+()\d][\d\s().-]{6,}$/.test(String(c || '').trim());
// The phone number a person gave when they asked for squares from the share link, if any.
function contactFor(nm) {
  const all = [...(data.requests.recent || []), ...(data.requests.pending || [])];
  const r = all.find((x) => x.status === 'placed' && sameName(x.name, nm) && isPhone(x.contact));
  return r ? r.contact.replace(/[^\d+]/g, '') : '';
}
const hasContacts = () => data.payments.people.some((x) => x.owed && contactFor(x.name));

// The board link for reminders: a share link made for this purpose, remembered on this
// device (link tokens are stored hashed, so an existing link can't be read back).
async function remindLink() {
  const key = `remind-link:${data.board.id}`;
  const saved = localStorage.getItem(key);
  if (saved) return saved;
  const link = await api(`/admin/boards/${data.board.id}/share-links`, { method: 'POST', body: { label: 'Payment reminders' } });
  localStorage.setItem(key, link.url);
  return link.url;
}

export function reminderText(b, x, url) {
  const first = x.name.trim().split(/\s+/)[0];
  const n = x.squares - x.paid;
  const note = `${b.name} squares x${n} · ${x.name}`;
  const methods = payMethods(b.payHandles, { amount: x.owed, note });
  const linked = methods.find((m) => m.href);
  const others = methods.filter((m) => m !== linked).map((m) => `${m.label} ${m.value}`).join(', ');
  const pay = linked ? `Pay here: ${linked.href}${others ? ` (or ${others})` : ''}` : others ? `Pay by ${others}.` : '';
  return `Hi ${first}, quick reminder for ${b.name}: ${money(x.owed)} is still due for ${n} square${n === 1 ? '' : 's'} at ${money(b.squarePrice)} each. ${pay} Your squares: ${url}`.replace(/\s+/g, ' ').trim();
}

async function sendReminder(nm) {
  const x = person(nm);
  if (!x || !x.owed) return;
  const url = await remindLink();
  const body = reminderText(data.board, x, url);
  // Mark it first: the text app takes over the screen and this page may not get control back.
  const res = await api(`/admin/boards/${data.board.id}/payments`, { method: 'PATCH', body: { remind: [x.name] } });
  take(res);
  location.href = `sms:${contactFor(x.name)}?&body=${encodeURIComponent(body)}`;
}

// "Remind everyone": one text at a time, in order of what's owed. Each tap opens the next
// message; the phone won't open several at once, so this is a hand-held queue.
function queueSheet() {
  if (!queue) return;
  const names = queue.names.filter((nm) => { const x = person(nm); return x && x.owed; });
  if (!names.length) { queue = null; closeSheet(); toast('Nobody owes anything.'); return; }
  const done = queue.i >= names.length;
  const x = done ? null : person(names[queue.i]);
  openSheet('Remind everyone who owes', html`
    <p class="sheet-text">${done
      ? html`That’s everyone. ${queue.sent} reminder${queue.sent === 1 ? '' : 's'} sent${queue.sent < names.length ? `, ${names.length - queue.sent} skipped` : ''}.`
      : html`${queue.i + 1} of ${names.length}: <b>${x.name}</b> owes <b class="num">${money(x.owed)}</b> for ${x.squares - x.paid} square${x.squares - x.paid === 1 ? '' : 's'}${x.remindedAt ? html` · <span class="muted">reminded ${relTime(x.remindedAt)}</span>` : ''}.</p>`}
    ${done ? '' : html`<p class="fine">${contactFor(x.name) ? 'Opens a text to the number they gave when they asked for squares.' : 'Opens a text for you to address; they didn’t leave a number.'}</p>`}
    <div class="btn-row">
      ${done
        ? html`<button class="btn btn-primary" data-action="close-sheet">Done</button>`
        : html`<button class="btn btn-primary" data-action="queue-text">Text ${x.name.split(/\s+/)[0]}</button>
               <button class="btn btn-ghost" data-action="queue-skip">Skip</button>`}
    </div>
    <ol class="queue">${names.map((nm, i) => html`<li class="${i < queue.i ? 'is-done' : i === queue.i ? 'is-now' : ''}">${nm} <span class="muted num">${money(person(nm).owed)}</span></li>`)}</ol>`);
}

async function setSquares(squares, msg) {
  const res = await api(`/admin/boards/${data.board.id}/payments`, { method: 'PATCH', body: { squares } });
  take(res);
  repaint();
  if (msg) toast(msg);
}

function personSheet(nm) {
  const x = person(nm);
  if (!x) return;
  const b = data.board;
  const W = b.winDigits, L = b.loseDigits;
  openSheet(nm, html`
    <p class="sheet-text">${x.squares} square${x.squares === 1 ? '' : 's'} · ${x.paid} paid${x.owed ? html` · <b class="num">${money(x.owed)}</b> owed` : ''}</p>
    <ul class="list">${x.cells.map((cell) => html`
      <li class="list-row static">
        <label class="switch switch-row">
          <input type="checkbox" data-action-change="square" data-r="${cell.r}" data-c="${cell.c}" ${cell.paid ? 'checked' : ''}>
          <span class="switch-ui" aria-hidden="true"></span>
          <span class="list-main"><span class="list-title num">${W && L ? `${W[cell.c]}–${L[cell.r]}` : `Row ${cell.r + 1}, column ${cell.c + 1}`}</span>
            <span class="list-meta">${cell.paid ? 'Paid' : 'Not paid'}</span></span>
        </label>
      </li>`)}</ul>`);
}

export async function onAction(action, el) {
  if (action === 'toggle-all') { showAll = !showAll; repaint(); }
  else if (action === 'remind') { await sendReminder(el.dataset.name); repaint(); }
  else if (action === 'remind-all') {
    const owing = data.payments.people.filter((x) => x.owed).sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name));
    queue = { names: owing.map((x) => x.name), i: 0, sent: 0 };
    queueSheet();
  } else if (action === 'queue-text') {
    const nm = queue && queue.names[queue.i];
    if (!nm) return;
    await sendReminder(nm);
    queue.i += 1; queue.sent += 1; queueSheet(); repaint();
  } else if (action === 'queue-skip') { if (queue) { queue.i += 1; queueSheet(); } }
  else if (action === 'person') personSheet(el.dataset.name);
  else if (action === 'pay' || action === 'unpay') {
    const x = person(el.dataset.name);
    if (!x) return;
    await setSquares(x.cells.map((c) => ({ r: c.r, c: c.c, paid: action === 'pay' })), action === 'pay' ? `${x.name} marked paid.` : `${x.name} marked unpaid.`);
  } else if (action === 'mark-all') {
    const squares = [];
    for (const x of data.payments.people) for (const c of x.cells) if (!c.paid) squares.push({ r: c.r, c: c.c, paid: true });
    if (squares.length) await setSquares(squares, 'Everyone marked paid.');
  }
}

export async function onChange(t) {
  // Price and handles save the moment a field is left; there is no Save button to find.
  if (t.form && t.form.dataset.form === 'pay-setup') { await savePaySetup(t.form); return; }
  if (t.dataset.actionChange === 'square') {
    const nm = document.querySelector('.sheet-title')?.textContent;
    await setSquares([{ r: +t.dataset.r, c: +t.dataset.c, paid: t.checked }]);
    closeSheet();
    if (nm) personSheet(nm);
  }
}

async function savePaySetup(el) {
  const f = Object.fromEntries(new FormData(el));
  const body = {};
  const priceIn = el.querySelector('[name=squarePrice]');
  if (priceIn && !priceIn.disabled) {
    const price = Math.max(0, Math.min(10000, Math.round(Number(f.squarePrice) || 0)));
    if (price !== data.payments.price) body.squarePrice = price;
  }
  const payHandles = {};
  for (const k of ['venmo', 'cashapp', 'paypal', 'zelle']) payHandles[k] = String(f[k] || '').trim().replace(/^[@$]+/, '') || null;
  const cur = data.board.payHandles || {};
  if (['venmo', 'cashapp', 'paypal', 'zelle'].some((k) => (cur[k] || null) !== payHandles[k])) body.payHandles = payHandles;
  if (!Object.keys(body).length) return;
  const status = document.getElementById('pay-status');
  if (status) status.textContent = 'Saving…';
  try {
    const res = await api(`/admin/boards/${data.board.id}/payments`, { method: 'PATCH', body });
    take(res);
    // Totals, "still owed" and the per-person list all follow the new price at once.
    if (document.activeElement && el.contains(document.activeElement)) {
      // Keep the field the organizer moved to: redraw everything but the form.
      const keep = document.activeElement.name;
      repaint();
      const again = document.querySelector(`[name="${keep}"]`); if (again) again.focus();
    } else repaint();
    const s2 = document.getElementById('pay-status'); if (s2) { s2.textContent = 'Saved'; setTimeout(() => { if (s2.textContent === 'Saved') s2.textContent = ''; }, 1500); }
  } catch (e) {
    if (status) status.textContent = '';
    toast(errorText(e), 'error');
    if (e.code === 'price_locked') { await load(data.board.id); repaint(); }
  }
}

export async function onSubmit(form, el) {
  if (form === 'pay-setup') await savePaySetup(el); // Enter in a field
}

// Unused import guard for linters that flag it; chevron is used by sibling views.
void chevronIcon; void payMethods;
