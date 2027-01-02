// Playoff pick'em (#/p/<token>): the companion pool for the NFL postseason. Phase 1 is one
// pick per Wild Card game, each locking at kickoff; phase 2 is the bracket (divisional
// winners, conference champions, Super Bowl winner and total), locking at the first
// divisional kickoff. Entries are by name; the edit token stays in localStorage.
import { api } from '../api.js';
import { html, mount } from '../html.js';
import { fmtWhen, toast, errorText } from '../ui.js';
import { haptic, shareLink } from '../native.js';

export const name = 'pickem';
export const title = () => (data ? data.pool.name : 'Pick’em');
export const back = () => '/';

let data = null;
let token = null;
let draft = null; // picks being edited, from mine or empty
let tab = 'picks';
let pollTimer = null;

const KEY = () => 'pickem:' + token;
const saved = () => { try { return JSON.parse(localStorage.getItem(KEY()) || 'null'); } catch { return null; } };
const remember = (v) => { try { localStorage.setItem(KEY(), JSON.stringify(v)); } catch { /* private mode */ } };

async function load() {
  const s = saved();
  data = await api(`/pickem/${encodeURIComponent(token)}`, s && s.entryToken ? { headers: { 'X-Entry-Token': s.entryToken } } : {});
  const p = data.mine ? data.mine.picks : {};
  draft = { wc: { ...(p.wc || {}) }, div: { ...(p.div || {}) }, conf: [...(p.conf || [])], sb: p.sb ?? null, sbTotal: p.sbTotal ?? null };
}

export async function render({ params }) {
  token = params.token;
  await load();
  return tpl();
}

const conf = (abbr) => (data.schedule.field.find((t) => t.abbr === abbr) || {}).conf;
const teamOf = (abbr) => data.schedule.field.find((t) => t.abbr === abbr) || [...data.schedule.wc, ...data.schedule.div].flatMap((g) => [g.home, g.away]).find((t) => t && t.abbr === abbr) || { abbr, short: abbr };
const logo = (t) => (t && t.logo ? html`<img class="team-logo" src="${t.logo}" alt="" width="22" height="22">` : '');

function teamPick(group, id, t, chosen, dis, g) {
  const right = g && g.winner && g.winner === t.abbr, wrong = g && g.winner && g.winner !== t.abbr && chosen;
  return html`<label class="pick-team ${chosen ? 'is-on' : ''} ${right && chosen ? 'is-right' : ''} ${wrong ? 'is-wrong' : ''}">
    <input type="radio" name="${group}-${id}" value="${t.abbr}" ${chosen ? 'checked' : ''} ${dis ? 'disabled' : ''} data-pick-group="${group}" data-pick-id="${id}">
    ${logo(t)}<span class="pick-name">${t.seed ? html`<small class="num">${t.seed}</small> ` : ''}${t.short}</span>${t.score != null ? html`<span class="num pick-score">${t.score}</span>` : ''}
  </label>`;
}

function gameRow(group, g, picks) {
  const pick = picks[g.id];
  const dis = group === 'wc' ? g.locked : data.schedule.bracketLocked;
  return html`<li class="pick-game ${g.status === 'in' ? 'is-live' : ''}">
    <div class="pick-teams">${teamPick(group, g.id, g.away, pick === g.away.abbr, dis, g)}<span class="pick-at">at</span>${teamPick(group, g.id, g.home, pick === g.home.abbr, dis, g)}</div>
    <span class="fine">${g.status === 'post' ? `Final · ${g.winner} won` : g.status === 'in' ? html`<span class="live"><span class="live-dot" aria-hidden="true"></span>Live</span> · ${g.statusText || ''}` : g.locked ? 'Locked' : `Locks ${fmtWhen(g.date)}`}${!dis && !pick ? ' · no pick yet' : ''}</span>
  </li>`;
}

function picksTab() {
  const s = data.schedule;
  const mine = data.mine;
  const s0 = saved();
  const wcOpen = s.wc.some((g) => !g.locked);
  const bracketEditable = s.bracketOpen && !s.bracketLocked;
  const myDiv = Object.values(draft.div);
  const confChoices = (c) => s.field.filter((t) => myDiv.includes(t.abbr) && conferenceOf(t.abbr) === c);
  return html`
    <form class="pick-form" data-form="picks" novalidate>
      <div class="card">
        <label class="field"><span>Your name <span class="muted">(how you appear in the standings)</span></span>
          <input name="name" required maxlength="40" value="${mine ? mine.name : (s0 && s0.name) || ''}" ${mine ? 'readonly' : ''} placeholder="e.g. Dana R." autocomplete="name"></label>
        ${mine ? '' : html`<label class="field"><span>Email <span class="muted">(optional: a reminder before your picks lock and the final standings; only your organizer sees it)</span></span><input name="email" type="email" maxlength="254" autocomplete="email" inputmode="email"></label>`}
      </div>

      <h2 class="list-label">Wild Card <span class="label-aside fine">${s.wc.length ? `${s.wc.filter((g) => g.locked).length} of ${s.wc.length} locked` : 'Schedule not out yet'}</span></h2>
      ${s.wc.length ? html`<ul class="pick-list">${s.wc.map((g) => gameRow('wc', g, draft.wc))}</ul>` : html`<p class="hint">Wild Card matchups appear here once the regular season ends. Your picks open then, and each game locks at its kickoff.</p>`}

      <h2 class="list-label">Bracket <span class="label-aside fine">${!s.bracketOpen ? 'Opens after Wild Card weekend' : s.bracketLocked ? 'Locked' : `Locks ${fmtWhen(s.bracketDeadline)}`}</span></h2>
      ${!s.bracketOpen ? html`<p class="hint">Once the eight divisional teams are set, you pick the four divisional winners, the two conference champions, the Super Bowl winner and the total points, all before the first divisional kickoff.</p>` : html`
        <p class="fine">Divisional round</p>
        <ul class="pick-list">${s.div.map((g) => gameRow('div', g, draft.div))}</ul>
        <div class="card bracket-card">
          ${['AFC', 'NFC'].map((c) => html`<label class="field"><span>${c} champion</span>
            <select name="conf-${c}" ${bracketEditable ? '' : 'disabled'} data-conf="${c}">
              <option value="">${confChoices(c).length ? 'Pick one' : `Pick your ${c} divisional winners first`}</option>
              ${confChoices(c).map((t) => html`<option value="${t.abbr}" ${draft.conf.includes(t.abbr) ? 'selected' : ''}>${t.short}</option>`)}
            </select></label>`)}
          <label class="field"><span>Super Bowl winner</span>
            <select name="sb" ${bracketEditable ? '' : 'disabled'} data-sb="1">
              <option value="">Pick one</option>
              ${draft.conf.map((a) => html`<option value="${a}" ${draft.sb === a ? 'selected' : ''}>${teamOf(a).short}</option>`)}
            </select></label>
          <label class="field"><span>Super Bowl total points <span class="muted">(tiebreaker)</span></span>
            <input name="sbTotal" type="number" min="0" max="200" inputmode="numeric" value="${draft.sbTotal ?? ''}" ${bracketEditable ? '' : 'disabled'}></label>
          ${s.conf.length ? html`<p class="fine">Conference championships: ${s.conf.map((g) => `${g.away.short} at ${g.home.short}${g.winner ? ` · ${g.winner} won` : ''}`).join(' · ')}</p>` : ''}
          ${s.sb.length ? html`<p class="fine">Super Bowl: ${s.sb[0].away.short} vs ${s.sb[0].home.short}${s.sb[0].winner ? ` · ${s.sb[0].winner} won, ${s.sbTotal} total points` : ''}</p>` : ''}
        </div>`}

      <p class="field-error" id="picks-error" role="alert" hidden></p>
      ${wcOpen || bracketEditable ? html`<button class="btn btn-primary" type="submit">${mine ? 'Save picks' : 'Enter my picks'}</button>` : html`<p class="hint">${s.over ? 'The season is over. Thanks for playing.' : 'Nothing is open to pick right now.'}</p>`}
      ${mine ? html`<p class="fine">You’re in as <b>${mine.name}</b>. Your picks stay private until each one locks; this phone remembers you, so come back here to change them.</p>` : ''}
    </form>`;
}

function standingsTab() {
  const list = data.entries;
  const s = data.schedule;
  const me = data.mine ? data.mine.id : null;
  if (!list.length) return html`<div class="empty"><h2>No entries yet</h2><p>Be the first: make your picks and share the link.</p></div>`;
  return html`
    <ol class="list standings">
      ${list.map((e) => html`<li><span class="list-row static ${e.id === me ? 'is-me' : ''}">
        <span class="rank num">${e.rank}</span>
        <span class="list-main"><span class="list-title">${e.name}</span>
          <span class="list-meta">${e.correct} right · up to <span class="num">${e.max}</span> possible${e.tiebreak != null ? ` · total off by ${e.tiebreak}` : ''}</span></span>
        <span class="prize num">${e.points} pt${e.points === 1 ? '' : 's'}</span></span></li>`)}
    </ol>
    <p class="fine">${s.sbTotal != null ? 'Ties break on the closest Super Bowl total.' : 'Ties will break on the closest Super Bowl total.'} Points per correct pick: Wild Card ${data.pool.points.wc}, Divisional ${data.pool.points.div}, Conference ${data.pool.points.conf}, Super Bowl ${data.pool.points.sb}.</p>`;
}

function everyoneTab() {
  const s = data.schedule;
  const lockedWc = s.wc.filter((g) => g.locked);
  const cols = [...lockedWc.map((g) => ({ key: `wc:${g.id}`, label: `${g.away.abbr}–${g.home.abbr}`, get: (p) => p.wc[g.id] })),
    ...(s.bracketLocked ? [...s.div.map((g) => ({ key: `div:${g.id}`, label: `${g.away.abbr}–${g.home.abbr}`, get: (p) => p.div[g.id] })),
      { key: 'conf', label: 'Champs', get: (p) => (p.conf || []).join('/') }, { key: 'sb', label: 'SB', get: (p) => p.sb }, { key: 'tot', label: 'Total', get: (p) => p.sbTotal }] : [])];
  if (!cols.length) return html`<div class="empty"><h2>Nothing has locked yet</h2><p>Everyone’s picks show up here once each game kicks off.</p></div>`;
  return html`
    <div class="grid-scroll"><table class="picks-table">
      <thead><tr><th>Name</th>${cols.map((c) => html`<th>${c.label}</th>`)}<th>Pts</th></tr></thead>
      <tbody>${data.entries.map((e) => html`<tr><th>${e.name}</th>${cols.map((c) => { const v = c.get(e.picks); return html`<td class="num">${v == null || v === '' ? '—' : v}</td>`; })}<td class="num"><b>${e.points}</b></td></tr>`)}</tbody>
    </table></div>
    <p class="fine">Picks that haven’t locked yet stay private.</p>`;
}

const TABS = [['picks', 'My picks'], ['standings', 'Standings'], ['everyone', 'Everyone’s picks']];
function tpl() {
  const p = data.pool;
  const s = data.schedule;
  const phase = s.over ? 'Season over' : s.bracketLocked ? 'Bracket locked' : s.bracketOpen ? 'Bracket picks open' : s.wc.some((g) => !g.locked) ? 'Wild Card picks open' : s.wc.length ? 'Wild Card weekend' : 'Waiting for the schedule';
  return html`
    <section class="page pickem">
      <header class="page-head row">
        <div><p class="page-sub">Playoff pick’em</p><h1 class="page-title">${p.name}</h1><p class="page-sub">${p.seasonLabel} · ${phase} · <span class="num">${p.entries}</span> ${p.entries === 1 ? 'entry' : 'entries'}</p></div>
        <button class="btn btn-secondary btn-sm" data-action="share">Share</button>
      </header>
      <div class="segmented" role="tablist" aria-label="Pick’em sections">${TABS.map(([k, l]) => html`<button role="tab" class="seg ${tab === k ? 'is-on' : ''}" aria-selected="${tab === k ? 'true' : 'false'}" tabindex="${tab === k ? '0' : '-1'}" data-action="tab" data-tab="${k}">${l}</button>`)}</div>
      <div id="pickem-panel">${tab === 'picks' ? picksTab() : tab === 'standings' ? standingsTab() : everyoneTab()}</div>
    </section>`;
}

function repaint() {
  const el = document.getElementById('view');
  if (el) mount(el, tpl());
}

export function onChange(el) {
  if (el.dataset.pickGroup) { draft[el.dataset.pickGroup][el.dataset.pickId] = el.value; if (el.dataset.pickGroup === 'div') { draft.conf = draft.conf.filter((a) => Object.values(draft.div).includes(a)); if (!draft.conf.includes(draft.sb)) draft.sb = null; repaint(); } }
  else if (el.dataset.conf) { draft.conf = draft.conf.filter((a) => conferenceOf(a) !== el.dataset.conf); if (el.value) draft.conf.push(el.value); if (!draft.conf.includes(draft.sb)) draft.sb = null; repaint(); }
  else if (el.dataset.sb) draft.sb = el.value || null;
  else if (el.name === 'sbTotal') draft.sbTotal = el.value === '' ? null : Number(el.value);
}

export async function onAction(action, el) {
  if (action === 'tab') { tab = el.dataset.tab; repaint(); return; }
  if (action === 'share') {
    const url = `${location.origin}${location.pathname}#/p/${token}`;
    const r = await shareLink({ title: data.pool.name, text: `Make your playoff picks: ${data.pool.name}`, url });
    if (r === 'fallback') { try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch { toast(url); } }
  }
}

export async function onSubmit(form, el) {
  if (form !== 'picks') return;
  const errBox = el.querySelector('#picks-error');
  const showErr = (msg) => { if (errBox) { errBox.textContent = msg; errBox.hidden = !msg; } };
  showErr('');
  const f = Object.fromEntries(new FormData(el));
  const name = String(f.name || '').trim();
  if (name.length < 2) { showErr('Enter your name first.'); return; }
  const s = data.schedule;
  const picks = {};
  const openWc = Object.fromEntries(Object.entries(draft.wc).filter(([gid]) => s.wc.some((g) => g.id === gid && !g.locked)));
  if (Object.keys(openWc).length) picks.wc = openWc;
  if (s.bracketOpen && !s.bracketLocked) {
    if (Object.keys(draft.div).length) picks.div = draft.div;
    if (draft.conf.length) picks.conf = draft.conf;
    if (draft.sb) picks.sb = draft.sb;
    if (draft.sbTotal != null) picks.sbTotal = draft.sbTotal;
  }
  if (!Object.keys(picks).length) { showErr('Pick at least one game first.'); return; }
  const s0 = saved();
  const body = { name, picks };
  if (f.email) body.email = String(f.email).trim();
  if (s0 && s0.entryToken) body.entryToken = s0.entryToken;
  try {
    const r = await api(`/pickem/${encodeURIComponent(token)}/picks`, { method: 'POST', body });
    remember({ name, entryToken: r.entryToken });
    haptic('success');
    toast('Picks saved.');
    await load();
    repaint();
  } catch (err) { showErr(errorText(err)); }
}

// Conference by abbreviation, mirrored from the server (services/pickem.js).
const AFC = new Set(['BUF', 'MIA', 'NE', 'NYJ', 'BAL', 'CIN', 'CLE', 'PIT', 'HOU', 'IND', 'JAX', 'TEN', 'DEN', 'KC', 'LV', 'LAC']);
function conferenceOf(abbr) { return AFC.has(abbr) ? 'AFC' : 'NFC'; }

export function mounted() {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (document.hidden || tab === 'picks') return;
    try { await load(); repaint(); } catch { /* keep the page */ }
  }, 60e3);
}
export function unmount() { clearInterval(pollTimer); pollTimer = null; }
void conf;
