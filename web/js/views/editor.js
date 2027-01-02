// Board editor (admins only). Content edits are refused by the server after
// the event starts (423); the UI mirrors that by disabling inputs and saying why.

import { api, sheetUrl, mediaUrl } from '../api.js';
import { html, mount, raw } from '../html.js';
import {
  money, axes, fmtDayLong, fmtTime, fmtDateTime, fmtWhen, relTime, openSheet, closeSheet, toast,
  confirmDialog, errorText,
} from '../ui.js';
import { boardEvent, eventSelect, eventList, eventLine, findEvent, rememberEvent } from '../events.js';
import { shareLink, copyText, haptic, canBuyNative, nativePrice, buyNative, finishPurchase, unfinishedPurchases } from '../native.js';
import { refreshUser } from '../app.js';
import { withReauth, isReauth, confirmIdentity } from '../reauth.js';
import { applyTeamColor } from '../color.js';
import { parseNameList, parseGridPaste, placeNames, findDuplicates, mergeSpellings, filledCount, openCount, wontFitMessage, qrSvg, loadQr, shareMessage } from '../setup.js';

export const name = 'editor';
export const back = () => '/admin';
export const title = () => (data ? data.board.name : 'Edit board');

let data = null;   // { board, admins, shareLinks, audit }
let draft = null;  // editable copy
let imported = null; // { cells:Set, confidence, notes }
let dirty = false;
let feed = { event: null, data: null, error: null, busy: false }; // GET /admin/feeds/:event
let drawAnim = false; // the numbers were just drawn: animate them in once
let lastLink = null;  // { url, message } of the link made in this visit, for the share sheet

// Team colors to start from; any color works, and it is made readable automatically.
const PRESETS = [
  ['#1f3a5f', 'Navy'], ['#ffc72c', 'Gold'], ['#c8102e', 'Red'], ['#0033a0', 'Royal blue'], ['#046a38', 'Green'],
  ['#ff6720', 'Orange'], ['#4b2e83', 'Purple'], ['#7a0019', 'Maroon'], ['#00778b', 'Teal'], ['#111111', 'Black'],
];

// The catalog's event, narrowed to this board's game for single-game events (axes, lock).
const ev = () => {
  const e = boardEvent({ board: data.board });
  if (!e.singleGame) return e;
  const g = chosenGame(e);
  const named = g && g.home && g.away && g.home.name !== 'TBD' && g.away.name !== 'TBD';
  return { ...e, game: g, matchup: named ? { home: g.home, away: g.away } : null };
};
const chosenGame = (e) => (e.gameOptions || []).find((g) => g.id === data.board.gameId) || e.game || null;
const units = () => ev().payoutUnits || [];
const sw = () => ev().startWord || 'start';

const emptyGrid = () => Array.from({ length: 10 }, () => Array(10).fill(''));

async function load(id) {
  const res = await api(`/admin/boards/${encodeURIComponent(id)}`);
  data = {
    board: res.board,
    admins: res.admins || [],
    shareLinks: res.shareLinks || [],
    audit: res.audit || [],
    importEnabled: res.importEnabled !== false,
    payments: res.payments || null,
    sponsorStats: res.sponsorStats || null,
    importQuota: res.importQuota || null,
    sidePotGuesses: res.sidePotGuesses || [],
    subscribers: res.subscribers || [],
    requests: res.requests || { pending: [], recent: [] },
  };
  resetDraft();
  loadUpgrade(id);
}

// ── Ad-free upgrade (docs/PURCHASES.md) ────────────────────────────────────
// Status comes separately so a slow or failing lookup never holds the editor. On the website
// the Stripe return visit carries ?checkout=<session> before the hash; confirm it once, then
// drop it from the address bar so a reload does not confirm again.
let upgrade = null;    // { adFree, price, web: {available}, ios: {available, productId}, purchases }
let upgradeBusy = false;
async function loadUpgrade(id) {
  upgrade = null;
  try { upgrade = await api(`/admin/boards/${encodeURIComponent(id)}/upgrade`); } catch { upgrade = { unavailable: true }; }
  if (upgrade && !upgrade.unavailable && upgrade.ios?.available && canBuyNative() && !upgrade.adFree) {
    const price = await nativePrice(upgrade.ios.productId);
    if (price) upgrade.price = price;
  }
  const el = document.getElementById('upgrade-card');
  if (el && data && data.board.id === id) mount(el, upgradeCardBody());
  if (!data || data.board.id !== id) return;
  const pending = new URLSearchParams(location.search).get('checkout');
  if (pending && /^cs_/.test(pending) && !data.board.adFree) {
    history.replaceState(null, '', location.pathname + location.hash);
    try {
      const r = await api(`/admin/boards/${encodeURIComponent(id)}/upgrade/confirm`, { method: 'POST', body: { sessionId: pending } });
      applyUpgrade(r);
      toast(r.adFree ? (r.product === 'branded_board' ? 'Thanks! This board is activated.' : 'Thanks! This board is now ad-free.') : 'The payment hasn’t gone through yet. If you paid, it will show here within a minute.', r.adFree ? 'success' : 'info');
    } catch (err) { toast(errorText(err), 'error'); }
  } else if (canBuyNative() && !data.board.adFree) {
    // A purchase the app paid for but never got to confirm (offline, app closed): finish it now.
    for (const t of await unfinishedPurchases()) {
      if (String(t.appAccountToken || '').toLowerCase() === id.toLowerCase()) await confirmApple(id, t.transactionId, true);
    }
  }
}

function applyUpgrade(r) {
  if (!r) return;
  upgrade = { ...(upgrade || {}), ...r };
  if (r.adFree && data) { data.board.adFree = true; data.board.adFreeAt = r.adFreeAt || new Date().toISOString(); }
  if (r.activated === true && data) { data.board.branded = true; const ban = document.querySelector('.editor > .banner-preview'); if (ban) ban.remove(); }
  const el = document.getElementById('upgrade-card');
  if (el) mount(el, upgradeCardBody());
}

function upgradeCard() {
  return html`<div class="card" id="upgrade-card">${upgradeCardBody()}</div>`;
}

function upgradeCardBody() {
  const b = data.board;
  if (branded()) return brandedUpgradeBody();
  if (b.adFree) {
    return html`
      <div class="card-head"><h2 class="card-title">Ad-free board</h2><span class="pill is-ok">On</span></div>
      <p class="hint">Nobody sees ads on this board, and its poster and winner card carry no Squares Pool credit line. Your sponsor line stays exactly as you set it. Thank you for supporting the app.</p>`;
  }
  const u = upgrade;
  const native = canBuyNative();
  const can = u && !u.unavailable && (native ? u.ios?.available : u.web?.available);
  return html`
    <div class="card-head"><h2 class="card-title">Ad-free board</h2>${u && !u.unavailable ? html`<span class="muted num">${u.price}</span>` : ''}</div>
    <p class="hint">Squares Pool is free and runs a small ad on each board page. A one-time purchase turns ads off on this board for everyone who opens it and removes the Squares Pool credit from its keepsakes. It never touches the pool’s money.</p>
    ${!u ? html`<p class="muted">Checking…</p>`
      : can ? html`<button class="btn btn-secondary btn-sm" data-action="buy-adfree" ${upgradeBusy ? 'disabled' : ''}>${upgradeBusy ? 'One moment…' : `Remove ads · ${u.price}`}</button>
          ${native ? html`<p class="hint">Billed through the App Store.</p>` : html`<p class="hint">Secure checkout by Stripe. Works for this board only.</p>`}`
      : html`<p class="muted">Not available yet on ${native ? 'the app' : 'the website'}. Check back soon.</p>`}`;
}

// Branded boards are activated per event on the website; activation includes ad-free.
function brandedUpgradeBody() {
  const b = data.board;
  if (b.branded) {
    return html`
      <div class="card-head"><h2 class="card-title">Branded board</h2><span class="pill is-ok">Active</span></div>
      <p class="hint">This board is activated for this event: no preview notice, no ads, and keepsakes without the Squares Pool credit. Thank you.</p>`;
  }
  const u = upgrade;
  const info = u && !u.unavailable ? u.branded : null;
  const native = canBuyNative();
  const can = info && info.web && info.web.available && !native;
  return html`
    <div class="card-head"><h2 class="card-title">Branded board</h2>${info ? html`<span class="muted num">${info.price} per event</span>` : ''}</div>
    <p class="hint">Set up and preview for free. Activating removes the “Preview” notice for everyone who opens the board, turns ads off and gives clean keepsakes. One activation covers this board for its event.</p>
    ${!u ? html`<p class="muted">Checking…</p>`
      : native ? html`<p class="muted">Activate from the website: open this board at playsquarespool.com and use this card there.</p>`
      : can ? html`<button class="btn btn-primary btn-sm" data-action="buy-branded" ${upgradeBusy ? 'disabled' : ''}>${upgradeBusy ? 'One moment…' : `Activate · ${info.price}`}</button>
          <p class="hint">Secure checkout by Stripe. A receipt is emailed to you.</p>`
      : html`<p class="muted">Activation isn’t available yet. Check back soon.</p>`}`;
}

async function buyBranded() {
  const id = data.board.id;
  if (upgradeBusy) return;
  upgradeBusy = true; applyUpgrade({});
  try {
    const r = await api(`/admin/boards/${encodeURIComponent(id)}/upgrade/checkout`, { method: 'POST', body: { product: 'branded_board' } });
    if (r.url) { location.href = r.url; return; }
    throw new Error('Checkout did not open. Please try again.');
  } catch (err) {
    toast(errorText(err), 'error');
  } finally {
    upgradeBusy = false; applyUpgrade({});
  }
}

async function buyAdFree() {
  const id = data.board.id;
  if (upgradeBusy) return;
  upgradeBusy = true; applyUpgrade({});
  try {
    if (canBuyNative()) {
      const r = await buyNative(upgrade.ios.productId, id);
      if (r.state === 'purchased' && r.transactionId) await confirmApple(id, r.transactionId);
      else if (r.state === 'pending') toast('Your purchase is waiting for approval. The board turns ad-free once it goes through.');
    } else {
      const r = await api(`/admin/boards/${encodeURIComponent(id)}/upgrade/checkout`, { method: 'POST', body: {} });
      if (r.url) { location.href = r.url; return; }
      throw new Error('Checkout did not open. Please try again.');
    }
  } catch (err) {
    toast(errorText(err), 'error');
  } finally {
    upgradeBusy = false; applyUpgrade({});
  }
}

async function confirmApple(id, transactionId, quiet = false) {
  try {
    const r = await api(`/admin/boards/${encodeURIComponent(id)}/upgrade/apple`, { method: 'POST', body: { transactionId: String(transactionId) } });
    applyUpgrade(r);
    if (r.adFree) { await finishPurchase(transactionId); if (!quiet) { toast('Thanks! This board is now ad-free.', 'success'); haptic('success'); } }
  } catch (err) {
    if (!quiet) toast(`${errorText(err)} The purchase is kept on this device; open the board again to retry.`, 'error');
  }
}

function resetDraft() {
  const b = data.board;
  draft = {
    name: b.name,
    grid: (b.grid && b.grid.length === 10 ? b.grid : emptyGrid()).map((r) => r.map((c) => c || '')),
    winDigits: b.winDigits ? b.winDigits.map(String) : Array(10).fill(''),
    loseDigits: b.loseDigits ? b.loseDigits.map(String) : Array(10).fill(''),
    payouts: normPayouts(b.payouts),
  };
  imported = null;
  dirty = false;
}

let ctxUser = null;
export async function render({ params, state }) {
  ctxUser = state.user;
  if (!data || data.board.id !== params.id || !dirty) await load(params.id);
  return tpl();
}

const locked = () => !!data.board.locked;
const branded = () => data.board.kind === 'branded';

// Payouts keyed exactly by the event's payout units (the server rejects any other keys).
const RULES = [
  { key: 'reverse', label: 'Reverse square', percent: 50, help: 'The square with the digits swapped also wins.' },
  { key: 'touching', label: 'Touching squares', percent: 10, help: 'Each square above, below, left and right of the winner wins.' },
];
function normPayouts(p) {
  const src = (p && p.rounds) || {};
  const rounds = {};
  for (const u of units()) {
    const c = src[u.key] || { enabled: false, amount: 0 };
    rounds[u.key] = { enabled: !!c.enabled, amount: Math.max(0, Math.round(Number(c.amount) || 0)) };
  }
  const out = { rounds };
  const rules = {};
  for (const r of RULES) {
    const c = p && p.rules && p.rules[r.key];
    if (c && c.enabled) rules[r.key] = { enabled: true, percent: Math.min(100, Math.max(1, Math.round(Number(c.percent) || r.percent))) };
  }
  const u = p && p.rules && p.rules.upset;
  if (u && u.enabled) rules.upset = { enabled: true, mode: UPSET_MODES.some((m) => m.key === u.mode) ? u.mode : 'diff', perPoint: Math.min(1000, Math.max(1, Math.round(Number(u.perPoint) || 10))) };
  if (Object.keys(rules).length) out.rules = rules;
  return out;
}
// Upset bonus (docs/API.md): only on tournament boards, where the feed carries seeds.
const UPSET_MODES = [
  { key: 'diff', label: 'Seed difference', help: 'A 12 seed over a 5 seed is 7 points.' },
  { key: 'diffRound', label: 'Seed difference × round', help: 'The same upset in round 2 is 14 points.' },
  { key: 'seed', label: 'Winner’s seed', help: 'Any upset by a 12 seed is 12 points.' },
];
const upsetAllowed = () => ev().axis === 'win-lose' && !ev().singleGame && ev().scoring !== 'quarters';

// The upset bonus switch, mode and dollars per point. Not part of the pool total: it is open-ended
// and comes from the sponsor or the house.
function upsetRule(dis) {
  const u = (draft.payouts.rules || {}).upset || { enabled: false, mode: 'diff', perPoint: 10 };
  return html`
    <ul class="payout-edit">
      <li class="payout-line">
        <label class="switch"><input type="checkbox" data-upset-enabled="1" ${u.enabled ? 'checked' : ''} ${dis}><span class="switch-ui" aria-hidden="true"></span>
          <span class="payout-name">Upset bonus<small class="rule-help">When the lower seed wins, the winning square gets extra. The famous one: UMBC (16) over Virginia (1) was a 15-point upset.</small></span></label>
        <label class="money-in"><span aria-hidden="true">$</span><input class="num" type="number" min="1" max="1000" step="1" inputmode="numeric" data-upset-per-point="1" value="${u.perPoint}" aria-label="Dollars per upset point" ${u.enabled && !locked() ? '' : 'disabled'}><span class="muted">/pt</span></label>
      </li>
      ${u.enabled ? html`<li class="payout-line upset-mode">
        <label class="field"><span>Points</span>
          <select data-upset-mode="1" ${dis}>${UPSET_MODES.map((m) => html`<option value="${m.key}" ${u.mode === m.key ? 'selected' : ''}>${m.label} · ${m.help}</option>`)}</select></label>
      </li>` : ''}
    </ul>
    ${u.enabled ? html`<p class="fine">Paid on top of the pool below, so the total can’t be known in advance. Say who funds it in the house rules.</p>` : ''}`;
}

// Bonus amounts per unit, rounded to whole dollars like the server does.
function bonus(amount) {
  const rules = draft.payouts.rules || {};
  const pct = (k) => (rules[k] && rules[k].enabled ? Math.round(amount * rules[k].percent / 100) : 0);
  return { reverse: pct('reverse'), touching: pct('touching') };
}

// The most the board can pay: every unit plus its reverse and up to four touching squares.
function poolTotal() {
  let t = 0;
  for (const u of units()) {
    const c = draft.payouts.rounds[u.key];
    if (!c || !c.enabled) continue;
    const amt = Number(c.amount) || 0;
    const b = bonus(amt);
    t += (amt + b.reverse + 4 * b.touching) * (u.count || 0);
  }
  return t;
}
const hasRules = () => !!(draft.payouts.rules && Object.keys(draft.payouts.rules).length);

function payoutHint() {
  const e = ev();
  if (e.scoring === 'quarters') return 'Paid on the score at the end of each quarter. Set an amount for each one, or turn one off to skip it.';
  const first = units()[0];
  return e.id === 'ncaam' && first
    ? `Amount paid to the square holder for each game in a round. Turn a round off to skip it — for example, the ${first.label}.`
    : 'Amount paid to the square holder for each game in a round. Turn a round off to skip it.';
}

function digitHint(ax) {
  const tail = 'Each must use 0–9 once. Tip: paste a column of names from a spreadsheet into any square.';
  if (!ax.homeAway) return `Top row: winning team’s last digit. Left column: losing team’s last digit. ${tail}`;
  return ax.named
    ? `Top row: ${ax.colWho}’s last digit. Left column: ${ax.rowWho}’s last digit. ${tail}`
    : `Top row: home team’s last digit. Left column: away team’s last digit. ${tail}`;
}

// ── Game & score feed card ────────────────────────────────────────────────
const FEED_STATUS = {
  ok: ['Connected', 'is-ok'],
  projected: ['Waiting for schedule', 'is-wait'],
  degraded: ['Partly connected', 'is-warn'],
  error: ['Can’t reach scores', 'is-bad'],
};

function feedCard() {
  const b = data.board;
  const e = ev();
  const hasEvents = eventList().length > 0;
  return html`
    <div class="card feed-card">
      <h2 class="card-title">Game &amp; score feed</h2>
      ${hasEvents ? html`
        <label class="field"><span>Event</span>${eventSelect({ id: 'board-event', selected: e.id, current: e.id, disabled: locked(), action: 'event' })}</label>
        ${e.singleGame ? gameField(e) : ''}
        ${locked() ? html`<p class="hint">The event can’t change after the board locks.</p>`
          : html`<p class="hint">Changing the event resets payouts to its defaults. Names and numbers stay.</p>`}`
        : html`<p class="list-title">${eventLine(e.id, b.seasonLabel || e.seasonLabel) || e.name}</p>`}
      <div id="feed-panel" class="feed-panel" aria-live="polite">${feedPanel()}</div>
    </div>`;
}

// Single-game events: which game this board follows. Games that have kicked off can't be picked.
function gameField(e) {
  const opts = e.gameOptions || [];
  const cur = chosenGame(e);
  if (!opts.length) {
    return html`<p class="hint">ESPN hasn’t listed games for this event yet. Check back closer to the date; the board follows the event’s default game until you pick one.</p>`;
  }
  const option = (g) => html`<option value="${g.id}" ${cur && g.id === cur.id ? 'selected' : ''} ${g.status !== 'pre' && !(cur && g.id === cur.id) ? 'disabled' : ''}>${gameLabel(g)}${g.status !== 'pre' ? ' (started)' : ''}</option>`;
  // A long slate (an NFL week, bowl season) reads better grouped by round or week.
  const groups = [...new Set(opts.map((g) => g.roundLabel || ''))];
  const body = opts.length > 12 && groups.length > 1
    ? groups.map((r) => html`<optgroup label="${r || 'Games'}">${opts.filter((g) => (g.roundLabel || '') === r).map(option)}</optgroup>`)
    : opts.map(option);
  return html`<label class="field"><span>Game</span>
    <select class="select" id="board-game" data-action-change="game" ${locked() ? 'disabled' : ''}>${body}</select></label>`;
}

// "Week 16 · Texans at Eagles · Thu Dec 25, 1:00 PM" / "Pop-Tarts Bowl · Oklahoma State at Clemson · …".
const gameTitle = (g) => g.title || g.roundLabel || 'Game';
const gameLabel = (g) => `${gameTitle(g)} · ${g.teams} · ${fmtWhen(g.date, { dateOnly: g.timeValid === false })}`;

async function changeGame(sel) {
  const e = ev();
  const prev = chosenGame(e);
  const next = (e.gameOptions || []).find((g) => g.id === sel.value);
  if (!next || (prev && next.id === prev.id)) return;
  await flushSave();
  sel.disabled = true;
  try {
    await api(`/admin/boards/${data.board.id}`, { method: 'PATCH', body: { gameId: next.id } });
  } catch (err) {
    sel.value = prev ? prev.id : ''; sel.disabled = locked();
    toast(err.code === 'locked' ? 'That game has already kicked off. Pick one that hasn’t started.' : errorText(err), 'error');
    return;
  }
  await load(data.board.id);
  repaint();
  toast(`Board now follows ${gameTitle(next)}: ${next.teams}.`);
}

function feedPanel() {
  const f = feed.event === ev().id ? feed : { data: null, error: null, busy: feed.busy };
  const checkBtn = html`<button class="btn btn-secondary btn-sm" data-action="check-feed" ${feed.busy ? 'disabled' : ''}>
    ${feed.busy ? html`<span class="spinner" aria-hidden="true"></span>Checking` : 'Check now'}</button>`;
  if (!f.data && !f.error) {
    return html`<div class="feed-status"><span class="pill">Checking…</span></div>`;
  }
  if (!f.data) {
    return html`
      <div class="feed-status"><span class="pill is-bad">${FEED_STATUS.error[0]}</span><span class="feed-msg">${errorText(f.error)}</span></div>
      <div class="feed-foot"><span class="muted">Not checked</span>${checkBtn}</div>`;
  }
  const d = f.data;
  const [label, cls] = FEED_STATUS[d.status] || FEED_STATUS.error;
  const teams = (g) => `${(g.away && (g.away.short || g.away.name)) || 'TBD'} at ${(g.home && (g.home.short || g.home.name)) || 'TBD'}`;
  const score = (g) => `${(g.away && (g.away.short || g.away.name)) || ''} ${g.away?.score ?? ''}, ${(g.home && (g.home.short || g.home.name)) || ''} ${g.home?.score ?? ''}`;
  // A single-game board locks at its own game's kickoff, not the event's first game.
  const lockAt = ev().singleGame ? data.board.tipoff : d.tipoff || data.board.tipoff;
  return html`
    <div class="feed-status"><span class="pill ${cls}">${label}</span>${d.message ? html`<span class="feed-msg">${d.message}</span>` : ''}</div>
    <dl class="facts">
      <div><dt>Games found</dt><dd class="num">${d.gamesFound ?? 0}</dd></div>
      ${ev().singleGame ? (() => { const g = chosenGame(ev()); return g ? html`<div><dt>Your game</dt><dd>${gameLabel(g)}</dd></div>` : ''; })()
        : d.nextGame ? html`<div><dt>Next game</dt><dd>${teams(d.nextGame)} · ${fmtWhen(d.nextGame.date, { dateOnly: d.nextGame.timeValid === false })}</dd></div>`
        : d.lastFinal ? html`<div><dt>Last final</dt><dd>${score(d.lastFinal)}</dd></div>` : ''}
      ${lockAt ? html`<div><dt>${ev().singleGame ? 'This game' : 'First game'}</dt><dd>${(ev().singleGame ? locked() : d.locked ?? locked()) ? `Locked at ${sw()}` : `Locks at ${sw()}`} ${fmtWhen(lockAt)}</dd></div>` : ''}
    </dl>
    <div class="feed-foot"><span class="muted">Last checked ${relTime(d.checkedAt || d.updatedAt || new Date().toISOString())}</span>${checkBtn}</div>`;
}

function paintFeed() {
  const el = document.getElementById('feed-panel');
  if (el) mount(el, feedPanel());
}

async function loadFeed(refresh = false) {
  const id = ev().id;
  if (!refresh && feed.event === id && (feed.data || feed.error) && Date.now() - (feed.at || 0) < 60_000) { paintFeed(); return; }
  feed.busy = true;
  paintFeed();
  try {
    const d = await api(`/admin/feeds/${encodeURIComponent(id)}${refresh ? '?refresh=1' : ''}`);
    if (ev().id === id) feed = { event: id, data: d, error: null, busy: false, at: Date.now() };
  } catch (err) {
    if (ev().id === id) feed = { event: id, data: null, error: err, busy: false, at: Date.now() };
  } finally {
    feed.busy = false;
    paintFeed();
  }
}

async function changeEvent(sel) {
  const next = findEvent(sel.value);
  const cur = ev();
  if (!next || next.id === cur.id) return;
  const msg = `Switch this board to ${next.name}? Payouts reset to the ${next.name} defaults. Names and numbers are kept.`;
  if (!(await confirmDialog(msg, { ok: 'Switch event' }))) { sel.value = cur.id; return; }
  await flushSave();
  sel.disabled = true;
  try {
    await api(`/admin/boards/${data.board.id}`, { method: 'PATCH', body: { event: next.id } });
  } catch (err) {
    sel.value = cur.id; sel.disabled = locked();
    toast(err.code === 'locked' && !locked()
      ? `${next.name} has already started, so this board can’t switch to it.`
      : errorText(err), 'error');
    return;
  }
  rememberEvent(next.id);
  await load(data.board.id);
  repaint();
  loadFeed();
  toast(`Board now follows ${next.name}.`);
}

// ── Setup checklist: what's left before the board is ready to share ───────
function steps() {
  const b = data.board;
  const e = ev();
  const filled = filledCount(draft ? draft.grid : (b.grid || []));
  const pool = savedPool();
  const live = data.shareLinks.filter((l) => !l.revokedAt).length;
  const game = e.singleGame && chosenGame(e);
  return [
    { id: 'event', label: 'Event and game', done: true,
      detail: game ? `${gameTitle(game)} · ${game.teams}` : (b.seasonLabel || e.name) },
    { id: 'payouts', label: branded() ? 'Prizes' : 'Payouts', done: pool > 0, detail: pool > 0 ? (branded() ? `${money(pool)} in prizes` : `${money(pool)} pool`) : (branded() ? 'No prizes set' : 'No payouts set') },
    { id: 'names', label: 'Names', done: filled === 100, detail: `${filled}/100 sold` },
    { id: 'draw', label: 'Draw numbers', done: !!b.winDigits, detail: b.winDigits ? (drawnAt() ? `Drawn ${fmtDateTime(drawnAt())}` : 'Entered by hand') : 'Not drawn yet' },
    { id: 'share', label: 'Share', done: live > 0, detail: live ? `${live} link${live === 1 ? '' : 's'} out` : 'No links yet' },
  ];
}

function savedPool() {
  let t = 0;
  const rounds = (data.board.payouts && data.board.payouts.rounds) || {};
  for (const u of units()) { const c = rounds[u.key]; if (c && c.enabled) t += (Number(c.amount) || 0) * (u.count || 0); }
  return t;
}

function setupCard() {
  const list = steps();
  const done = list.filter((s) => s.done).length;
  if (done === list.length) return html`<div id="setup-card"></div>`;
  return html`
    <div class="card setup" id="setup-card">
      <div class="card-head"><h2 class="card-title">Get your board ready</h2><span class="muted num">${done} of ${list.length} done</span></div>
      <ol class="setup-steps">
        ${list.map((s, i) => html`<li class="setup-step ${s.done ? 'is-done' : ''}">
          <button class="setup-btn" data-action="goto" data-target="step-${s.id}">
            <span class="setup-mark num" aria-hidden="true">${s.done ? '✓' : i + 1}</span>
            <span class="setup-text"><span class="setup-label">${s.label}</span><span class="setup-detail">${s.detail}</span></span>
            <span class="sr-only">${s.done ? 'Done' : 'Not done'}</span>
          </button></li>`)}
      </ol>
    </div>`;
}

// What's missing, in words, for the "share anyway?" question.
function missing() {
  return steps().filter((s) => !s.done && s.id !== 'share').map((s) => (s.id === 'names' ? `${100 - filledCount(draft.grid)} squares are still open` : s.id === 'draw' ? 'the numbers aren’t drawn' : 'no payouts are set'));
}

const drawnAt = () => {
  const a = data.audit.find((x) => x.action === 'board.digits_drawn' || (x.action === 'board.update' && (x.detail?.fields || []).some((f) => /Digits/.test(f))));
  return a && a.action === 'board.digits_drawn' && data.board.winDigits ? a.at : null;
};

function drawnLine() {
  if (!data.board.winDigits) return '';
  const at = drawnAt();
  return html`<p class="drawn-line">${at ? html`Drawn at random by Squares Pool on <b>${fmtDateTime(at)}</b>. Everyone on the board sees this time.` : 'Numbers were entered by hand.'}</p>`;
}

// ── Names: duplicate spellings ────────────────────────────────────────────
function dupWarning() {
  const d = findDuplicates(draft.grid);
  if (!d.length) return '';
  return html`<div class="banner banner-review" role="status">
    <b>Possible duplicates.</b> These look like the same person. Use one spelling so their squares and wins add up.
    <ul class="dup-list">${d.slice(0, 5).map((g) => html`<li>
      ${g.spellings.map((sp, i) => html`${i ? ', ' : ''}“${sp.name}” <span class="muted">(${sp.count})</span>`)}
      ${locked() ? '' : html`<button class="btn btn-ghost btn-sm" data-action="merge" data-key="${g.key}" data-name="${g.best}">Use “${g.best}”</button>`}
    </li>`)}</ul></div>`;
}

// ── Look: team color and sponsor (allowed after the lock) ─────────────────
// Board themes (css/themes.css). Auto follows the event's sport.
const THEMES = [
  ['auto', 'Match the sport', 'Court, field, diamond or pitch, by the event'],
  ['classic', 'Classic', 'Plain, team color only'],
  ['court', 'Court', 'Hardwood and painted lines'],
  ['gridiron', 'Gridiron', 'Turf, yard lines and gold'],
  ['diamond', 'Diamond', 'Infield dirt, grass and baselines'],
  ['pitch', 'Pitch', 'Striped turf and the penalty box'],
];
function lookCard() {
  const b = data.board;
  const cur = b.teamColor || '';
  const sp = b.sponsor || {};
  return html`
    <form class="card look" data-form="look" id="look-card" novalidate>
      <h2 class="card-title">${branded() ? 'Look: color, theme and business' : 'Look: color, theme and sponsor'}</h2>
      <p class="hint">The color carries your board for everyone who opens it. Any color works; text is adjusted so it stays easy to read.</p>
      <fieldset class="swatches"><legend class="sr-only">Team color</legend>
        <label class="swatch is-none ${cur ? '' : 'is-on'}"><input type="radio" name="teamColor" value="" ${cur ? '' : 'checked'}><span>Default</span></label>
        ${PRESETS.map(([hex, label]) => html`<label class="swatch ${cur === hex ? 'is-on' : ''}" title="${label}"><input type="radio" name="teamColor" value="${hex}" ${cur === hex ? 'checked' : ''}><span class="swatch-chip" data-swatch="${hex}"></span><span class="sr-only">${label}</span></label>`)}
        <label class="swatch is-custom ${cur && !PRESETS.some(([h]) => h === cur) ? 'is-on' : ''}"><span>Custom</span>
          <input type="color" name="customColor" value="${cur || '#1f3a5f'}" aria-label="Custom team color"></label>
      </fieldset>
      <div class="look-preview" id="look-preview" aria-hidden="true">
        <span class="btn btn-primary btn-sm">Draw numbers</span><span class="look-link">Your squares</span><span class="cell-chip">Sam O.</span>
      </div>
      <fieldset class="theme-picks"><legend class="sr-only">Board theme</legend>
        ${THEMES.map(([val, label, note]) => html`<label class="theme-pick"><input type="radio" name="theme" value="${val}" ${(b.theme || 'auto') === val ? 'checked' : ''}><span class="theme-pick-swatch" data-pick="${val}"></span><b>${label}</b><span class="muted">${note}</span></label>`)}
      </fieldset>
      <p class="hint">The theme paints the top of the board and the grid’s edges for everyone. Names and squares stay plain so they are easy to read.</p>
      <label class="field"><span>${branded() ? 'Business name' : 'Presented by (optional)'}</span>
        <input name="sponsorName" maxlength="40" value="${sp.name || ''}" placeholder="e.g. Tony’s Pizza" ${branded() ? 'required' : ''}></label>
      <label class="field"><span>${branded() ? 'Business website (optional)' : 'Sponsor website (optional)'}</span>
        <input name="sponsorUrl" type="text" maxlength="200" value="${sp.url || ''}" placeholder="tonyspizza.com" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="look-error"></label>
      <p class="field-error" id="look-error" role="alert" hidden></p>
      <p class="hint">${branded() ? 'Shown as “Brought to you by” at the top of the board, with the logo below.' : 'Shown as one “Presented by” line at the top of the board.'} You can change this after the board locks.</p>
      ${sp.name ? html`
        <div class="logo-row">
          ${sp.logo ? html`<img class="sponsor-logo logo-preview" src="${mediaUrl(sp.logo)}" alt="Current sponsor logo" width="36" height="36">` : html`<span class="sponsor-logo logo-empty" aria-hidden="true"></span>`}
          <span class="logo-text"><b>Logo</b><span class="muted">${sp.logo ? 'Shows next to the sponsor’s name.' : 'Optional. Square works best, JPEG, PNG or WebP, up to 2 MB.'}</span></span>
          <label class="btn btn-secondary btn-sm">${sp.logo ? 'Replace' : 'Upload logo'}
            <input class="visually-hidden-file" type="file" accept="image/jpeg,image/png,image/webp" data-action-change="sponsor-logo"></label>
          ${sp.logo ? html`<button class="btn btn-ghost btn-sm" type="button" data-action="remove-logo">Remove</button>` : ''}
        </div>` : html`<p class="hint muted">Save a sponsor name to add their logo.</p>`}
      ${data.sponsorStats && (data.sponsorStats.impressions || data.sponsorStats.taps) ? html`
        <p class="hint sponsor-reach">Your sponsor line has been seen <b class="num">${data.sponsorStats.impressions.toLocaleString('en-US')}</b> ${data.sponsorStats.impressions === 1 ? 'time' : 'times'}${sp.url ? html` and tapped <b class="num">${data.sponsorStats.taps.toLocaleString('en-US')}</b> ${data.sponsorStats.taps === 1 ? 'time' : 'times'}` : ''}. Good to pass along to them.</p>` : ''}
      <button class="btn btn-secondary btn-sm" type="submit">Save look</button>
    </form>`;
}

let customPick = null;
function lookColor(form) {
  const r = form.querySelector('input[name="teamColor"]:checked');
  return r ? r.value : (customPick || form.elements.customColor.value);
}

function paintLook() {
  document.querySelectorAll('[data-swatch]').forEach((el) => { el.style.background = el.dataset.swatch; });
  const form = document.getElementById('look-card');
  if (form) applyTeamColor(document.getElementById('look-preview'), lookColor(form) || null);
}

// ── Share sheet: link, group text, QR code ────────────────────────────────
async function shareSheet() {
  await loadQr();
  const { url, message } = lastLink;
  openSheet('Share your board', html`
    <p class="sheet-text">Send the link to your group. Anyone with it can view the board but not change it.</p>
    <p class="linkbox" tabindex="0">${url}</p>
    <div class="btn-row"><button class="btn btn-secondary" data-action="copy-link" data-url="${url}">Copy link</button></div>
    <label class="field"><span>Group text</span>
      <textarea id="share-msg" rows="4" maxlength="500">${message}</textarea></label>
    <div class="btn-row">
      <button class="btn btn-secondary" data-action="copy-msg">Copy message</button>
      <button class="btn btn-primary" data-action="text-link" data-url="${url}">Text it</button>
    </div>
    <div class="qr-block">
      <div class="qr">${raw(qrSvg(url, { title: `QR code for ${data.board.name}` }))}</div>
      <div class="qr-side">
        <p class="sheet-text">Print this for the bulletin board or a table at the game. Scanning it opens the board.</p>
        <div class="btn-row">
          <button class="btn btn-secondary btn-sm" data-action="print-qr">Print sign</button>
          <a class="btn btn-ghost btn-sm" download="${data.board.name.replace(/[^\w-]+/g, '-')}-qr.svg" href="data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg(url))}">Download QR</a>
        </div>
      </div>
    </div>
    <p class="hint">This link is shown only while you’re on this page. Copy it or print the QR now; you can always make a new link.</p>`);
}

// A one-page sign: board name, QR code, and how to use it. Only this prints.
function printSign() {
  const { url } = lastLink;
  document.getElementById('print-sign')?.remove();
  const el = document.createElement('div');
  el.id = 'print-sign';
  el.className = 'print-sign';
  mount(el, html`
    <p class="print-kicker">Squares pool</p>
    <h1 class="print-title">${data.board.name}</h1>
    <p class="print-sub">${data.board.seasonLabel || ev().seasonLabel || ''}</p>
    <div class="print-qr">${raw(qrSvg(url, { title: `QR code for ${data.board.name}` }))}</div>
    <p class="print-how">Scan with your phone camera, then pick your name to see your squares, your numbers and who’s winning.</p>
    ${data.board.sponsor ? html`<p class="print-sponsor">Presented by ${data.board.sponsor.name}</p>` : ''}`);
  document.body.appendChild(el);
  document.body.classList.add('printing-sign');
  const done = () => { document.body.classList.remove('printing-sign'); el.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
}

// The live hint under the paste box: a list counts squares; a whole grid offers to replace the board.
function pasteCount(text) {
  const box = document.getElementById('paste-count');
  const asGrid = document.getElementById('paste-as-grid');
  const g = parseGridPaste(text);
  if (g) {
    const have = filledCount(draft.grid);
    const nums = g.winDigits && g.loseDigits ? ' Numbers across and down found too.' : g.winDigits || g.loseDigits ? ' Numbers found on one side only (they’ll be left alone).' : '';
    if (box) box.textContent = `Looks like a whole grid: ${g.names} name${g.names === 1 ? '' : 's'} in 10 × 10.${nums}${have ? ` Using it as the grid replaces the ${have} name${have === 1 ? '' : 's'} on the board.` : ''}`;
    if (asGrid) { asGrid.hidden = false; asGrid.querySelector('input').checked = true; }
    return;
  }
  if (asGrid) { asGrid.hidden = true; if (asGrid.querySelector('input').checked) document.querySelector('#paste-order input[value="random"]').checked = true; }
  const n = parseNameList(text).reduce((s, e) => s + e.count, 0);
  const open = 100 - filledCount(draft.grid);
  if (box) box.textContent = `${n} square${n === 1 ? '' : 's'} in this list · ${open} open on the board${n > open ? ` · ${n - open} won’t fit` : ''}.`;
}

function pasteSheet() {
  const open = 100 - filledCount(draft.grid);
  openSheet('Paste a list of names', html`
    <form data-form="paste-list" class="form" novalidate>
      <p class="sheet-text">One name per line, straight from a spreadsheet, a group text or your notes. Add <b>x3</b> after a name for someone who bought three squares. Only open squares are filled; names already on the board stay. Or paste the <b>whole 10×10 grid</b> from your sheet and the names land in the same squares.</p>
      <label class="field"><span class="sr-only">Names</span>
        <textarea id="paste-names" name="names" rows="8" placeholder="Sam Ortiz&#10;Pat Kim x3&#10;Jordan Lee" required></textarea></label>
      <p class="hint" id="paste-count" aria-live="polite">${open} open squares.</p>
      <label class="link-btn file-pick">Or choose a .csv or .tsv file<input class="visually-hidden-file" type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain" data-action-change="paste-file"></label>
      <fieldset class="radios" id="paste-order"><legend class="sr-only">Where names go</legend>
        <label class="radio" id="paste-as-grid" hidden><input type="radio" name="order" value="grid"> Use it as the whole grid: each name goes to the same square as in the sheet</label>
        <label class="radio"><input type="radio" name="order" value="random" checked> Put names in random squares</label>
        <label class="radio"><input type="radio" name="order" value="order"> Fill squares in order, left to right</label>
      </fieldset>
      <button class="btn btn-primary btn-block" type="submit">Add to board</button>
    </form>`);
  document.getElementById('paste-names')?.focus();
}

// Payment tracking lives on its own page; this is the summary and the way in.
// ── Square requests: people on the share link asked to be added ───────────
const isPhone = (c) => /^[+()\d][\d\s().-]{6,}$/.test(String(c || '').trim());
const isEmail = (c) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(c || '').trim());
function contactLink(c) {
  if (!c) return '';
  if (isPhone(c)) return html`<a href="tel:${c.replace(/[^\d+]/g, '')}">${c}</a>`;
  if (isEmail(c)) return html`<a href="mailto:${c}">${c}</a>`;
  return html`<span>${c}</span>`;
}
// Text a placed person their squares (phone contacts only). The board link is the public one.
function placedText(r) {
  const cells = (r.cells || []).map((x) => `row ${x.r + 1}, col ${x.c + 1}`).join('; ');
  return `You’re in! ${r.count} square${r.count === 1 ? '' : 's'} on ${data.board.name}: ${cells}. Open the board link to see your numbers once they’re drawn.`;
}

function requestsCard() {
  const { pending, recent } = data.requests;
  if (!pending.length && !recent.length) return '';
  const open = openCount(data.board.grid);
  const price = data.board.squarePrice || 0;
  return html`
    <div class="card" id="step-requests">
      <div class="card-head"><h2 class="card-title">Square requests ${pending.length ? html`<span class="sold num">${pending.length} waiting</span>` : ''}</h2>
        <span class="muted"><span class="num">${open}</span> open</span></div>
      ${pending.length ? html`<ul class="list">
        ${pending.map((r) => {
          const fits = r.count <= open && !locked();
          return html`<li class="list-row static req-row">
            <span class="list-main">
              <span class="list-title">${r.name} · <span class="num">${r.count}</span> square${r.count === 1 ? '' : 's'}${price ? html` · <span class="num">${money(r.count * price)}</span>` : ''}</span>
              <span class="list-meta">${relTime(r.createdAt)}${r.contact ? html` · ${contactLink(r.contact)}` : ''}${r.note ? html` · “${r.note}”` : ''}</span>
              ${!fits ? html`<span class="list-meta is-warn">${locked() ? 'The board is locked.' : `Only ${open} open; ask them for fewer or free up squares.`}</span>` : ''}
            </span>
            <span class="btn-row tight">
              ${price ? html`<button class="btn btn-primary btn-sm" data-action="place-request" data-id="${r.id}" data-paid="1" ${fits ? '' : 'disabled'}>Place, paid</button>` : ''}
              <button class="btn ${price ? 'btn-secondary' : 'btn-primary'} btn-sm" data-action="place-request" data-id="${r.id}" ${fits ? '' : 'disabled'}>${price ? 'Place, unpaid' : 'Place'}</button>
              <button class="btn btn-ghost btn-sm" data-action="decline-request" data-id="${r.id}">Decline</button>
            </span>
          </li>`;
        })}
      </ul>` : html`<p class="muted">Nothing waiting.</p>`}
      <p class="hint">Placing a request writes the name onto the next open squares, top-left first, like a paper sheet. People asked for these from your share link without signing in.</p>
      ${recent.length ? html`<details class="req-recent"><summary class="muted">Recently handled (${recent.length})</summary>
        <ul class="list">${recent.map((r) => html`<li class="list-row static">
          <span class="list-main"><span class="list-title">${r.name} · <span class="num">${r.count}</span></span>
            <span class="list-meta">${r.status === 'placed' ? 'Placed' : 'Declined'} ${relTime(r.resolvedAt)}${r.contact ? html` · ${contactLink(r.contact)}` : ''}</span></span>
          ${r.status === 'placed' && isPhone(r.contact) ? html`<a class="btn btn-ghost btn-sm" href="sms:${r.contact.replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(placedText(r))}">Text them</a>` : ''}
        </li>`)}</ul></details>` : ''}
    </div>`;
}

// ── Branded boards: what the business says on the board (docs/BRANDED.md) ──
function brandCard() {
  const br = data.board.brand || { offer: '', prizes: {}, cta: null, terms: '' };
  const biz = data.board.sponsor ? data.board.sponsor.name : 'the business';
  return html`
    <form class="card" data-form="brand" id="brand-card" novalidate>
      <h2 class="card-title">Business &amp; prizes</h2>
      <p class="hint">A branded board collects no money: squares are free, ${biz} supplies the prizes, and the board says so. Fill in what every square gets and what each round wins.</p>
      <label class="field"><span>Offer on every square (optional)</span>
        <input name="offer" maxlength="140" value="${br.offer || ''}" placeholder="e.g. Every square gets 10% off your next visit"></label>
      <p class="list-title">Prizes by round</p>
      <div class="brand-prizes">
        ${units().map((u) => html`<label class="brand-prize"><span class="muted">${u.label}</span>
          <input class="prize-in" name="prize:${u.key}" maxlength="80" value="${(br.prizes || {})[String(u.key)] || ''}" placeholder="e.g. $50 gift card"></label>`)}
      </div>
      <p class="hint">Shown next to each round on the board and on the winner card. Leave a round blank to show its dollar value only.</p>
      <div class="brand-prize">
        <label class="field"><span>Button text (optional)</span>
          <input name="ctaLabel" maxlength="24" value="${br.cta ? br.cta.label : ''}" placeholder="e.g. Book a table"></label>
        <label class="field"><span>Button link</span>
          <input name="ctaUrl" type="text" maxlength="200" value="${br.cta ? br.cta.url : ''}" placeholder="tonyspizza.com/squares" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
      </div>
      <label class="field"><span>Your fine print (optional)</span>
        <input name="terms" maxlength="240" value="${br.terms || ''}" placeholder="e.g. One prize per person. Must be 21+ to claim."></label>
      <p class="field-error" id="brand-error" role="alert" hidden></p>
      <button class="btn btn-secondary btn-sm" type="submit">Save business details</button>
    </form>`;
}

// House rules: the organizer's own words, a link to a longer document and a photo of the sheet.
// Shown on the share page's Money tab and before anyone asks for squares.
function rulesCard() {
  const r = data.board.rules || { text: '', url: null, image: null };
  return html`
    <form class="card" data-form="rules" id="rules-card" novalidate>
      <h2 class="card-title">House rules</h2>
      <p class="hint">Your own rules for this pool: when money is due, what happens to unpaid squares, how ties or cancellations are handled. Shown to everyone on the board and before they ask for squares. You can change these after the board locks; every change is on the public activity log.</p>
      <label class="field"><span>Rules <span class="muted">(optional, up to 2,000 characters)</span></span>
        <textarea name="rulesText" rows="5" maxlength="2000" placeholder="e.g. Squares are $20 each, due before kickoff. Unpaid squares are released on Friday. Payouts go out by Venmo the day after the game.">${r.text || ''}</textarea></label>
      <label class="field"><span>Link to the full rules <span class="muted">(optional)</span></span>
        <input name="rulesUrl" type="text" maxlength="200" value="${r.url || ''}" placeholder="docs.google.com/… or a web page" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
      <p class="field-error" id="rules-error" role="alert" hidden></p>
      <div class="logo-row">
        ${r.image ? html`<img class="rules-thumb" src="${mediaUrl(r.image)}" alt="Current rules photo" width="48" height="48">` : html`<span class="sponsor-logo logo-empty" aria-hidden="true"></span>`}
        <span class="logo-text"><b>Photo of the rules sheet</b><span class="muted">${r.image ? 'Shows under the rules on the board.' : 'Optional. JPEG, PNG or WebP, up to 2 MB.'}</span></span>
        <label class="btn btn-secondary btn-sm">${r.image ? 'Replace' : 'Upload photo'}
          <input class="visually-hidden-file" type="file" accept="image/jpeg,image/png,image/webp" data-action-change="rules-image"></label>
        ${r.image ? html`<button class="btn btn-ghost btn-sm" type="button" data-action="remove-rules-image">Remove</button>` : ''}
      </div>
      <button class="btn btn-secondary btn-sm" type="submit">Save rules</button>
    </form>`;
}

// Email updates (docs/API.md "Email updates"): who signed up, and a note to all of them.
function emailCard() {
  if (data.board.practice) return '';
  const subs = data.subscribers || [];
  const confirmed = subs.filter((s) => s.confirmed);
  return html`
    <form class="card" data-form="broadcast" id="email-card" novalidate>
      <div class="card-head"><h2 class="card-title">Email the group</h2><span class="muted num">${confirmed.length} subscribed${subs.length > confirmed.length ? ` · ${subs.length - confirmed.length} unconfirmed` : ''}</span></div>
      <p class="hint">People sign up for email updates at the bottom of the board page and get the draw, a day-before reminder, every payout and the final results by themselves. This sends them a note from you, up to three a day.</p>
      ${subs.length ? html`<details class="guess-list"><summary class="fine">Who signed up</summary>
        <ul class="sidepot-list">${subs.map((s) => html`<li><span>${s.name ? html`<b>${s.name}</b> · ` : ''}${s.email}</span><span class="fine">${s.confirmed ? 'confirmed' : 'not confirmed yet'}</span></li>`)}</ul></details>` : ''}
      <label class="field"><span>Your note</span>
        <textarea name="message" rows="3" maxlength="1000" placeholder="e.g. Numbers go on the board Saturday at 6. Pay by then or your squares go back up for grabs." ${confirmed.length ? '' : 'disabled'}></textarea></label>
      <p class="field-error" id="broadcast-error" role="alert" hidden></p>
      <button class="btn btn-secondary btn-sm" type="submit" ${confirmed.length ? '' : 'disabled'}>Send to ${confirmed.length || 'nobody yet'}</button>
    </form>`;
}

// Who sees the names, and when square requests stop.
const CLOSE_OPTIONS = [[0, ''], [30, '30 minutes before'], [60, '1 hour before'], [120, '2 hours before'], [360, '6 hours before'], [1440, '1 day before'], [2880, '2 days before']];
function claimsCard() {
  const b = data.board;
  const hide = b.hideNames || 'never';
  const close = b.claimsCloseMin || 0;
  const sp = b.sidePot;
  const guesses = data.sidePotGuesses || [];
  const word = sw();
  return html`
    <form class="card" data-form="claims" id="claims-card" novalidate>
      <h2 class="card-title">Names and requests</h2>
      <fieldset class="choice-list"><legend class="field-legend">Who sees the names on the squares</legend>
        <label class="choice"><input type="radio" name="hideNames" value="never" ${hide === 'never' ? 'checked' : ''}><span><b>Everyone, right away</b><span class="muted">The usual: people find their own squares as soon as they’re placed.</span></span></label>
        <label class="choice"><input type="radio" name="hideNames" value="drawn" ${hide === 'drawn' ? 'checked' : ''}><span><b>Hide until the numbers are drawn</b><span class="muted">Taken squares show as shaded. Nobody can tell which squares are whose until the draw, so no one picks around a friend.</span></span></label>
        <label class="choice"><input type="radio" name="hideNames" value="lock" ${hide === 'lock' ? 'checked' : ''}><span><b>Hide until ${word}</b><span class="muted">Names appear for everyone when the board locks.</span></span></label>
      </fieldset>
      <p class="hint">You and your co-admin always see every name.</p>
      <label class="field"><span>Stop taking square requests</span>
        <select name="claimsCloseMin">${CLOSE_OPTIONS.map(([m, l]) => html`<option value="${m}" ${close === m ? 'selected' : ''}>${m === 0 ? `At ${word}` : `${l} ${word}`}</option>`)}</select></label>
      <p class="hint">Gives you time to place the last names, draw the numbers and collect before the game. You can still edit the board yourself until ${word}.</p>
      <label class="switch"><input type="checkbox" name="comments" ${b.comments !== false ? 'checked' : ''}><span class="switch-ui" aria-hidden="true"></span>
        <span><b>Comments</b><span class="muted"> · a Chat tab on the board for everyone with the link. You can hide any comment from the board page.</span></span></label>
      <fieldset class="sidepot-set"><legend class="field-legend">Side pot</legend>
        <label class="switch"><input type="checkbox" name="sidePotOn" ${sp && sp.enabled ? 'checked' : ''}><span class="switch-ui" aria-hidden="true"></span>
          <span><b>Everyone picks a number</b><span class="muted"> · total points in the final game, no two people the same. Closest wins; a tie goes to the lower number. Picks stay secret until ${word}.</span></span></label>
        <label class="field field-inline"><span>Side pot pays</span><span class="money-in"><span class="prefix">$</span><input class="num" name="sidePotAmount" type="number" inputmode="numeric" min="0" max="10000" step="1" value="${sp && sp.amount ? sp.amount : ''}" placeholder="0"></span></label>
        ${guesses.length ? html`<p class="hint">${guesses.length} ${guesses.length === 1 ? 'person has' : 'people have'} picked: ${guesses.map((g) => html`<span class="taken-num num" title="${g.name}">${g.guess}</span>`)}</p>
          <details class="guess-list"><summary class="fine">Who picked what</summary>
            <ul class="sidepot-list">${guesses.map((g) => html`<li><span class="num sidepot-num">${g.guess}</span><span>${g.name}</span><button class="btn btn-ghost btn-sm" type="button" data-action="sidepot-remove" data-name="${g.name}">Remove</button></li>`)}</ul>
          </details>` : sp && sp.enabled ? html`<p class="hint">Nobody has picked a number yet. People pick on the board’s Money tab.</p>` : ''}
      </fieldset>
      <p class="field-error" id="claims-error" role="alert" hidden></p>
      <button class="btn btn-secondary btn-sm" type="submit">Save settings</button>
    </form>`;
}

function paymentsCard() {
  const p = data.payments;
  const owing = p ? p.people.filter((x) => x.paid < x.squares).length : 0;
  return html`
    <div class="card" id="step-payments">
      <div class="card-head"><h2 class="card-title">Payments</h2>
        <a class="btn btn-secondary btn-sm" href="#/admin/b/${data.board.id}/payments">${p && p.price ? 'Track payments' : 'Set up'}</a></div>
      ${p && p.price
        ? html`<p class="hint"><b class="num">${money(p.price)}</b> per square · <b class="num">${money(p.collected)}</b> collected · <b class="num">${money(p.outstanding)}</b> still owed${owing ? ` by ${owing} ${owing === 1 ? 'person' : 'people'}` : ''}.</p>`
        : html`<p class="hint">Set a price per square and your Venmo, Cash App, PayPal or Zelle. Everyone sees what they owe and where to send it; you tick squares off as money comes in. Works after the board locks.</p>`}
    </div>`;
}

function tpl() {
  const b = data.board;
  const dis = locked() ? 'disabled' : '';
  const ax = axes(ev());
  const q = ev().scoring === 'quarters';
  return html`
    <section class="page editor">
      <header class="page-head">
        <h1 class="page-title">${b.name}</h1>
        <p class="page-sub">${b.seasonLabel || ev().seasonLabel || ''}${b.seasonLabel || ev().seasonLabel ? ' · ' : ''}<a href="#/b/${b.id}">View as participants see it</a></p>
      </header>

      ${locked()
        ? html`<p class="banner banner-strong">Locked at ${sw()}${b.tipoff ? ` (${fmtDayLong(b.tipoff)})` : ''}. Names, numbers and payouts can no longer change.</p>`
        : html`<p class="banner">You can edit until ${sw()}${b.tipoff ? html`: ${fmtDayLong(b.tipoff)}, ${fmtTime(b.tipoff)}` : ''}. After that the board locks for everyone, including admins.</p>`}

      ${data.board.practice ? html`<p class="banner banner-practice"><b>Practice board.</b> Last season’s game with made-up names, so you can see how a finished pool looks and works. Nothing here is real. When you’re done, delete it at the bottom of this page and set up your own board.</p>` : ''}
      ${branded() && !data.board.branded ? html`<p class="banner banner-preview">Preview board. Everyone who opens it sees a “Preview” notice until you activate it (see Branded board below).</p>` : ''}

      ${locked() ? '' : setupCard()}

      <div id="step-event">${feedCard()}</div>

      <form data-form="save" class="card" id="board-form" novalidate>
        <h2 class="card-title">Board name</h2>
        <label class="field"><span class="sr-only">Board name</span>
          <input name="boardName" value="${draft.name}" maxlength="60" required ${dis}></label>
      </form>

      <div class="card" id="step-names">
        <div class="card-head">
          <h2 class="card-title">Names and numbers <span class="sold num ${filledCount(draft.grid) === 100 ? 'is-full' : ''}">${filledCount(draft.grid)}/100 sold</span></h2>
          <div class="btn-row tight">
            <button class="btn btn-secondary btn-sm" data-action="paste-list" ${dis}>Paste a list</button>
            ${data.importEnabled ? html`<label class="btn btn-secondary btn-sm ${locked() || importsLeft() === 0 ? 'is-disabled' : ''}" title="${importHint()}">
              Import from photo
              <input class="visually-hidden-file" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" data-action-change="import" ${dis} ${importsLeft() === 0 ? 'disabled' : ''}>
            </label>
            <a class="btn btn-secondary btn-sm" href="${sheetUrl()}" target="_blank" rel="noopener">Print a blank sheet</a>` : ''}
            <button class="btn ${draft.winDigits.every((d) => d === '') ? 'btn-primary' : 'btn-secondary'} btn-sm" id="step-draw" data-action="draw" ${dis}>Draw numbers</button>
          </div>
        </div>
        ${data.importEnabled && importsLeft() !== null && importsLeft() <= 1 ? html`<p class="hint import-quota">${importHint()}</p>` : ''}
        ${imported ? html`
          <div class="banner banner-review" role="status">
            <b>Review the imported board.</b> Highlighted squares came from the photo${imported.confidence != null ? html` (confidence ${Math.round(imported.confidence * 100)}%)` : ''}. Fix anything that looks wrong, then save.
            ${imported.notes ? html`<br><span class="muted">${imported.notes}</span>` : ''}
          </div>` : ''}
        <div id="dup-box">${dupWarning()}</div>
        <p class="hint">${digitHint(ax)}</p>
        ${drawnLine()}
        <datalist id="grid-names">${[...new Set(draft.grid.flat().map((n) => n.trim()).filter(Boolean))].sort().map((n) => html`<option value="${n}"></option>`)}</datalist>
        <div class="grid-scroll edit-scroll">
          <table class="pool pool-edit${drawAnim ? ' is-revealing' : ''}">
            <thead><tr><th class="corner"><span class="axis-w">${ax.colShort}</span><span class="axis-l">${ax.rowShort}</span></th>
              ${draft.winDigits.map((d, c) => html`<th class="rv rv-${c}"><input class="digit num" data-axis="win" data-i="${c}" value="${d}" inputmode="numeric" maxlength="1" aria-label="${ax.col} digit, column ${c + 1}" ${dis}></th>`)}
            </tr></thead>
            <tbody>
              ${draft.grid.map((row, r) => html`<tr>
                <th class="rv rv-${r + 10}"><input class="digit num" data-axis="lose" data-i="${r}" value="${draft.loseDigits[r]}" inputmode="numeric" maxlength="1" aria-label="${ax.row} digit, row ${r + 1}" ${dis}></th>
                ${row.map((nm, c) => html`<td class="${imported && imported.cells.has(r + ':' + c) ? 'is-imported' : ''}"><input class="name-in" list="grid-names" autocomplete="off" data-r="${r}" data-c="${c}" value="${nm}" title="${nm}" maxlength="40" aria-label="Square row ${r + 1} column ${c + 1}" ${dis}></td>`)}
              </tr>`)}
            </tbody>
          </table>
        </div>
        <p class="digit-error form-error" id="digit-error" hidden></p>
      </div>

      ${requestsCard()}

      <div class="card" id="step-payouts">
        <h2 class="card-title">${branded() ? 'Prize values' : 'Payouts'}</h2>
        <p class="hint">${branded() ? 'The dollar value of each round’s prize (a $50 gift card is 50). Describe the prizes themselves in the Business & prizes card below; the values add up to what the board is worth.' : payoutHint()}</p>
        <ul class="payout-edit">
          ${units().map((u) => {
            const rk = u.key;
            const c = draft.payouts.rounds[rk];
            return html`<li class="payout-line">
              <label class="switch"><input type="checkbox" data-pay-enabled="${rk}" ${c.enabled ? 'checked' : ''} ${dis}><span class="switch-ui" aria-hidden="true"></span>
                <span class="payout-name">${u.label}</span></label>
              <span class="muted num">${q ? 1 : u.count} × </span>
              <label class="money-in"><span aria-hidden="true">$</span>
                <input class="num" type="number" min="0" max="100000" step="1" inputmode="numeric" data-pay-amount="${rk}" value="${c.amount}" aria-label="${u.label} amount${q ? '' : ' per game'}" ${c.enabled && !locked() ? '' : 'disabled'}></label>
            </li>`;
          })}
        </ul>
        <h3 class="card-subtitle">Bonus rules</h3>
        <p class="hint">Optional extras paid on every round above, as a share of that round’s amount.</p>
        <ul class="payout-edit">
          ${RULES.map((rule) => {
            const c = (draft.payouts.rules || {})[rule.key] || { enabled: false, percent: rule.percent };
            return html`<li class="payout-line">
              <label class="switch"><input type="checkbox" data-rule-enabled="${rule.key}" ${c.enabled ? 'checked' : ''} ${dis}><span class="switch-ui" aria-hidden="true"></span>
                <span class="payout-name">${rule.label}<small class="rule-help">${rule.help}</small></span></label>
              <label class="money-in pct-in"><input class="num" type="number" min="1" max="100" step="1" inputmode="numeric" data-rule-percent="${rule.key}" value="${c.percent}" aria-label="${rule.label} share" ${c.enabled && !locked() ? '' : 'disabled'}><span aria-hidden="true">%</span></label>
            </li>`;
          })}
        </ul>
        ${upsetAllowed() ? upsetRule(dis) : ''}
        <div class="total-row"><span>${branded() ? (hasRules() ? 'Prizes worth (up to)' : 'Prizes worth') : hasRules() ? 'Total pool (up to)' : 'Total pool'}</span><span class="num" id="pool-total">${money(poolTotal())}</span></div>
      </div>

      ${branded() ? brandCard() : paymentsCard()}

      ${rulesCard()}

      ${claimsCard()}
      ${emailCard()}

      ${!locked() ? html`
        <div class="autosave" id="autosave" role="status" aria-live="polite">${autosaveText()}
        </div>` : ''}

      <div class="card" id="step-share">
        <div class="card-head"><h2 class="card-title">Share a read-only link</h2>
          <button class="btn btn-primary btn-sm" data-action="new-link">New link</button></div>
        ${lastLink ? html`<p class="hint">Your newest link is ready. <button class="btn btn-ghost btn-sm" data-action="show-share">Show QR code and message</button></p>` : ''}
        <p class="hint">Anyone with the link can view this board only. They can’t edit it or see your other boards. Revoke a link at any time.</p>
        ${ctxUser && !ctxUser.emailVerified ? html`<p class="hint"><span class="pill is-warn">Email not confirmed</span> Confirm your email so people can trust the invite. <a href="#/account">Send the link again</a></p>` : ''}
        ${data.shareLinks.length ? html`<ul class="list">
          ${data.shareLinks.map((l) => html`<li class="list-row static">
            <span class="list-main"><span class="list-title">${l.label || 'Untitled link'}</span>
              <span class="list-meta">${l.revokedAt ? 'Revoked ' + fmtDateTime(l.revokedAt) : 'Created ' + fmtDateTime(l.createdAt) + (l.lastUsedAt ? ' · last opened ' + fmtDateTime(l.lastUsedAt) : ' · not opened yet')}</span></span>
            ${l.revokedAt ? '' : html`<button class="btn btn-ghost btn-sm" data-action="revoke" data-id="${l.id}">Revoke</button>`}
          </li>`)}</ul>` : html`<p class="muted">No links yet.</p>`}
      </div>

      ${lookCard()}

      ${upgradeCard()}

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

      <div class="card">
        <h2 class="card-title">Run this pool again</h2>
        <p class="hint">Start next season’s board from this one: the names, look, payment setup, house rules and claim settings come along. Numbers are drawn fresh and nobody is marked paid.</p>
        <button class="btn btn-secondary btn-sm" data-action="run-again">Start a board from this one</button>
      </div>

      <div class="card card-danger">
        <h2 class="card-title">Delete board</h2>
        <p class="hint">Removes the board and all its links for everyone. You must keep at least one board.</p>
        <button class="btn btn-danger btn-sm" data-action="delete-board">Delete this board</button>
      </div>
    </section>`;
}

const FIELD = { name: 'the name', grid: 'names', winDigits: 'numbers', loseDigits: 'numbers', payouts: 'payouts', event: 'the event' };
function describe(a) {
  const who = a.actor || a.userName || 'An admin';
  const fields = (a.detail && a.detail.fields) || [];
  const WHAT = {
    'board.create': a.detail && a.detail.fromName ? `created the board from “${a.detail.fromName}”` : 'created the board',
    'board.update': fields.length ? `changed ${[...new Set(fields.map((f) => FIELD[f] || f))].join(', ')}` : 'updated the board',
    'board.digits_drawn': 'drew the numbers',
    'board.import_draft': 'imported names from a photo',
    'board.payments': 'updated payments',
    'board.look_changed': 'changed the color or sponsor',
    'board.rules_changed': 'updated the house rules',
    'board.settings_changed': 'changed who sees the names or when requests close',
    'score.override': 'entered a score by hand',
    'score.revert': 'switched a game back to the live feed',
    'request.create': 'asked for squares from the share link',
    'request.placed': 'placed a square request on the board',
    'request.declined': 'declined a square request',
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

// ── Autosave ──────────────────────────────────────────────────────────────
// Every edit saves on its own: typing is sent a moment after it pauses, and a field is
// flushed the instant it is left or a toggle flips. There is no Save button to find.
// `dirty` now means "something is still waiting to reach the server".
const SAVE_DELAY = 700;
let saveTimer = null;
let saving = null;       // the in-flight save, if any
let saveAgain = false;   // edits arrived while one was in flight
let saveState = 'saved'; // saved | saving | error
let saveTries = 0;
let savedFlash = null;

function markDirty() { dirty = true; scheduleSave(); }
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { flushSave(); }, SAVE_DELAY);
  paintAutosave();
}
// Save now: used when a field is left, a sheet closes, or the page is about to go away.
function changedNow() { dirty = true; return flushSave(); }

// Only what differs from the saved board, and only what is valid: a half-typed row of
// numbers or an empty name waits (with its inline message) while everything else saves.
function pendingBody() {
  const b = data.board;
  const body = {};
  const name = draft.name.trim();
  if (name && name !== b.name) body.name = name;
  const grid = draft.grid.map((r) => r.map((c) => c.trim()));
  if (JSON.stringify(grid) !== JSON.stringify((b.grid || emptyGrid()).map((r) => r.map((c) => c || '')))) body.grid = grid;
  const w = digitsState(draft.winDigits);
  const l = digitsState(draft.loseDigits);
  if (w.ok && l.ok && (w.value === null) === (l.value === null)
    && (JSON.stringify(w.value) !== JSON.stringify(b.winDigits ?? null) || JSON.stringify(l.value) !== JSON.stringify(b.loseDigits ?? null))) {
    body.winDigits = w.value; body.loseDigits = l.value;
  }
  if (JSON.stringify(draft.payouts) !== JSON.stringify(normPayouts(b.payouts))) body.payouts = draft.payouts;
  return body;
}

async function flushSave({ keepalive = false } = {}) {
  clearTimeout(saveTimer);
  if (!draft || !data || locked()) return;
  if (saving) { saveAgain = true; return saving; }
  validate(); // shows (or clears) the inline problem under the numbers
  const body = pendingBody();
  if (!Object.keys(body).length) {
    // Nothing valid to send. Invalid fields keep `dirty` so the page warns before unload.
    dirty = !validate();
    if (!dirty) saveState = 'saved';
    paintAutosave();
    return;
  }
  const id = data.board.id;
  saveState = 'saving'; paintAutosave();
  saving = (async () => {
    try {
      const res = await api(`/admin/boards/${id}`, { method: 'PATCH', body, keepalive });
      // The PATCH returns the stored board without the computed label/lock fields: merge.
      data.board = { ...data.board, ...(res.board || {}) };
      saveTries = 0;
      dirty = Object.keys(pendingBody()).length > 0 || !validate();
      saveState = 'saved';
      paintAfterSave();
    } catch (e) {
      saveState = 'error';
      if (isReauth(e)) {
        // Payouts after the draw: confirm once, then this save runs again (saveAgain) as normal.
        paintAutosave();
        if (await confirmIdentity('change the payouts after the draw')) { saveAgain = true; saveState = 'idle'; return; }
        toast('Payout changes were not saved. Confirm your password to change payouts after the draw.', 'error');
        return;
      }
      if (e.code === 'locked' || e.status === 423) {
        toast('This board has locked, so edits can’t be saved any more.', 'error');
        await load(id); repaint();
        return;
      }
      if (e.status >= 400 && e.status < 500 && e.status !== 429) {
        // Something the server rejected: say so once; a later edit will try again.
        toast(errorText(e), 'error');
        return;
      }
      // Offline or a server hiccup: retry on a growing delay, never lose the edits.
      saveTries += 1;
      saveTimer = setTimeout(() => { flushSave(); }, Math.min(30_000, 1500 * 2 ** saveTries));
    } finally {
      saving = null;
      paintAutosave();
    }
  })();
  await saving;
  if (saveAgain) { saveAgain = false; return flushSave(); }
}

function autosaveText() {
  if (saveState === 'saving') return 'Saving…';
  if (saveState === 'error') return html`Couldn’t save. Retrying… <button class="btn btn-ghost btn-sm" data-action="retry-save">Retry now</button>`;
  if (dirty) return 'Saving…';
  return 'Saved';
}
function paintAutosave() {
  const el = document.getElementById('autosave');
  if (!el) return;
  mount(el, autosaveText());
  el.classList.toggle('is-error', saveState === 'error');
  el.classList.toggle('is-busy', saveState === 'saving' || dirty);
  // "Saved" shows for a moment after each save, then gets out of the way.
  clearTimeout(savedFlash);
  if (saveState === 'saved' && !dirty) { el.classList.add('is-shown'); savedFlash = setTimeout(() => el.classList.remove('is-shown'), 1500); }
  else el.classList.add('is-shown');
}
// After a save, refresh the parts of the page that read the saved board, without a full
// repaint (which would pull focus from the field being typed in).
function paintAfterSave() {
  const card = document.getElementById('setup-card');
  if (card) { const wrap = document.createElement('div'); mount(wrap, setupCard()); card.replaceWith(wrap.firstElementChild || wrap); }
  const sold = document.querySelector('.sold'); if (sold) updateSold();
  const draw = document.getElementById('step-draw'); if (draw) draw.className = `btn ${draft.winDigits.every((d) => d === '') ? 'btn-primary' : 'btn-secondary'} btn-sm`;
}

function repaint() {
  const main = document.getElementById('view');
  const sx = main.querySelector('.edit-scroll')?.scrollLeft || 0;
  const sy = window.scrollY;
  mount(main, tpl());
  const s = main.querySelector('.edit-scroll'); if (s) s.scrollLeft = sx;
  window.scrollTo(0, sy);
  paintLook();
}

export function onInput(t) {
  if (!draft) return;
  if (t.id === 'paste-names') { pasteCount(t.value); return; }
  if (t.closest && t.closest('#look-card')) { paintLook(); return; }
  if (t.name === 'boardName') { draft.name = t.value; markDirty(); }
  else if (t.classList.contains('name-in')) { draft.grid[+t.dataset.r][+t.dataset.c] = t.value; markDirty(); updateSold(); }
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
  } else if (t.dataset.rulePercent) {
    const r = draft.payouts.rules && draft.payouts.rules[t.dataset.rulePercent];
    if (r) { r.percent = Math.min(100, Math.max(1, Math.round(Number(t.value) || 1))); markDirty(); document.getElementById('pool-total').textContent = money(poolTotal()); }
  }
}

function repaintDup() {
  const box = document.getElementById('dup-box');
  if (box) mount(box, dupWarning());
}

function updateSold() {
  const el = document.querySelector('.sold');
  if (!el) return;
  const n = filledCount(draft.grid);
  el.textContent = `${n}/100 sold`;
  el.classList.toggle('is-full', n === 100);
}

export async function onChange(t, ctx) {
  if (t.dataset.actionChange === 'paste-file') {
    const file = t.files && t.files[0];
    if (!file) return;
    const text = await file.text();
    const box = document.getElementById('paste-names');
    if (box) { box.value = text.slice(0, 200_000); pasteCount(box.value); }
    t.value = '';
    return;
  }
  if (t.dataset && t.dataset.actionChange === 'rules-image') {
    const file = t.files && t.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast('That image is over 2 MB. Try a smaller one.', 'error'); t.value = ''; return; }
    const form = new FormData();
    form.append('image', file);
    try {
      await api(`/admin/boards/${data.board.id}/rules-image`, { method: 'POST', form });
      await reload();
      toast('Rules photo added.');
    } catch (e) { toast(errorText(e), 'error'); }
    return;
  }
  if (t.dataset && t.dataset.actionChange === 'sponsor-logo') {
    const file = t.files && t.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast('That image is over 2 MB. Try a smaller one.', 'error'); t.value = ''; return; }
    const form = new FormData();
    form.append('image', file);
    try {
      await api(`/admin/boards/${data.board.id}/sponsor-logo`, { method: 'POST', form });
      await reload();
      toast('Logo added.');
    } catch (e) { toast(errorText(e), 'error'); }
    return;
  }
  if (t.closest && t.closest('#look-card')) {
    if (t.name === 'customColor') { const r = t.form.querySelector('input[name="teamColor"]:checked'); if (r) r.checked = false; }
    t.form.querySelectorAll('.swatch').forEach((l) => l.classList.toggle('is-on', !!l.querySelector('input:checked') || (t.name === 'customColor' && l.classList.contains('is-custom'))));
    if (t.name === 'customColor') customPick = t.value;
    else customPick = null;
    paintLook();
    return;
  }
  if (t.classList && t.classList.contains('name-in')) { repaintDup(); changedNow(); return; }
  if (t.name === 'boardName' || (t.classList && t.classList.contains('digit')) || t.dataset.payAmount || t.dataset.rulePercent) { changedNow(); return; }
  if (t.dataset.payEnabled) {
    draft.payouts.rounds[t.dataset.payEnabled].enabled = t.checked;
    repaint(); changedNow();
  } else if (t.dataset.upsetEnabled || t.dataset.upsetMode || t.dataset.upsetPerPoint) {
    draft.payouts.rules = draft.payouts.rules || {};
    const card = t.closest('.payout-edit');
    const on = t.dataset.upsetEnabled ? t.checked : !!(draft.payouts.rules.upset && draft.payouts.rules.upset.enabled);
    if (on) {
      const prev = draft.payouts.rules.upset || { mode: 'diff', perPoint: 10 };
      const modeEl = card.querySelector('[data-upset-mode]'), ppEl = card.querySelector('[data-upset-per-point]');
      draft.payouts.rules.upset = { enabled: true, mode: (modeEl && modeEl.value) || prev.mode, perPoint: Math.min(1000, Math.max(1, Math.round(Number(ppEl && ppEl.value) || prev.perPoint))) };
    } else delete draft.payouts.rules.upset;
    if (!Object.keys(draft.payouts.rules).length) delete draft.payouts.rules;
    if (!t.dataset.upsetPerPoint) repaint();
    changedNow();
  } else if (t.dataset.ruleEnabled) {
    const rule = RULES.find((x) => x.key === t.dataset.ruleEnabled);
    draft.payouts.rules = draft.payouts.rules || {};
    if (t.checked) draft.payouts.rules[rule.key] = { enabled: true, percent: Number(t.closest('.payout-line').querySelector('[data-rule-percent]').value) || rule.percent };
    else delete draft.payouts.rules[rule.key];
    if (!Object.keys(draft.payouts.rules).length) delete draft.payouts.rules;
    repaint(); changedNow();
  } else if (t.dataset.actionChange === 'event') {
    await changeEvent(t);
  } else if (t.dataset.actionChange === 'game') {
    await changeGame(t);
  } else if (t.dataset.actionChange === 'import' && t.files && t.files[0]) {
    await importPhoto(t.files[0]);
    t.value = '';
  }
}

// Photo imports are capped per day (each is a paid model call). null = unknown.
function importsLeft() {
  const q = data.importQuota;
  return q ? Math.min(q.board, q.user) : null;
}
function importHint() {
  const q = data.importQuota;
  if (!q) return '';
  if (q.board === 0) return `This board has used its ${q.perBoard} photo imports for today. Type the rest of the names, or try again tomorrow.`;
  if (q.user === 0) return `You've used your ${q.perUser} photo imports for today. Try again tomorrow.`;
  const n = importsLeft();
  return `${n} photo import${n === 1 ? '' : 's'} left today${q.board <= q.user ? ' for this board' : ''}.`;
}

async function importPhoto(file) {
  if (file.size > 8 * 1024 * 1024) { toast('That photo is over 8 MB. Try a smaller one.', 'error'); return; }
  openSheet('Reading the board', html`<div class="loading"><span class="spinner" aria-hidden="true"></span>Reading names and numbers from your photo. This can take up to a minute.</div>`);
  const form = new FormData();
  form.append('image', file);
  try {
    const { draft: d, importQuota } = await api(`/admin/boards/${data.board.id}/import-image`, { method: 'POST', form });
    if (importQuota) data.importQuota = importQuota;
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
    repaint();
    validate();
    toast('Imported. Fix anything it misread; each change saves on its own.');
    markDirty();
  } catch (err) { closeSheet(); toast(errorText(err), 'error'); }
}

export async function onAction(action, el, ctx) {
  const id = data.board.id;
  if (action === 'check-feed') {
    await loadFeed(true);
  } else if (action === 'buy-adfree') {
    await buyAdFree();
  } else if (action === 'buy-branded') {
    await buyBranded();
  } else if (action === 'save' || action === 'retry-save') {
    saveTries = 0; await changedNow();
  } else if (action === 'draw') {
    const open = 100 - filledCount(draft.grid);
    const notes = [
      data.board.winDigits ? 'This replaces the numbers already drawn, and the new draw time is shown to everyone.' : '',
      open ? `${open} square${open === 1 ? ' is' : 's are'} still open. Most pools draw once every square is sold.` : '',
      'Anyone with the board open will see the numbers appear.',
    ].filter(Boolean).join(' ');
    if (!(await confirmDialog(notes, { ok: data.board.winDigits ? 'Draw again' : 'Draw numbers' }))) return;
    await flushSave();
    await api(`/admin/boards/${id}/randomize-digits`, { method: 'POST', body: {} });
    await load(id);
    drawAnim = true;
    repaint();
    haptic('draw');
    document.querySelector('.edit-scroll')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => { drawAnim = false; }, 4000);
    toast('Numbers drawn.');
  } else if (action === 'goto') {
    const el2 = document.getElementById(el.dataset.target);
    if (el2) { el2.scrollIntoView({ behavior: 'smooth', block: 'start' }); el2.classList.add('is-flash'); setTimeout(() => el2.classList.remove('is-flash'), 1200); }
  } else if (action === 'run-again') {
    sessionStorage.setItem('newBoardFrom', data.board.id);
    ctx.go('/boards');
  } else if (action === 'paste-list') {
    pasteSheet();
  } else if (action === 'merge') {
    draft.grid = mergeSpellings(draft.grid, el.dataset.key, el.dataset.name);
    repaint(); toast(`Now all “${el.dataset.name}”.`); await changedNow();
  } else if (action === 'show-share') {
    if (lastLink) shareSheet();
  } else if (action === 'copy-msg') {
    const msg = document.getElementById('share-msg')?.value || '';
    toast((await copyText(msg)) ? 'Message copied.' : 'Couldn’t copy. Press and hold the text to copy it.');
  } else if (action === 'print-qr') {
    printSign();
  } else if (action === 'new-link') {
    const gaps = missing();
    if (gaps.length && !(await confirmDialog(`This board isn’t finished: ${gaps.join(', ')}. People can open it now and will see your changes as you make them. Share anyway?`, { ok: 'Share anyway' }))) return;
    openSheet('New read-only link', html`
      <form data-form="new-link" class="form" novalidate>
        <label class="field"><span>Label (for you)</span><input name="label" maxlength="40" placeholder="e.g. Team parents group text"></label>
        <button class="btn btn-primary btn-block" type="submit">Create link</button>
      </form>`);
  } else if (action === 'text-link') {
    const url = el.dataset.url;
    // The group text already ends with the link; send it as the whole message.
    const msg = document.getElementById('share-msg')?.value || shareMessage({ boardName: data.board.name, eventName: ev().name, url, open: openCount(data.board.grid) });
    const body = msg.includes(url) ? msg : `${msg} ${url}`;
    const r = await shareLink({ title: data.board.name, text: body.replace(url, '').trim(), url });
    if (r === 'fallback') location.href = 'sms:?&body=' + encodeURIComponent(body);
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
  } else if (action === 'place-request') {
    await flushSave();
    const r = await api(`/admin/boards/${id}/requests/${el.dataset.id}/place`, { method: 'POST', body: el.dataset.paid ? { paid: true } : {} });
    await load(id);
    repaint();
    const cells = (r.request.cells || []).map((x) => `${x.r + 1}·${x.c + 1}`).join(', ');
    toast(`${r.request.name} placed on ${r.request.count} square${r.request.count === 1 ? '' : 's'} (${cells})${el.dataset.paid ? ', marked paid' : ''}.`);
    haptic('success');
  } else if (action === 'decline-request') {
    if (!(await confirmDialog('Decline this request? The person is not told; you may want to text them.', { ok: 'Decline' }))) return;
    await api(`/admin/boards/${id}/requests/${el.dataset.id}/decline`, { method: 'POST', body: {} });
    await load(id);
    repaint();
    toast('Request declined.');
  } else if (action === 'sidepot-remove') {
    await api(`/admin/boards/${data.board.id}/side-pot/${encodeURIComponent(el.dataset.name)}`, { method: 'DELETE' });
    await reload(); toast(`${el.dataset.name}’s number removed.`);
  } else if (action === 'remove-rules-image') {
    await api(`/admin/boards/${data.board.id}/rules-image`, { method: 'DELETE' });
    await reload();
    toast('Rules photo removed.');
  } else if (action === 'remove-logo') {
    await api(`/admin/boards/${data.board.id}/sponsor-logo`, { method: 'DELETE' });
    await reload(); toast('Logo removed.');
  } else if (action === 'delete-board') {
    if (!(await confirmDialog(`Delete “${data.board.name}”? This can’t be undone.`, { ok: 'Delete board', danger: true }))) return;
    try { await withReauth(() => api(`/admin/boards/${id}`, { method: 'DELETE' }), 'delete this board'); }
    catch (err) { if (err.code === 'cancelled') return; throw err; }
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
  if (form === 'new-link') {
    const link = await api(`/admin/boards/${data.board.id}/share-links`, { method: 'POST', body: { label: (f.label || '').trim() } });
    lastLink = { url: link.url, message: shareMessage({ boardName: data.board.name, eventName: ev().name, url: link.url, open: openCount(data.board.grid) }) };
    shareSheet();
    const keep = dirty ? draft : null;
    await load(data.board.id);
    if (keep) { draft = keep; dirty = true; }
    // repaint underneath without closing the sheet
    const main = document.getElementById('view'); const sy = window.scrollY; mount(main, tpl()); window.scrollTo(0, sy);
  }
  if (form === 'paste-list' && f.order === 'grid') {
    const g = parseGridPaste(f.names);
    if (!g) { toast('That doesn’t look like a 10 × 10 grid any more.', 'error'); return; }
    draft.grid = g.grid;
    let nums = '';
    const blank = (a) => a.every((d) => d === '');
    if (g.winDigits && g.loseDigits && blank(draft.winDigits) && blank(draft.loseDigits) && !data.board.locked) {
      draft.winDigits = g.winDigits.map(String); draft.loseDigits = g.loseDigits.map(String);
      nums = ' Numbers filled in from the sheet.';
    }
    closeSheet();
    repaint();
    toast(`Grid replaced: ${g.names} name${g.names === 1 ? '' : 's'} placed.${nums}`);
    await changedNow();
    return;
  }
  if (form === 'paste-list') {
    const entries = parseNameList(f.names);
    if (!entries.length) { toast('Paste at least one name.', 'error'); return; }
    const n = entries.reduce((s, e) => s + e.count, 0);
    const open = openCount(draft.grid);
    // Never overwrite: if the list is too long, say by how much and leave the sheet open to fix it.
    if (n > open) { toast(wontFitMessage(n, open), 'error'); return; }
    const r = placeNames(draft.grid, entries, { random: f.order !== 'order' });
    draft.grid = r.grid;
    closeSheet();
    repaint();
    toast(`Added ${r.placed} name${r.placed === 1 ? '' : 's'}. ${r.openAfter} open square${r.openAfter === 1 ? '' : 's'} left.`);
    await changedNow();
    return;
  }
  if (form === 'look') {
    const color = lookColor(el);
    const name = (f.sponsorName || '').trim();
    let url = (f.sponsorUrl || '').trim();
    if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;
    const errBox = el.querySelector('#look-error');
    const showErr = (msg) => { if (errBox) { errBox.textContent = msg; errBox.hidden = !msg; } };
    showErr('');
    if (url && !name) { showErr('Add the sponsor’s name too, or clear the website.'); return; }
    try {
      await api(`/admin/boards/${data.board.id}/look`, { method: 'PATCH', body: {
        teamColor: color || null,
        theme: f.theme || 'auto',
        sponsor: name ? { name, url: url || null } : null,
      } });
    } catch (err) {
      // Keep the reason next to the field: a toast is gone before anyone reads it.
      const fieldMsg = err && err.fields && (err.fields['sponsor.url'] || err.fields['sponsor.name'] || Object.values(err.fields)[0]);
      showErr(fieldMsg || errorText(err));
      throw err;
    }
    await reload();
    applyTeamColor(document.documentElement, data.board.teamColor);
    toast('Look saved.');
    return;
  }
  if (form === 'rules' || form === 'claims') {
    const errBox = el.querySelector(form === 'rules' ? '#rules-error' : '#claims-error');
    const showErr = (msg) => { if (errBox) { errBox.textContent = msg; errBox.hidden = !msg; } };
    showErr('');
    let body;
    if (form === 'rules') {
      let url = String(f.rulesUrl || '').trim();
      if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;
      body = { rulesText: String(f.rulesText || ''), rulesUrl: url || null };
    } else {
      body = { hideNames: f.hideNames || 'never', claimsCloseMin: Number(f.claimsCloseMin) || 0,
        comments: !!f.comments, sidePot: f.sidePotOn ? { enabled: true, amount: Math.max(0, Math.min(10000, Math.round(Number(f.sidePotAmount) || 0))) } : null };
    }
    try {
      await api(`/admin/boards/${data.board.id}/settings`, { method: 'PATCH', body });
    } catch (err) {
      const fieldMsg = err && err.fields && Object.values(err.fields)[0];
      showErr(fieldMsg || errorText(err));
      throw err;
    }
    await reload();
    toast(form === 'rules' ? 'House rules saved.' : 'Settings saved.');
    return;
  }
  if (form === 'broadcast') {
    const errBox = el.querySelector('#broadcast-error');
    const showErr = (msg) => { if (errBox) { errBox.textContent = msg; errBox.hidden = !msg; } };
    showErr('');
    const message = String(f.message || '').trim();
    if (!message) { showErr('Write the note first.'); return; }
    if (!(await confirmDialog(`Email this to everyone who signed up for updates on “${data.board.name}”?`, { ok: 'Send' }))) return;
    try {
      const r = await withReauth(() => api(`/admin/boards/${data.board.id}/updates/send`, { method: 'POST', body: { message } }), 'email everyone on this board');
      el.querySelector('textarea[name="message"]').value = '';
      toast(`Sent to ${r.sent}. ${r.left} more today.`);
    } catch (err) { if (err.code !== 'cancelled') showErr(errorText(err)); }
    return;
  }
  if (form === 'brand') {
    const errBox = el.querySelector('#brand-error');
    const showErr = (msg) => { if (errBox) { errBox.textContent = msg; errBox.hidden = !msg; } };
    showErr('');
    const prizes = {};
    for (const u of units()) prizes[String(u.key)] = String(f[`prize:${u.key}`] || '').trim();
    const label = String(f.ctaLabel || '').trim();
    let url = String(f.ctaUrl || '').trim();
    if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;
    if ((label && !url) || (url && !label)) { showErr('A button needs both its text and a link, or neither.'); return; }
    try {
      await api(`/admin/boards/${data.board.id}/brand`, { method: 'PATCH', body: {
        offer: String(f.offer || '').trim(), prizes, cta: label ? { label, url } : null, terms: String(f.terms || '').trim(),
      } });
    } catch (err) {
      const fieldMsg = err && err.fields && (err.fields['cta.url'] || Object.values(err.fields)[0]);
      showErr(fieldMsg || errorText(err));
      throw err;
    }
    await reload();
    toast('Business details saved.');
    return;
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
  const r0 = +t.dataset.r, c0 = +t.dataset.c;
  const rows = text.replace(/\r/g, '').split('\n').filter((l, i, a) => l !== '' || i < a.length - 1);
  // Names already on the board are never overwritten by a paste.
  if (rows.some((l) => l.includes('\t'))) {
    // A block copied from a spreadsheet keeps its shape, written into the open squares under it.
    const cells = [];
    rows.forEach((line, dr) => line.split('\t').forEach((cell, dc) => {
      const name = cell.trim().slice(0, 40);
      if (name) cells.push([r0 + dr, c0 + dc, name]);
    }));
    const blocked = cells.filter(([r, c]) => r > 9 || c > 9 || String(draft.grid[r][c] || '').trim());
    if (blocked.length) {
      toast(`${blocked.length} of these ${cells.length} names would land on a filled square or off the board. Clear those squares first, or paste the block somewhere else.`, 'error');
      return;
    }
    cells.forEach(([r, c, name]) => { draft.grid[r][c] = name; });
    repaint(); changedNow();
    return;
  }
  // A plain list: fill open squares in reading order from this square on, like "Paste a list".
  const entries = parseNameList(text);
  const n = entries.reduce((s, e) => s + e.count, 0);
  if (!n) return;
  const open = openCount(draft.grid);
  if (n > open) { toast(wontFitMessage(n, open), 'error'); return; }
  const r = placeNames(draft.grid, entries, { start: [r0, c0] });
  draft.grid = r.grid;
  repaint();
  toast(`Added ${r.placed} name${r.placed === 1 ? '' : 's'} to open squares. ${r.openAfter} left.`);
  changedNow();
}

function beforeUnload(e) {
  if (!dirty && !saving) return;
  flushSave({ keepalive: true });
  if (saveState === 'error') { e.preventDefault(); e.returnValue = ''; }
}
function onHide() { if (document.hidden) flushSave({ keepalive: true }); }

export function mounted() {
  loadFeed();
  applyTeamColor(document.documentElement, data.board.teamColor);
  paintLook();
  document.addEventListener('paste', onPaste);
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('beforeunload', beforeUnload);
}
export function unmount() {
  applyTeamColor(document.documentElement, null);
  lastLink = null;
  document.removeEventListener('paste', onPaste);
  document.removeEventListener('visibilitychange', onHide);
  window.removeEventListener('beforeunload', beforeUnload);
  flushSave({ keepalive: true }); // leaving the page never drops an edit
}
