// My boards: every board you run or follow, with where it stands and what you've won.
// The list renders at once; each row's status fills in as its board loads.

import { api } from '../api.js';
import { html, mount } from '../html.js';
import { chevronIcon, money, fmtWhen, fmtDayLong, openSheet, closeSheet, toast, emblem, tabIcons, errorText, confirmDialog } from '../ui.js';
import { resolveTheme } from './board.js';
import { eventLine, startWord, loadEvents, eventList, eventSelect, rememberEvent, findEvent, defaultEventId } from '../events.js';
import { boardStatus, winningsFor, shareRouteFrom } from '../status.js';

export const name = 'boards';
export const title = 'My boards';

const MAX_STATUS = 12; // rows that load their status; the rest just link
let boards = [];

let groups = null;   // GET /api/admin/groups for admins, loaded with the page
let pickems = null;  // GET /api/admin/pickem: this user's playoff pick'em pools
let upcoming = null; // GET /api/events/upcoming, cached for the session
function loadUpcoming() {
  if (!upcoming) upcoming = api('/events/upcoming').then((r) => (r && Array.isArray(r.events) ? r.events : [])).catch(() => { upcoming = null; return []; });
  return upcoming;
}

export async function render({ state }) {
  const [res, , coming] = await Promise.all([api('/boards'), loadEvents(), loadUpcoming()]);
  groups = res.boards.filter((b) => b.role === 'admin').length >= 2 ? await api('/admin/groups').then((r) => r.groups || []).catch(() => []) : [];
  pickems = await api('/admin/pickem').then((r) => r.pools || []).catch(() => []);
  // Current pools first, so their status loads first; past pools are filed below them.
  boards = [...res.boards.filter((b) => !b.past), ...res.boards.filter((b) => b.past)];
  const current = boards.filter((b) => !b.past);
  const past = boards.filter((b) => b.past);
  const admin = current.filter((b) => b.role === 'admin');
  const following = current.filter((b) => b.role !== 'admin');
  return html`
    <section class="page">
      <header class="page-head row">
        <div><h1 class="page-title">My boards</h1>
          <p class="page-sub">Signed in as ${state.user.displayName}</p></div>
        ${boards.length ? html`<button class="btn btn-primary btn-sm" data-action="new-board">New board</button>` : ''}
      </header>
      ${boards.length === 0 ? emptyTpl() : ''}
      ${boards.length && !current.length ? newSeasonTpl(past) : ''}
      ${admin.length ? group('Boards you run', admin) : ''}
      ${following.length ? group('Boards you’re in', following) : ''}
      ${past.length ? pastGroup(past) : ''}
      ${groupsCard()}
      ${pickemCard()}
      ${comingUp(coming, boards)}
      ${practiceLine()}
    </section>`;
}

// Key sports events in the next 180 days, each a tap from a new board. Events a board of
// yours already follows this season are marked so you don't set up two.
function comingUp(list, mine) {
  if (!list || !list.length) return '';
  // Boards you already run this season, by event. More than one board per event is normal
  // (a work pool and a family pool), so this only names what exists next to the button.
  const have = new Map();
  for (const b of mine) if (b.role === 'admin' && !b.past) { const k = `${b.event}:${b.season}`; have.set(k, [...(have.get(k) || []), b]); }
  return html`
    <section class="card coming-up">
      <h2 class="card-title">Coming up</h2>
      <p class="hint">Key events in the next six months. Start a board early so names fill in before the first game.</p>
      <ul class="coming-list">
        ${list.map((e) => {
          const running = have.get(`${e.event}:${e.season}`) || [];
          return html`<li class="coming-row" data-sport="${e.sport}">
            <span class="coming-when"><b class="num">${e.daysOut === 0 ? 'Today' : e.daysOut === 1 ? 'Tomorrow' : `${e.daysOut} days`}</b><span>${fmtDayLong(e.startsAt)}${e.projected ? ' · est.' : ''}</span></span>
            <span class="coming-main"><b>${e.name}</b><span class="muted">${e.seasonLabel}${e.projected ? ` · ${e.startWord} time not posted yet` : ''}</span>
              ${running.length ? html`<span class="coming-have">You run ${running.length === 1 ? html`<a href="#/admin/b/${running[0].id}">${running[0].name}</a>` : html`${running.length} boards`} for this. Add another for a different group.</span>` : ''}</span>
            <button class="btn ${running.length ? 'btn-secondary' : 'btn-primary'} btn-sm" data-action="new-board" data-event="${e.event}">${running.length ? 'Start another' : 'Start a board'}</button>
          </li>`;
        })}
      </ul>
    </section>`;
}

// Every pool is over: nudge toward this season's board, with last season's as templates.
function newSeasonTpl(past) {
  const mine = past.some((b) => b.role === 'admin');
  return html`
    <div class="card">
      <h2 class="card-title">Ready for this season?</h2>
      <p class="hint">${mine
        ? 'Set up a new board in a few minutes. Start from one of your past pools to keep its names, look and payment setup.'
        : 'Your past pools are kept below. When your organizer shares this season’s link, open it to add the new board here.'}</p>
      ${mine ? html`<button class="btn btn-primary" data-action="new-board">Set up a board</button>` : ''}
    </div>`;
}

// Finished pools, collapsed unless they are all there is. Each stays viewable, and its
// share link keeps working, so results and winnings can be checked at any time.
function pastGroup(list) {
  return html`
    <details class="past-pools" open>
      <summary class="list-label">Past pools <span class="label-aside"><span class="num">${list.length}</span>
        <span class="when-closed">· Show</span><span class="when-open">· Hide</span></span></summary>
      <p class="hint">Finished boards stay here with their results. Open one for the full standings, the activity log and the keepsakes.</p>
      ${rows(list)}
    </details>`;
}

function emptyTpl() {
  return html`
    <div class="empty-split">
      <form class="card" data-form="open-link" novalidate>
        <h2 class="card-title">In someone’s pool?</h2>
        <p class="hint">Open the link your organizer sent while you’re signed in, then tap “Save to my boards”. Or paste it here.</p>
        <div class="inline-form">
          <label class="sr-only" for="board-link">Board link</label>
          <input id="board-link" name="link" type="url" inputmode="url" placeholder="Paste the board link" autocomplete="off">
          <button class="btn btn-secondary btn-sm" type="submit">Open</button>
        </div>
      </form>
      <div class="card">
        <h2 class="card-title">Running a pool?</h2>
        <p class="hint">Set up a board in a few minutes: paste your names, draw the numbers and share one link.</p>
        <div class="btn-row"><button class="btn btn-primary" data-action="new-board">Set up a board</button>
          <button class="btn btn-secondary" data-action="practice">Try a practice board</button></div>
        <p class="fine">A practice board is last season’s Super Bowl with made-up names, so you can see a finished pool first.</p>
      </div>
    </div>`;
}

// Playoff pick'em (docs/API.md "Pick'em"): a companion pool for the NFL postseason. Shown from
// December through the Super Bowl, and whenever the user already runs one.
function pickemSeason() {
  const m = new Date().getMonth();
  return m === 11 || m === 0 || m === 1;
}
function pickemCard() {
  if (!pickems || (!pickems.length && !pickemSeason())) return '';
  return html`
    <section class="card pickem-card">
      <div class="card-head"><h2 class="card-title">Playoff pick’em</h2><button class="btn btn-secondary btn-sm" data-action="new-pickem">New pick’em</button></div>
      <p class="hint">Something for your group between Wild Card weekend and the Super Bowl board: everyone picks each Wild Card game, then the bracket. Points by round, standings by themselves, one link.</p>
      ${pickems.length ? html`<ul class="list">
        ${pickems.map((p) => html`<li><span class="list-row static">
          <span class="list-main"><span class="list-title">${p.name}</span>
            <span class="list-meta">${p.season}–${String(p.season + 1).slice(2)} NFL playoffs · ${p.entries} ${p.entries === 1 ? 'entry' : 'entries'}</span></span>
          <span class="btn-row tight">
            <a class="btn btn-ghost btn-sm" href="#/p/${p.token}">Open</a>
            <button class="btn btn-secondary btn-sm" data-action="share-pickem" data-url="${p.url}" data-name="${p.name}">Share</button>
            <button class="btn btn-ghost btn-sm" data-action="delete-pickem" data-id="${p.id}" data-name="${p.name}">Delete</button>
          </span></span></li>`)}
      </ul>` : ''}
    </section>`;
}

// Group standings (docs/API.md "Groups"): several boards you run under one public leaderboard.
function groupsCard() {
  const mine = boards.filter((b) => b.role === 'admin');
  if (mine.length < 2) return '';
  return html`
    <section class="card groups-card">
      <div class="card-head"><h2 class="card-title">Group standings</h2><button class="btn btn-secondary btn-sm" data-action="new-group">New group</button></div>
      <p class="hint">Put several of your boards under one link and everyone sees who is ahead across all of them, by name. Good for a family or office that runs a pool for each event.</p>
      ${groups.length ? html`<ul class="list">
        ${groups.map((g) => html`<li><span class="list-row static">
          <span class="list-main"><span class="list-title">${g.name}</span>
            <span class="list-meta">${g.boardIds.length} board${g.boardIds.length === 1 ? '' : 's'} · ${g.boardIds.map((id) => (boards.find((b) => b.id === id) || {}).name).filter(Boolean).join(', ')}</span></span>
          <span class="btn-row tight">
            <a class="btn btn-ghost btn-sm" href="#/g/${g.token}">Open</a>
            <button class="btn btn-secondary btn-sm" data-action="share-group" data-url="${g.url}" data-name="${g.name}">Share</button>
            <button class="btn btn-ghost btn-sm" data-action="edit-group" data-id="${g.id}">Edit</button>
          </span></span></li>`)}
      </ul>` : ''}
    </section>`;
}

function groupSheet(g) {
  const mine = boards.filter((b) => b.role === 'admin');
  const chosen = new Set(g ? g.boardIds : mine.filter((b) => !b.past && !b.practice).map((b) => b.id));
  openSheet(g ? 'Edit group' : 'New group', html`
    <form data-form="group" class="form" novalidate data-id="${g ? g.id : ''}">
      <label class="field"><span>Group name</span><input name="name" required maxlength="60" value="${g ? g.name : ''}" placeholder="e.g. Slyder family pools" autofocus></label>
      <fieldset class="choice-list"><legend class="field-legend">Boards in the group</legend>
        ${mine.map((b) => html`<label class="choice"><input type="checkbox" name="board" value="${b.id}" ${chosen.has(b.id) ? 'checked' : ''}><span><b>${b.name}</b><span class="muted">${eventLine(b.event, b.seasonLabel) || b.season}${b.past ? ' · finished' : ''}${b.practice ? ' · practice' : ''}</span></span></label>`)}
      </fieldset>
      <p class="field-error" id="group-error" role="alert" hidden></p>
      <div class="btn-row">
        <button class="btn btn-primary" type="submit">${g ? 'Save' : 'Create group'}</button>
        ${g ? html`<button class="btn btn-danger" type="button" data-action="delete-group" data-id="${g.id}">Delete</button>` : ''}
      </div>
    </form>`);
}

// A one-line offer of a practice board, for people who have boards but have never seen one finish.
function practiceLine() {
  if (!boards.length || boards.some((b) => b.practice) || boards.some((b) => b.past)) return '';
  return html`<p class="fine practice-line">Curious how a finished pool looks? <button class="btn btn-ghost btn-sm" data-action="practice">Try a practice board</button></p>`;
}

function group(label, list) {
  return html`
    <h2 class="list-label">${label} <span class="label-aside"><span class="num">${list.length}</span></span></h2>
    ${rows(list)}`;
}

// A round sport badge for a board row: the themed emblem, or a plain grid for classic boards.
function rowBadge(b) {
  const sport = resolveTheme(b.theme, b.sport);
  return html`<span class="list-badge ${sport ? 'has-emblem' : ''}" aria-hidden="true">${sport ? emblem(sport) : tabIcons.grid()}</span>`;
}

function rows(list) {
  return html`
    <ul class="list">
      ${list.map((b) => html`
        <li><a class="list-row board-row ${b.past ? 'is-settled' : ''}" href="#/b/${b.id}">
          ${rowBadge(b)}
          <span class="list-main">
            <span class="list-title">${b.name}</span>
            <span class="list-meta">${eventLine(b.event, b.seasonLabel) || b.season}${b.kind === 'branded' ? (b.branded ? ' · Branded' : ' · Branded · preview') : ''}${b.practice ? ' · Practice' : b.past && b.role === 'admin' ? ' · you ran it' : ''}</span>
            <span class="board-status" data-status-for="${b.id}">${b.past
              ? html`<span class="status is-final">Final</span>`
              : html`<span class="status is-quiet">Loading…</span>`}</span>
          </span>
          ${chevronIcon()}
        </a></li>`)}
    </ul>`;
}

// One line per board: a status chip, then money. Organizers see the pool; players see their winnings.
function statusTpl(b, view) {
  const s = b.past ? { key: 'final' } : boardStatus(view);
  const chip = {
    setup: html`<span class="status is-setup"><span>Setting up · <span class="num">${s.filled}</span>/100 sold${s.drawn ? '' : ' · not drawn'}</span></span>`,
    ready: html`<span class="status is-ready">Ready · ${startWord(b.event)} ${fmtWhen(s.at)}</span>`,
    live: html`<span class="status is-live"><span class="live-dot" aria-hidden="true"></span>Live now</span>`,
    playing: html`<span class="status">Next game ${fmtWhen(s.at)}</span>`,
    final: html`<span class="status is-final">Final</span>`,
  }[s.key];
  let money_ = '';
  if (b.past) {
    // A finished pool: who came out on top, and what the viewer's own name took home.
    const top = (view.leaderboard || [])[0];
    const nm = b.role === 'admin' ? '' : (localStorage.getItem('find:' + b.id) || '');
    const w = nm ? winningsFor(view, nm) : null;
    money_ = html`<span class="status-money">${top
      ? html`Top winner <b>${top.name}</b> · <b class="num prize">${money(top.total)}</b>${(view.leaderboard || []).length > 1 ? html` · <span class="num">${view.leaderboard.length}</span> winners` : ''}`
      : 'No payouts were won'}${w && w.total ? html` · you won <b class="num prize">${money(w.total)}</b>` : ''}</span>`;
  } else if (b.role === 'admin') {
    money_ = html`<span class="status-money">${money(view.totals.paid)} of ${money(view.totals.pool)} paid</span>`;
  } else {
    const nm = localStorage.getItem('find:' + b.id) || '';
    const w = winningsFor(view, nm);
    money_ = w
      ? html`<span class="status-money"><b>${nm.trim()}</b> · <b class="num prize">${money(w.total)}</b> won</span>`
      : html`<span class="status-money is-quiet">Open it and pick your name to track your winnings</span>`;
  }
  return html`${chip}${money_}`;
}

export function mounted() {
  const again = sessionStorage.getItem('newBoardFrom');
  if (again) {
    sessionStorage.removeItem('newBoardFrom');
    onAction('new-board', null);
    const sel = document.querySelector('select[name="template"]');
    if (sel && [...sel.options].some((o) => o.value === again)) {
      sel.value = again;
      onChange(sel);
      const name = document.querySelector('form[data-form="new-board"] input[name="name"]');
      const src = boards.find((b) => b.id === again);
      if (name && src) { name.value = nextName(src.name); name.select(); }
    }
  }
  boards.slice(0, MAX_STATUS).forEach(async (b) => {
    const el = document.querySelector(`[data-status-for="${b.id}"]`);
    if (!el) return;
    try {
      const view = await api(`/boards/${encodeURIComponent(b.id)}/view`);
      const cur = document.querySelector(`[data-status-for="${b.id}"]`);
      if (cur) mount(cur, statusTpl(b, view));
    } catch {
      mount(el, html`<span class="status is-quiet">Status unavailable right now</span>`);
    }
  });
}

// "Boosters 2026" → "Boosters 2027"; otherwise append the coming year.
function nextName(name) {
  const y = new Date().getFullYear();
  const m = /^(.*?)(\d{4})(\D*)$/.exec(name);
  if (m) return `${m[1]}${Number(m[2]) + 1}${m[3]}`.slice(0, 60);
  return `${name} ${y + 1}`.slice(0, 60);
}

export async function onAction(action, el, ctx) {
  if (action === 'new-pickem') {
    openSheet('New playoff pick’em', html`
      <form data-form="pickem" class="form" novalidate>
        <label class="field"><span>Name</span><input name="name" required maxlength="60" placeholder="e.g. Office playoff pick’em" autofocus></label>
        <p class="hint">Points per correct pick: Wild Card 1, Divisional 2, Conference 3, Super Bowl 4. Ties break on the Super Bowl total.</p>
        <p class="field-error" id="pickem-error" role="alert" hidden></p>
        <button class="btn btn-primary" type="submit">Create</button>
      </form>`);
    return;
  }
  if (action === 'delete-pickem') {
    if (!(await confirmDialog(`Delete “${el.dataset.name}” and everyone’s picks?`, { ok: 'Delete', danger: true }))) return;
    await api(`/admin/pickem/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' });
    toast('Pick’em deleted.'); ctx.go('/boards');
    return;
  }
  if (action === 'share-pickem') {
    const { shareLink } = await import('../native.js');
    const r = await shareLink({ title: el.dataset.name, text: `Make your playoff picks: ${el.dataset.name}`, url: el.dataset.url });
    if (r === 'fallback') { try { await navigator.clipboard.writeText(el.dataset.url); toast('Link copied.'); } catch { toast(el.dataset.url); } }
    return;
  }
  if (action === 'new-group') { groupSheet(null); return; }
  if (action === 'edit-group') { groupSheet(groups.find((g) => g.id === el.dataset.id)); return; }
  if (action === 'delete-group') {
    await api(`/admin/groups/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' });
    closeSheet(); toast('Group deleted.'); ctx.go('/boards');
    return;
  }
  if (action === 'share-group') {
    const { shareLink } = await import('../native.js');
    const r = await shareLink({ title: `${el.dataset.name} standings`, text: `${el.dataset.name}: who’s ahead across our pools`, url: el.dataset.url });
    if (r === 'fallback') { try { await navigator.clipboard.writeText(el.dataset.url); toast('Link copied.'); } catch { toast(el.dataset.url); } }
    return;
  }
  if (action === 'practice') {
    if (el) el.disabled = true;
    try {
      const r = await api('/admin/boards/practice', { method: 'POST' });
      toast(r.existing ? 'Here’s your practice board.' : 'Practice board ready: last season’s game, made-up names.');
      ctx.go(`/b/${r.board.id}`);
    } finally { if (el) el.disabled = false; }
    return;
  }
  if (action === 'new-board') {
    const preset = el && el.dataset.event;
    const mine = boards.filter((b) => b.role === 'admin');
    openSheet('New board', html`
      <form data-form="new-board" class="form" novalidate>
        <fieldset class="kind-picks"><legend class="sr-only">Board type</legend>
          <label class="kind-pick"><input type="radio" name="kind" value="pool" checked data-action-change="kind"><span><b>Pool</b><span class="muted">Friends, family, a team fundraiser. Money is settled outside the app.</span></span></label>
          <label class="kind-pick"><input type="radio" name="kind" value="branded" data-action-change="kind"><span><b>Branded board for a business</b><span class="muted">A bar, restaurant or dealership runs it with their logo, an offer on every square and prizes they supply. No money changes hands.</span></span></label>
        </fieldset>
        <label class="field"><span>Board name</span>
          <input name="name" required maxlength="60" placeholder="e.g. Hornets Boosters Super Bowl" autofocus></label>
        <label class="field" id="new-board-business" hidden><span>Business name</span>
          <input name="business" maxlength="40" placeholder="e.g. Tony’s Pizza"></label>
        ${mine.length ? html`<label class="field"><span>Start from</span>
          <select class="select" name="template" data-action-change="template">
            <option value="">A blank board</option>
            ${mine.map((b) => html`<option value="${b.id}" data-event="${b.event}">${b.name} · ${eventLine(b.event, b.seasonLabel) || b.season}</option>`)}
          </select></label>` : ''}
        ${eventList().length ? html`<label class="field"><span>Event</span>${eventSelect({ id: 'new-board-event', selected: preset || undefined, action: 'new-event' })}</label>` : ''}
        <div id="new-board-game">${gamePicker(preset)}</div>
        <p class="hint" id="new-board-hint">${mine.length
          ? 'Starting from a board copies its names, look, payment setup, house rules and claim settings, and its payouts when the event is the same. Numbers are drawn fresh and nobody is marked paid.'
          : 'You’ll be the admin. Names, numbers and payouts can change until the first game starts.'}</p>
        <button class="btn btn-primary btn-block" type="submit">Create board</button>
      </form>`);
  }
}

// For single-game events (an NFL game, a bowl, a CFP game) the new board picks its game here,
// so a bar can set up "Texans at Eagles" in one step. Games already kicked off can't be picked.
function gamePicker(eventId) {
  const sel = document.getElementById('new-board-event');
  const e = findEvent(eventId || (sel && sel.value) || defaultEventId());
  if (!e || !e.singleGame) return '';
  const opts = (e.gameOptions || []).filter((g) => g.status === 'pre');
  if (!opts.length) return html`<p class="hint">ESPN hasn’t listed upcoming games for this event yet. You can pick the game on the board’s Setup page once it does.</p>`;
  const label = (g) => `${g.title || g.roundLabel || 'Game'} · ${g.teams} · ${fmtWhen(g.date, { dateOnly: g.timeValid === false })}`;
  const groups = [...new Set(opts.map((g) => g.roundLabel || ''))];
  const option = (g) => html`<option value="${g.id}">${label(g)}</option>`;
  const body = opts.length > 12 && groups.length > 1
    ? groups.map((r) => html`<optgroup label="${r || 'Games'}">${opts.filter((g) => (g.roundLabel || '') === r).map(option)}</optgroup>`)
    : opts.map(option);
  return html`<label class="field"><span>Game</span><select class="select" name="gameId">${body}</select></label>`;
}

// Picking a template points the event at the template's event (it can still be changed),
// unless that event has already started: then the event stays as it was.
export function onChange(el) {
  if (el.dataset.actionChange === 'new-event') {
    const slot = document.getElementById('new-board-game');
    if (slot) mount(slot, gamePicker(el.value));
    return;
  }
  if (el.dataset.actionChange === 'kind') {
    const biz = document.getElementById('new-board-business');
    const branded = el.value === 'branded' && el.checked;
    if (biz) { biz.hidden = !branded; biz.querySelector('input').required = branded; }
    const hint = document.getElementById('new-board-hint');
    if (hint && branded) hint.textContent = 'A branded board is free to set up and preview. Activate it before the event to remove the preview banner; activation also makes it ad-free.';
    return;
  }
  if (el.dataset.actionChange !== 'template') return;
  const opt = el.selectedOptions[0];
  const ev = document.getElementById('new-board-event');
  if (!ev || !opt || !opt.dataset.event) return;
  const target = ev.querySelector(`option[value="${opt.dataset.event}"]`);
  if (target && !target.disabled) { ev.value = opt.dataset.event; const slot = document.getElementById('new-board-game'); if (slot) mount(slot, gamePicker(ev.value)); }
}

export async function onSubmit(form, el, ctx) {
  const f = Object.fromEntries(new FormData(el));
  if (form === 'pickem') {
    const errBox = el.querySelector('#pickem-error');
    const showErr = (msg) => { if (errBox) { errBox.textContent = msg; errBox.hidden = !msg; } };
    if (String(f.name || '').trim().length < 2) { showErr('Give it a name.'); return; }
    try {
      const r = await api('/admin/pickem', { method: 'POST', body: { name: String(f.name).trim() } });
      closeSheet(); toast('Pick’em created. Share its link from the card.');
      ctx.go(`/p/${r.pool.token}`);
    } catch (err) { showErr(errorText(err)); }
    return;
  }
  if (form === 'group') {
    const errBox = el.querySelector('#group-error');
    const showErr = (msg) => { if (errBox) { errBox.textContent = msg; errBox.hidden = !msg; } };
    const ids = [...el.querySelectorAll('input[name="board"]:checked')].map((i) => i.value);
    if (String(f.name || '').trim().length < 2) { showErr('Give the group a name.'); return; }
    if (!ids.length) { showErr('Pick at least one board.'); return; }
    const id = el.dataset.id;
    try {
      const body = { name: String(f.name).trim(), boardIds: ids };
      const r = id ? await api(`/admin/groups/${encodeURIComponent(id)}`, { method: 'PATCH', body }) : await api('/admin/groups', { method: 'POST', body });
      closeSheet();
      toast(id ? 'Group saved.' : 'Group created. Share its link from the card.');
      void r;
      ctx.go('/boards');
    } catch (err) { showErr(errorText(err)); }
    return;
  }
  if (form === 'open-link') {
    const to = shareRouteFrom(f.link);
    if (!to) throw new Error('That doesn’t look like a board link. It should contain “#/s/” followed by a long code.');
    ctx.go(to);
  }
  if (form === 'new-board') {
    const body = { name: String(f.name || '').trim() };
    if (f.event) body.event = String(f.event);
    if (f.gameId) body.gameId = String(f.gameId);
    if (f.template) body.templateId = String(f.template);
    if (f.kind === 'branded') {
      body.kind = 'branded';
      const business = String(f.business || '').trim();
      if (!business) throw new Error('Add the business name.');
      body.business = business;
    }
    const res = await api('/admin/boards', { method: 'POST', body });
    if (body.event) rememberEvent(body.event);
    closeSheet();
    await ctx.refreshUser(); // creating a board makes you an admin
    toast(body.templateId ? 'Board created from your template. Draw the numbers when you’re ready.' : 'Board created.');
    ctx.go(`/admin/b/${(res.board || res).id}`);
  }
}
