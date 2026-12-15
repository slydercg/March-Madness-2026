// Read-only board view: Scores · Grid · Standings · Payouts · Activity.
// Used for signed-in viewers/admins (#/b/:id) and share links (#/s/:token).

import { api } from '../api.js';
import { html, mount } from '../html.js';
import {
  money, unitName, axes, fmtDayLong, fmtTime, dayKey, relTime, openSheet, toast,
  tabIcons, liveDot, errorText,
} from '../ui.js';
import { boardEvent } from '../events.js';

export const name = 'board';
export const back = (p) => (p.shareToken ? null : '/boards');
export const title = () => (view ? view.board.name : '');

const TABS = [
  ['scores', 'Scores'], ['grid', 'Grid'], ['standings', 'Standings'], ['payouts', 'Payouts'], ['activity', 'Activity'],
];

let view = null;          // last BoardView
let shareToken = null;
let tab = 'scores';
let selectedDay = null;
let findName = '';
let pollTimer = null;

const ev = () => boardEvent(view);
const quarters = () => ev().scoring === 'quarters';
const units = () => ev().payoutUnits || [];
const keyOf = (r) => String(r.payoutKey ?? r.round);

async function load(params) {
  if (params.shareToken) {
    shareToken = params.shareToken;
    sessionStorage.setItem('shareToken', shareToken);
    return api('/share/view', { shareToken });
  }
  shareToken = null;
  return api(`/boards/${encodeURIComponent(params.id)}/view`);
}

export async function render({ params, state }) {
  const fresh = await load(params);
  if (!view || view.board.id !== fresh.board.id) {
    tab = sessionStorage.getItem('tab:' + fresh.board.id) || 'scores';
    selectedDay = null;
    findName = localStorage.getItem('find:' + fresh.board.id) || '';
  }
  view = fresh;
  return shell(state);
}

function shell(state) {
  const b = view.board;
  const e = ev();
  const season = b.seasonLabel || e.seasonLabel || '';
  const canSave = view.role === 'link' && state.user && !(state.followed || {})[b.id];
  return html`
    <section class="board">
      <header class="board-head">
        <div class="board-head-main">
          <h1 class="board-title">${b.name}</h1>
          <p class="board-meta">
            ${season ? html`${season} · ` : ''}
            ${b.locked ? `Locked at ${e.startWord || 'start'}`
              : b.tipoff ? html`Locks at ${e.startWord || 'start'}, ${fmtDayLong(b.tipoff)} ${fmtTime(b.tipoff)}` : ''}
            ${view.totals.gamesLive ? html` · ${liveDot()}` : ''}
          </p>
        </div>
        ${view.role === 'admin' ? html`<a class="btn btn-secondary btn-sm" href="#/admin/b/${b.id}">Edit</a>` : ''}
        ${canSave ? html`<button class="btn btn-primary btn-sm" data-action="follow">Save to my boards</button>` : ''}
      </header>
      ${view.role === 'link' && !state.user ? html`
        <p class="banner">You’re viewing a read-only link. <a href="#/signup">Create an account</a> to keep this board in one place.</p>` : ''}
      ${myStrip()}
      <div class="segmented tabs-wide" role="tablist" aria-label="Board sections">
        ${TABS.map(([k, label]) => html`<button role="tab" aria-selected="${tab === k}" class="seg ${tab === k ? 'is-on' : ''}" data-action="tab" data-tab="${k}">${label}</button>`)}
      </div>
      <div id="tab-panel" role="tabpanel">${panel()}</div>
      <nav class="tabbar" aria-label="Board sections">
        ${TABS.map(([k, label]) => html`
          <button class="tabbar-btn ${tab === k ? 'is-on' : ''}" aria-current="${tab === k ? 'page' : 'false'}" data-action="tab" data-tab="${k}">
            ${tabIcons[k]()}<span>${label}</span></button>`)}
      </nav>
    </section>`;
}

// "Your squares" strip — driven by the remembered Find-my-name value.
function myStrip() {
  if (!findName) return '';
  const q = findName.toLowerCase();
  const squares = view.board.grid.flat().filter((n) => n && n.toLowerCase().includes(q)).length;
  const lb = view.leaderboard.filter((r) => r.name.toLowerCase().includes(q));
  const total = lb.reduce((s, r) => s + r.total, 0);
  const wins = lb.reduce((s, r) => s + r.wins, 0);
  return html`
    <div class="mystrip">
      <span class="mystrip-name">${findName}</span>
      <span class="mystrip-stat"><b class="num">${squares}</b> square${squares === 1 ? '' : 's'}</span>
      <span class="mystrip-stat"><b class="num">${wins}</b> win${wins === 1 ? '' : 's'}</span>
      <span class="mystrip-stat"><b class="num">${money(total)}</b> won</span>
    </div>`;
}

function panel() {
  if (tab === 'grid') return gridTab();
  if (tab === 'standings') return standingsTab();
  if (tab === 'payouts') return payoutsTab();
  if (tab === 'activity') return activityTab();
  return scoresTab();
}

const resultFor = (gameId) => view.results.find((r) => r.gameId === gameId);

// ── Scores ────────────────────────────────────────────────────────────────
function noGames() {
  // The opening round's name and size change by season (First Four, Opening Round, ...): read it from the event.
  const first = units()[0];
  return ev().id === 'ncaam'
    ? html`<div class="empty"><h2>No games yet</h2><p>The bracket is announced on Selection Sunday. Games appear here automatically${first ? html`, starting with the ${first.label}` : ''}.</p></div>`
    : html`<div class="empty"><h2>No games yet</h2><p>The schedule isn’t published yet. Games appear here automatically as soon as ESPN lists them.</p></div>`;
}

function scoresTab() {
  const games = view.games || [];
  if (!games.length) return noGames();
  if (quarters()) return quartersTab(games);
  const days = [...new Set(games.map((g) => dayKey(g.date)))].sort();
  const today = dayKey(new Date().toISOString());
  if (!selectedDay || !days.includes(selectedDay)) {
    const live = games.find((g) => g.status === 'in');
    selectedDay = live ? dayKey(live.date) : days.find((d) => d >= today) || days[days.length - 1];
  }
  const dayGames = games.filter((g) => dayKey(g.date) === selectedDay);
  const byRound = {};
  for (const g of dayGames) (byRound[g.round ?? 'x'] ||= []).push(g);
  const order = { in: 0, pre: 1, post: 2 };
  const pay = view.board.payouts.rounds;
  return html`
    <div class="daypicker" role="tablist" aria-label="Game days">
      ${days.map((d) => {
        const dt = new Date(d + 'T12:00:00');
        return html`<button role="tab" aria-selected="${d === selectedDay}" class="day ${d === selectedDay ? 'is-on' : ''} ${d === today ? 'is-today' : ''}" data-action="day" data-day="${d}">
          <span class="day-dow">${d === today ? 'Today' : dt.toLocaleDateString('en-US', { weekday: 'short' })}</span>
          <span class="day-num num">${dt.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })}</span>
        </button>`;
      })}
    </div>
    ${Object.keys(byRound).sort((a, b) => Number(a) - Number(b)).map((rk) => html`
      <h2 class="list-label">${rk === 'x' ? 'Games' : unitName(ev(), rk)}${rk !== 'x' && pay[rk]?.enabled ? html` <span class="label-aside">${money(pay[rk].amount)} a game</span>` : ''}</h2>
      <ul class="games">
        ${byRound[rk].sort((a, b) => order[a.status] - order[b.status] || new Date(a.date) - new Date(b.date)).map((g) => gameRow(g))}
      </ul>`)}`;
}

// Super Bowl style: one game, paid at the end of each quarter.
const SHORT_UNIT = { q1: 'Q1', q2: 'Halftime', q3: 'Q3', final: 'Final' };
const PERIODS = { q1: 1, q2: 2, q3: 3 };

function quartersTab(games) {
  const g = games.find((x) => x.status === 'in') || games[0];
  const pay = view.board.payouts.rounds;
  return html`
    <ul class="games games-one">${gameRow(g, { linescore: true })}</ul>
    <h2 class="list-label">Paid by quarter</h2>
    <ul class="list units">
      ${units().map((u) => unitRow(u, g, pay[u.key] || { enabled: false, amount: 0 }))}
    </ul>`;
}

function unitRow(u, g, cfg) {
  const r = view.results.find((x) => x.gameId === g.id && keyOf(x) === String(u.key));
  const label = SHORT_UNIT[u.key] || u.label;
  const sc = r ? unitScore(r, g) : null;
  const scoreText = sc ? html`${teamName(g.away)} <span class="num">${sc.away}</span>, ${teamName(g.home)} <span class="num">${sc.home}</span>` : '';
  let side, meta;
  if (!r) {
    meta = cfg.enabled ? `${money(cfg.amount)} · not played yet` : 'Not paid in this pool';
    side = html`<span class="muted">—</span>`;
  } else if (r.prize != null) {
    meta = html`${scoreText} · Square <span class="num">${squareText(r)}</span>`;
    side = html`<span class="unit-side"><b class="holder">${r.holder || 'Empty square'}</b><span class="prize num">+${money(r.prize)}</span></span>`;
  } else if (!cfg.enabled) {
    meta = html`${scoreText} · Square <span class="num">${squareText(r)}</span>`;
    side = html`<span class="unit-side"><b class="holder">${r.holder || 'Empty square'}</b><span class="muted">Not paid</span></span>`;
  } else if (g.status === 'in' || r.status === 'in') {
    meta = html`${scoreText} · Leading square <span class="num">${squareText(r)}</span>`;
    side = html`<span class="unit-side"><b class="holder is-leading">${r.holder || 'Empty square'}</b>${liveDot()}</span>`;
  } else {
    meta = html`${scoreText} · Square <span class="num">${squareText(r)}</span>`;
    side = html`<span class="unit-side"><b class="holder">${r.holder || 'Empty square'}</b><span class="muted">—</span></span>`;
  }
  return html`<li class="list-row static unit-row">
    <span class="list-main"><span class="list-title">${label}${cfg.enabled && r ? html` <span class="label-aside muted">${money(cfg.amount)}</span>` : ''}</span>
      <span class="list-meta">${meta}</span></span>
    ${side}
  </li>`;
}

// Cumulative score at the end of a unit, from the game's linescores when available.
function unitScore(r, g) {
  g = g || (view.games || []).find((x) => x.id === r.gameId);
  const n = PERIODS[r.payoutKey];
  const sum = (t) => (t.linescores || []).slice(0, n || undefined).reduce((s, x) => s + (Number(x) || 0), 0);
  if (g && g.home && g.away && (g.home.linescores || []).length) return { home: sum(g.home), away: sum(g.away) };
  const home = r.home && r.home.score, away = r.away && r.away.score;
  if (home == null && away == null) return null;
  return { home: home ?? 0, away: away ?? 0 };
}

const teamName = (t) => (t ? t.short || t.abbr || t.name || '' : '');

// "3–7": column digit, then row digit (winner–loser, or home–away).
function squareText(r) {
  const b = view.board;
  if (b.winDigits && b.loseDigits && r.col != null && r.row != null) return `${b.winDigits[r.col]}–${b.loseDigits[r.row]}`;
  return `${r.winDigit}–${r.loseDigit}`;
}

function gameRow(g, { linescore = false } = {}) {
  const r = quarters() ? null : resultFor(g.id);
  const showScore = g.status !== 'pre';
  const team = (t) => html`
    <div class="team ${g.status === 'post' && t.winner ? 'is-winner' : ''} ${g.status === 'post' && !t.winner ? 'is-loser' : ''}">
      <span class="seed num">${t.seed ?? ''}</span>
      ${t.logo ? html`<img class="logo" src="${t.logo}" alt="" width="22" height="22" loading="lazy">` : html`<span class="logo logo-blank"></span>`}
      <span class="team-name">${t.short || t.name}</span>
      ${showScore ? html`<span class="score num">${scoreDigits(t.score)}</span>` : ''}
    </div>`;
  const status = g.status === 'in' ? html`${liveDot()} <span class="status-text">${g.statusText}</span>`
    : g.status === 'post' ? html`<span class="status-text">Final</span>`
    : html`<span class="status-text">${g.timeValid === false ? 'Time TBD' : fmtTime(g.date)}</span>`;
  let foot = '';
  if (r && view.board.winDigits) {
    if (g.status === 'post') {
      foot = html`<div class="game-foot"><span>Square <span class="num">${squareText(r)}</span></span><b class="holder">${r.holder}</b>${r.prize ? html`<span class="prize num">+${money(r.prize)}</span>` : html`<span class="muted">No payout this round</span>`}</div>`;
    } else if (g.status === 'in') {
      foot = html`<div class="game-foot is-live"><span>Leading square <span class="num">${squareText(r)}</span></span><b class="holder">${r.holder}</b></div>`;
    }
  }
  const top = linescore ? (g.status === 'pre' ? `${fmtDayLong(g.date)}` : '') : (g.region ? g.region + ' region' : '');
  return html`
    <li class="game ${g.status === 'in' ? 'is-live' : ''}">
      <div class="game-top"><span class="game-region">${top}</span>${status}</div>
      ${team(g.away)}${team(g.home)}
      ${linescore ? lineScore(g) : ''}
      ${foot}
    </li>`;
}

// Points per period: Q1–Q4, then OT.
function lineScore(g) {
  const a = (g.away && g.away.linescores) || [], h = (g.home && g.home.linescores) || [];
  const n = Math.max(a.length, h.length);
  if (!n) return '';
  const cols = Math.max(4, n);
  const head = Array.from({ length: cols }, (_, i) => (i < 4 ? `Q${i + 1}` : n > 5 ? `OT${i - 3}` : 'OT'));
  const row = (t, ls) => html`<tr><th scope="row">${teamName(t)}</th>
    ${head.map((_, i) => html`<td class="num">${ls[i] ?? ''}</td>`)}<td class="num ls-total">${t.score ?? ''}</td></tr>`;
  return html`
    <table class="linescore">
      <caption class="sr-only">Points by quarter</caption>
      <thead><tr><th scope="col"><span class="sr-only">Team</span></th>${head.map((x) => html`<th scope="col">${x}</th>`)}<th scope="col">T</th></tr></thead>
      <tbody>${row(g.away, a)}${row(g.home, h)}</tbody>
    </table>`;
}

// Last digit underlined — that's what decides the square.
function scoreDigits(n) {
  const s = String(n ?? '');
  if (!s) return '';
  return html`${s.slice(0, -1)}<span class="lastdigit">${s.slice(-1)}</span>`;
}

// ── Grid ──────────────────────────────────────────────────────────────────
function cellWins() {
  const map = {};
  for (const r of view.results) {
    if (r.row == null || r.col == null) continue;
    const k = r.row + ':' + r.col;
    (map[k] ||= { total: 0, wins: 0, live: false, list: [] });
    map[k].list.push(r);
    // A quarter can be paid while its game is still live, so a prize counts as a win on its own.
    const won = r.prize != null || r.status === 'post';
    if (won) { map[k].wins++; map[k].total += r.prize || 0; }
    else if (r.status === 'in' && view.board.payouts.rounds[keyOf(r)]?.enabled !== false) map[k].live = true;
  }
  return map;
}

function gridTab() {
  const b = view.board;
  const wins = cellWins();
  const q = findName.trim().toLowerCase();
  const W = b.winDigits, L = b.loseDigits;
  const ax = axes(ev());
  const sw = ev().startWord || 'start';
  return html`
    <form class="find" data-form="find" role="search">
      <label class="sr-only" for="find-name">Find a name on the grid</label>
      <input id="find-name" name="q" type="search" placeholder="Find my name" value="${findName}" autocomplete="off" enterkeyhint="search">
      ${findName ? html`<button type="button" class="btn btn-ghost btn-sm" data-action="clear-find">Clear</button>` : ''}
    </form>
    ${!W || !L ? html`<p class="banner">Numbers not drawn yet. Your organizer draws them before ${sw} — squares show here as soon as they do.</p>` : ''}
    <div class="grid-scroll" tabindex="0" aria-label="Pool grid. Columns are ${ax.colWho}’s last digit; rows are ${ax.rowWho}’s last digit.">
      <table class="pool">
        <caption class="sr-only">Pool grid</caption>
        <thead>
          <tr><th class="corner" scope="col"><span class="axis-w">${ax.colShort}</span><span class="axis-l">${ax.rowShort}</span></th>
            ${Array.from({ length: 10 }, (_, c) => html`<th scope="col" class="num">${W ? W[c] : '–'}</th>`)}</tr>
        </thead>
        <tbody>
          ${b.grid.map((row, ri) => html`
            <tr><th scope="row" class="num">${L ? L[ri] : '–'}</th>
              ${row.map((nm, ci) => {
                const w = wins[ri + ':' + ci];
                const hit = q && nm && nm.toLowerCase().includes(q);
                const cls = ['cell', w && w.wins ? 'has-win' : '', w && w.live ? 'is-live' : '', hit ? 'is-hit' : '', q && !hit ? 'is-dim' : ''].join(' ');
                return html`<td class="${cls}"><button class="cell-btn" data-action="cell" data-r="${ri}" data-c="${ci}" aria-label="${nm || 'Empty square'}${w && w.total ? ', won ' + money(w.total) : ''}">
                  <span class="cell-name">${nm || ''}</span>
                  ${w && w.total ? html`<span class="cell-amt num">${money(w.total)}</span>` : ''}
                  ${w && w.live ? html`<span class="cell-live-dot" aria-hidden="true"></span>` : ''}
                </button></td>`;
              })}
            </tr>`)}
        </tbody>
      </table>
    </div>
    <p class="fine">${gridHint(ax)}</p>`;
}

function gridHint(ax) {
  const tap = quarters() ? 'Tap a square to see its quarters.' : 'Tap a square to see its games.';
  if (!ax.homeAway) return `${tap} Across the top: the winning team’s last digit. Down the side: the losing team’s.`;
  return ax.named
    ? `${tap} Across the top: ${ax.colWho}’s last digit. Down the side: ${ax.rowWho}’s.`
    : `${tap} Across the top: the home team’s last digit. Down the side: the away team’s.`;
}

function cellSheet(ri, ci) {
  const b = view.board;
  const nm = b.grid[ri][ci] || 'Empty square';
  const list = (cellWins()[ri + ':' + ci] || { list: [] }).list;
  const ax = axes(ev());
  const digits = !(b.winDigits && b.loseDigits) ? 'Numbers not drawn yet'
    : ax.homeAway && !ax.named ? `Home ends in ${b.winDigits[ci]}, away ends in ${b.loseDigits[ri]}`
    : ax.homeAway ? `${ax.col} ends in ${b.winDigits[ci]}, ${ax.row} ends in ${b.loseDigits[ri]}`
    : `Winner ends in ${b.winDigits[ci]}, loser ends in ${b.loseDigits[ri]}`;
  openSheet(nm, html`
    <p class="sheet-text">${digits}</p>
    ${list.length ? html`<ul class="list">${list.map(resultLine)}</ul>` : html`<p class="muted">${quarters() ? 'No quarter has landed on this square yet.' : 'No games have landed on this square yet.'}</p>`}
  `);
}

function resultLine(r) {
  const label = r.unitLabel || unitName(ev(), keyOf(r));
  let title;
  if (quarters() || ev().axis === 'home-away') {
    const sc = unitScore(r) || { home: '', away: '' };
    title = html`${teamName(r.away)} <span class="num">${sc.away}</span>, ${teamName(r.home)} <span class="num">${sc.home}</span>`;
  } else {
    const win = r.home.winner ? r.home : r.away.winner ? r.away : (r.home.score >= r.away.score ? r.home : r.away);
    const lose = win === r.home ? r.away : r.home;
    title = html`${teamName(win)} <span class="num">${r.winScore}</span>, ${teamName(lose)} <span class="num">${r.loseScore}</span>`;
  }
  const live = r.prize == null && r.status === 'in';
  return html`
    <li class="list-row static">
      <span class="list-main">
        <span class="list-title">${title}</span>
        <span class="list-meta">${label} · ${live ? 'In progress' : new Date(r.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
      </span>
      ${live ? liveDot() : r.prize ? html`<span class="prize num">+${money(r.prize)}</span>` : html`<span class="muted">—</span>`}
    </li>`;
}

// ── Standings ─────────────────────────────────────────────────────────────
function standingsTab() {
  const t = view.totals;
  return html`
    <div class="stats">
      <div class="stat"><span class="stat-val num">${money(t.paid)}</span><span class="stat-label">Paid out</span></div>
      <div class="stat"><span class="stat-val num">${money(t.remaining)}</span><span class="stat-label">Still to play for</span></div>
      ${quarters()
        ? html`<div class="stat"><span class="stat-val num">${view.results.filter((r) => r.prize != null).length} of ${units().length}</span><span class="stat-label">Quarters paid</span></div>`
        : html`<div class="stat"><span class="stat-val num">${t.gamesFinal}</span><span class="stat-label">Games final</span></div>`}
    </div>
    ${view.leaderboard.length ? html`
      <ol class="list standings">
        ${view.leaderboard.map((r, i) => html`
          <li><button class="list-row" data-action="person" data-name="${r.name}">
            <span class="rank num">${i + 1}</span>
            <span class="list-main"><span class="list-title">${r.name}</span>
              <span class="list-meta">${r.wins} win${r.wins === 1 ? '' : 's'}</span></span>
            <span class="amount num">${money(r.total)}</span>
          </button></li>`)}
      </ol>` : html`<div class="empty"><h2>No winners yet</h2><p>${quarters() ? 'Standings fill in at the end of each quarter.' : 'Standings fill in as games go final.'}</p></div>`}`;
}

function personSheet(nm) {
  const list = view.results.filter((r) => r.holder === nm && (quarters() ? r.prize != null : r.status === 'post'));
  const total = list.reduce((s, r) => s + (r.prize || 0), 0);
  const word = quarters() ? 'quarter' : 'game';
  openSheet(nm, html`
    <p class="sheet-text"><b class="num">${money(total)}</b> from ${list.length} ${word}${list.length === 1 ? '' : 's'}</p>
    <ul class="list">${list.map(resultLine)}</ul>`);
}

// ── Payouts ───────────────────────────────────────────────────────────────
function payoutsTab() {
  const rounds = view.board.payouts.rounds;
  const q = quarters();
  return html`
    ${q ? html`<p class="hint">Paid on the score at the end of each quarter.</p>` : ''}
    <ul class="list payouts">
      ${units().map((u) => {
        const rk = String(u.key);
        const cfg = rounds[rk] || { enabled: false, amount: 0 };
        const n = u.count;
        const winners = view.results.filter((r) => keyOf(r) === rk && r.prize != null).length;
        const meta = !cfg.enabled ? 'Not paid in this pool'
          : q ? (winners ? '1 × · Paid' : '1 × · Not paid yet')
          : `${n} game${n === 1 ? '' : 's'} · ${winners} paid`;
        return html`<li><button class="list-row" data-action="round" data-round="${rk}" ${cfg.enabled ? '' : 'disabled'}>
          <span class="list-main"><span class="list-title">${u.label}</span>
            <span class="list-meta">${meta}</span></span>
          <span class="amount num">${cfg.enabled ? money(cfg.amount) : '—'}</span>
        </button></li>`;
      })}
    </ul>
    <div class="total-row"><span>Total pool</span><span class="num">${money(view.totals.pool)}</span></div>
    <p class="fine">${q
      ? 'At the end of each quarter, the last digit of each team’s total score picks one square. Whoever holds it gets that quarter’s payout. Overtime counts toward the final score.'
      : 'When a game ends, the last digit of each team’s score picks one square. Whoever holds it gets that round’s payout.'} Payouts are set by your organizer; this app doesn’t collect or send money.</p>`;
}

function roundSheet(rk) {
  const list = view.results.filter((r) => keyOf(r) === String(rk) && r.prize != null);
  const empty = quarters() ? 'This quarter hasn’t finished yet.' : 'No games in this round have finished yet.';
  openSheet(`${unitName(ev(), rk)} ${quarters() ? 'winner' : 'winners'}`, list.length
    ? html`<ul class="list">${list.map((r) => {
      const sc = unitScore(r) || { home: r.home.score, away: r.away.score };
      return html`<li class="list-row static"><span class="list-main"><span class="list-title">${r.holder}</span><span class="list-meta">${teamName(r.away)} ${sc.away}, ${teamName(r.home)} ${sc.home}</span></span><span class="prize num">+${money(r.prize || 0)}</span></li>`;
    })}</ul>`
    : html`<p class="muted">${empty}</p>`);
}

// ── Activity ──────────────────────────────────────────────────────────────
function activityTab() {
  if (!view.activity.length) return html`<div class="empty"><h2>Nothing yet</h2><p>Results, payouts and board changes show up here.</p></div>`;
  return html`
    <ol class="feed">
      ${view.activity.map((a) => html`
        <li class="feed-item feed-${a.type}">
          <span class="feed-marker" aria-hidden="true"></span>
          <div class="feed-body"><p class="feed-text">${a.text}</p><time class="feed-time" datetime="${a.at}">${relTime(a.at)}</time></div>
          ${a.amount ? html`<span class="prize num">+${money(a.amount)}</span>` : ''}
        </li>`)}
    </ol>`;
}

// ── Events ────────────────────────────────────────────────────────────────
function repaint(ctx) {
  const main = document.getElementById('view');
  const scroll = main.querySelector('.grid-scroll');
  const sx = scroll ? scroll.scrollLeft : 0;
  mount(main, shell(ctx.state));
  const s2 = main.querySelector('.grid-scroll');
  if (s2) s2.scrollLeft = sx;
}

export async function onAction(action, el, ctx) {
  if (action === 'tab') {
    tab = el.dataset.tab;
    sessionStorage.setItem('tab:' + view.board.id, tab);
    repaint(ctx);
    window.scrollTo(0, 0);
  } else if (action === 'day') { selectedDay = el.dataset.day; repaint(ctx); }
  else if (action === 'cell') cellSheet(+el.dataset.r, +el.dataset.c);
  else if (action === 'person') personSheet(el.dataset.name);
  else if (action === 'round') roundSheet(el.dataset.round);
  else if (action === 'clear-find') { setFind(''); repaint(ctx); }
  else if (action === 'follow') {
    await api(`/boards/${view.board.id}/follow`, { method: 'POST', body: {}, shareToken: shareToken || sessionStorage.getItem('shareToken') });
    (ctx.state.followed ||= {})[view.board.id] = true;
    toast('Saved to My boards.');
    repaint(ctx);
  }
}

export function onSubmit(form, el, ctx) {
  if (form === 'find') { setFind(new FormData(el).get('q') || ''); repaint(ctx); }
}

export function onInput(target, ctx) {
  if (target.id === 'find-name') {
    setFind(target.value);
    const pos = target.selectionStart;
    repaint(ctx);
    const inp = document.getElementById('find-name');
    if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
  }
}

function setFind(v) {
  findName = v.slice(0, 60);
  if (findName.trim()) localStorage.setItem('find:' + view.board.id, findName);
  else localStorage.removeItem('find:' + view.board.id);
}

// ── Polling (every 60s while visible) ─────────────────────────────────────
export function mounted(ctx) {
  stopPolling();
  const tick = async () => {
    if (document.hidden) return;
    try {
      view = await load(ctx.params);
      if (!document.querySelector('.sheet') && document.activeElement?.id !== 'find-name') repaint(ctx);
    } catch (err) { if (err.status === 401 || err.status === 403 || err.status === 404) { stopPolling(); toast(errorText(err), 'error'); } }
  };
  pollTimer = setInterval(tick, 60_000);
  document.addEventListener('visibilitychange', onVis);
  function onVis() { if (!document.hidden) tick(); }
  mounted._onVis = onVis;
}
function stopPolling() {
  clearInterval(pollTimer); pollTimer = null;
  if (mounted._onVis) document.removeEventListener('visibilitychange', mounted._onVis);
}
export function unmount() { stopPolling(); }
