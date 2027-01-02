// Read-only board view: Board (you, the game that matters now, the grid) · Games · Money.
// Used for signed-in viewers/admins (#/b/:id) and share links (#/s/:token).
// Designed for the 10-second check-in: "where are my squares, and am I winning?"

import { api, mediaUrl, isNative } from '../api.js';
import { html, mount } from '../html.js';
import {
  money, unitName, axes, fmtDayLong, fmtTime, fmtDateTime, dayKey, relTime, openSheet, closeSheet, toast,
  tabIcons, sportIcons, emblem, liveDot, errorText, chevronIcon,
} from '../ui.js';
import { boardEvent } from '../events.js';
import { applyTeamColor } from '../color.js';
import { payMethods, balanceFor } from '../pay.js';
import { winningsFor } from '../status.js';
import { haptic, shareLink, liveActivityAvailable, startLiveActivity, updateLiveActivity, endLiveActivity, listLiveActivities, onLiveActivityToken } from '../native.js';
import { showAds, hideAds, watchImpressions } from '../ads.js';
import { printPoster, shareWinCard, shareWinText } from '../keepsake.js';
import { loadDigits, heatFor, heatBucket, pct, digitSummary, seasonSpan } from '../digits.js';
import { mountCaptcha, unmountCaptcha, captchaToken } from '../captcha.js';

export const name = 'board';
export const back = (p) => (p.shareToken ? null : '/boards');
export const title = () => (view ? view.board.name : '');

const TABS = [['board', 'Board'], ['games', 'Games'], ['money', 'Money'], ['chat', 'Chat']];
const TAB_ICON = { board: tabIcons.grid, games: tabIcons.scores, money: tabIcons.payouts, chat: tabIcons.activity };
// Which look a board gets: its own setting, or the one that fits its sport (css/themes.css).
const SPORT_THEME = { basketball: 'court', football: 'gridiron', baseball: 'diamond', soccer: 'pitch' };
const THEME_NAMES = new Set(Object.values(SPORT_THEME));
export function resolveTheme(theme, sport) {
  if (THEME_NAMES.has(theme)) return theme;
  if (theme === 'classic') return null;
  return SPORT_THEME[sport] || null;
}
const YARDS = [10, 20, 30, 40, 50, 40, 30, 20, 10];
// Tabs from before the redesign, still in people's session storage.
const LEGACY_TAB = { grid: 'board', scores: 'games', standings: 'money', payouts: 'money', activity: 'money' };
const normTab = (t) => { t = LEGACY_TAB[t] || t; return TABS.some(([k]) => k === t) ? t : 'board'; };

let view = null;          // last BoardView
let digits = null;        // historical digit odds (web/data/digits.json), once loaded
let oddsOn = localStorage.getItem('odds') === '1';
let oddsUnit = null;      // which unit the heat map shows; null = the next one still to play
let shareToken = null;
let tab = 'board';
let showAllActivity = false;
let selectedDay = null;
let findName = '';
let pollTimer = null;
let revealDraw = false;    // the numbers just appeared while this page was open: animate them in
let liveAct = null;        // { id, boardId } of this board's Lock Screen Live Activity (iOS app only)
let liveAvail = null;      // whether Live Activities can be started here; null until asked

const ev = () => boardEvent(view);
const quarters = () => ev().scoring === 'quarters';
const units = () => ev().payoutUnits || [];
const keyOf = (r) => String(r.payoutKey ?? r.round);
const KIND_LABEL = { reverse: 'reverse square', touching: 'touching square', upset: 'upset bonus' };
// Every square a result pays or would pay: the winner plus its reverse and touching squares,
// each as its own record with kind, holder and prize.
function allWins() {
  const out = [];
  for (const r of view.results) {
    out.push({ ...r, kind: 'win' });
    for (const x of r.extras || []) out.push({ ...r, ...x, kind: x.kind, extras: undefined });
  }
  return out;
}
const rulesOf = () => (view.board.payouts && view.board.payouts.rules) || {};
const ruleOn = (k) => !!(rulesOf()[k] && rulesOf()[k].enabled);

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
  digits ||= await loadDigits();
  if (!view || view.board.id !== fresh.board.id) {
    tab = normTab(sessionStorage.getItem('tab:' + fresh.board.id));
    selectedDay = null;
    showAllActivity = false;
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
  const saved = view.role === 'link' && state.user && !!(state.followed || {})[b.id];
  const sport = resolveTheme(b.theme, e.sport);
  const icons = { ...TAB_ICON, ...(sportIcons[sport] || {}) };
  return html`
    <section class="board" ${sport ? html`data-sport="${sport}"` : ''}>
      <div class="board-hero">
      ${sport === 'gridiron' ? html`<div class="yardnums" aria-hidden="true">${YARDS.map((y) => html`<span>${y}</span>`)}</div>` : ''}
      <header class="board-head">
        <div class="board-head-main">
          <h1 class="board-title">${emblem(sport)}${b.name}</h1>
          <p class="board-meta">
            ${season ? html`${season} · ` : ''}
            ${b.past ? 'Season over · results are final'
              : b.locked ? `Locked at ${e.startWord || 'start'}`
              : b.tipoff ? html`Locks at ${e.startWord || 'start'}, ${fmtDayLong(b.tipoff)} ${fmtTime(b.tipoff)}` : ''}
            ${view.totals.gamesLive ? html` · ${liveDot()}` : ''}
          </p>
        </div>
        ${view.role === 'admin' ? html`<a class="btn btn-secondary btn-sm" href="#/admin/b/${b.id}">Edit</a>` : ''}
        ${canSave ? html`<button class="btn btn-primary btn-sm" data-action="follow">Save to my boards</button>` : ''}
        ${saved ? html`<a class="btn btn-secondary btn-sm" href="#/boards">Saved boards</a>` : ''}
      </header>
      ${view.role === 'link' && !state.user ? html`
        <p class="signin-nudge">Viewing a shared link · <a href="#/signin">Sign in</a> or <a href="#/signup">create an account</a> to keep this board in one place.</p>` : ''}
      ${sponsorSlot(b)}
      ${brandLine(b)}
      </div>
      ${previewBanner(b)}
      ${practiceBanner(b)}
      ${delayBanner()}
      ${oweBanner()}
      <div class="segmented seg-pills tabs-wide" role="tablist" aria-label="Board sections">
        ${TABS.map(([k, label]) => html`<button role="tab" id="tab-${k}" aria-selected="${tab === k ? 'true' : 'false'}" aria-controls="tab-panel" tabindex="${tab === k ? '0' : '-1'}" class="seg ${tab === k ? 'is-on' : ''}" data-action="tab" data-tab="${k}">${icons[k]()}<span>${label}</span></button>`)}
      </div>
      <div id="tab-panel" role="tabpanel" aria-labelledby="tab-${tab}" tabindex="-1">${panel()}</div>
      <nav class="tabbar" aria-label="Board sections">
        ${TABS.map(([k, label]) => html`
          <button class="tabbar-btn ${tab === k ? 'is-on' : ''}" aria-current="${tab === k ? 'page' : 'false'}" data-action="tab" data-tab="${k}">
            ${icons[k]()}<span>${label}</span></button>`)}
      </nav>
    </section>`;
}

const isBranded = (b) => b.kind === 'branded';
// The business's prize for a payout unit, when it described one; else the dollar value.
function prizeOf(rk, amount) {
  const b = view.board;
  const t = isBranded(b) && b.brand && b.brand.prizes ? b.brand.prizes[String(rk)] : null;
  return t || money(amount);
}

// Branded boards: the offer every square gets and the business's call to action.
function brandLine(b) {
  if (!isBranded(b) || !b.brand) return '';
  const { offer, cta } = b.brand;
  if (!offer && !cta) return '';
  return html`<p class="brand-offer">${offer ? html`<span>${offer}</span>` : ''}${cta && cta.url ? html`<a class="btn btn-primary btn-sm" href="${cta.url}" target="_blank" rel="sponsored noopener noreferrer">${cta.label}</a>` : ''}</p>`;
}

// A branded board that the business hasn't activated yet says so to everyone who opens it.
function previewBanner(b) {
  if (!isBranded(b) || b.branded) return '';
  return html`<p class="banner banner-preview">Preview board${view.role === 'admin' ? html` · <a href="#/admin/b/${b.id}">activate it</a> before the event to remove this notice` : ' · not yet activated by the business'}.</p>`;
}

// One "Presented by" line per board. The link opens in a new tab and passes no referrer.
function sponsorSlot(b) {
  const sp = b.sponsor;
  if (!sp) return '';
  const inner = html`${sp.logo ? html`<img class="sponsor-logo" src="${mediaUrl(sp.logo)}" alt="" width="48" height="48" loading="lazy">` : html`<span class="sponsor-mark" aria-hidden="true">${(sp.name || '?').trim().charAt(0).toUpperCase()}</span>`}<span class="sponsor-text"><span class="sponsor-label">${isBranded(b) ? 'Brought to you by' : 'Presented by'}</span><span class="sponsor-name">${sp.name}</span></span>${sp.url ? html`<span class="sponsor-cta">Visit ${chevronIcon()}</span>` : ''}`;
  return sp.url
    ? html`<a class="sponsor" href="${sp.url}" target="_blank" rel="sponsored noopener noreferrer" data-ad-unit="sponsor:${b.id}">${inner}</a>`
    : html`<p class="sponsor" data-ad-unit="sponsor:${b.id}">${inner}</p>`;
}

// How the numbers got there, so everyone can see the draw was fair.
function drawRecord() {
  const b = view.board;
  if (!drawn()) return '';
  return b.drawnAt
    ? `Numbers drawn at random by Squares Pool, ${fmtDayLong(b.drawnAt)} at ${fmtTime(b.drawnAt)}.`
    : 'Numbers entered by the organizer.';
}

function panel() {
  if (tab === 'games') return scoresTab();
  if (tab === 'money') return moneyTab();
  if (tab === 'chat') return chatTab();
  return boardTab();
}

// A practice board is last season's game with made-up names (docs/API.md "Practice board").
function practiceBanner(b) {
  if (!b.practice) return '';
  return html`<p class="banner banner-practice"><b>Practice board.</b> Last season’s game with made-up names, so you can see a finished pool. Nothing here is real.${view.role === 'admin' ? html` Delete it from <a href="#/admin/b/${b.id}">the editor</a> whenever you like.` : ''}</p>`;
}

// ── Board: you, the game that matters now, the grid ───────────────────────
// Squares with a name on them. With names hidden the server sends only which are taken.
const takenCount = () => (view.board.namesHidden && view.board.taken ? view.board.taken.flat().filter(Boolean).length : view.board.grid.flat().filter((n) => n && String(n).trim()).length);
const isTaken = (ri, ci) => (view.board.namesHidden && view.board.taken ? !!view.board.taken[ri][ci] : !!(view.board.grid[ri][ci] && String(view.board.grid[ri][ci]).trim()));

function boardTab() {
  const noNames = takenCount() === 0;
  const waiting = noNames ? html`<div class="empty"><h2>Names aren’t in yet</h2><p>Your organizer is still filling the board. This page updates by itself, so you can leave it open.</p></div>` : '';
  return html`${requestCard()}${waiting}${now()}${hiddenBanner()}${noNames ? '' : html`${boardBar()}${gridTab()}${keepsakeBar()}`}${youSection()}${updatesCard()}`;
}

// ── Email updates: drawn, the day before kickoff, each payout, the final (docs/API.md) ──
const UPD_KEY = () => 'updates:' + view.board.id;
function updatesCard() {
  const b = view.board;
  if (b.practice || b.past) return '';
  const mine = localStorage.getItem(UPD_KEY());
  const word = ev().startWord || 'kickoff';
  return html`
    <form class="card updates-card" data-form="updates" novalidate>
      <div class="card-head"><h2 class="card-title">Email updates</h2>${mine ? html`<span class="status is-ready">On · ${mine}</span>` : ''}</div>
      ${mine
        ? html`<p class="hint">We’ll email <b>${mine}</b> when the numbers are drawn, the day before ${word}, each time a payout is decided, and with the final results. If you haven’t confirmed yet, check your inbox. Every email has a link to stop.</p>`
        : html`<p class="hint">Hear when the numbers are drawn, the day before ${word}, each time a payout is decided, and the final results. No account needed; one tap to stop.</p>
          <div class="inline-form">
            <label class="sr-only" for="updates-email">Email</label>
            <input id="updates-email" name="email" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com" required>
            <button class="btn btn-secondary btn-sm" type="submit">Keep me posted</button>
          </div>
          <div id="updates-captcha" class="captcha"></div>
          <p class="field-error" id="updates-error" role="alert" hidden></p>`}
    </form>`;
}

// The organizer is keeping names private until the draw (or kickoff).
function hiddenBanner() {
  const b = view.board;
  if (!b.namesHidden) return '';
  const until = b.hideNames === 'lock' ? `until ${ev().startWord || 'the start'}` : 'until the numbers are drawn';
  return html`<p class="banner banner-hidden">Names are hidden ${until}. Taken squares are shaded; your organizer sees every name. Everyone’s names appear here automatically after that.</p>`;
}

// ── Get squares: ask the organizer for squares without an account ─────────
const openSquares = () => 100 - takenCount();
const REQ_KEY = () => 'req:' + view.board.id;
function pendingRequest() {
  try { return JSON.parse(localStorage.getItem(REQ_KEY()) || 'null'); } catch { return null; }
}
const canRequest = () => view.role !== 'admin' && !view.board.locked && openSquares() > 0 && !view.board.past;

function requestCard() {
  if (!canRequest()) return '';
  if (view.board.claimsOpen === false) {
    return html`<section class="ask is-closed" aria-label="Square requests closed"><div class="ask-main"><span><b>Square requests are closed.</b> Your organizer stopped taking new squares${view.board.claimsCloseAt ? ` at ${fmtTime(view.board.claimsCloseAt)} on ${fmtDayLong(view.board.claimsCloseAt)}` : ''}.</span>${openSquares() ? html`<span class="muted"><span class="num">${openSquares()}</span> square${openSquares() === 1 ? '' : 's'} still open · ask them directly.</span>` : ''}</div></section>`;
  }
  const open = openSquares();
  const price = view.board.squarePrice;
  const req = pendingRequest();
  // Once the organizer has placed the name, the request is done: drop the note and track the name.
  if (req && myCells(req.name.toLowerCase()).length) {
    localStorage.removeItem(REQ_KEY());
    if (!findName) setFind(req.name);
  } else if (req) {
    return html`
      <section class="ask is-sent" aria-label="Your square request">
        <p><b>Request sent.</b> ${req.name} asked for ${req.count} square${req.count === 1 ? '' : 's'}. Your organizer adds names by hand; this page updates by itself once you’re on the board.</p>
        <div class="btn-row tight">
          ${price && payMethods(view.board.payHandles).length ? html`<button class="btn btn-secondary btn-sm" data-action="request-pay">How to pay</button>` : ''}
          <button class="btn btn-ghost btn-sm" data-action="request-again">Ask for more</button>
        </div>
      </section>`;
  }
  const onBoard = !!findName && myCells().length > 0;
  return html`
    <section class="ask ${onBoard ? 'is-quiet' : ''}" aria-label="Get squares">
      <div class="ask-main">
        <span><b>${onBoard ? 'Want more?' : 'Want in?'}</b> <span class="num">${open}</span> square${open === 1 ? '' : 's'} still open${price ? html` at <span class="num">${money(price)}</span> each` : ''}.</span>
        ${onBoard ? '' : html`<span class="muted">Ask your organizer to add you; no account needed.</span>`}
      </div>
      <button class="btn ${onBoard ? 'btn-secondary' : 'btn-primary'} btn-sm" data-action="request">${onBoard ? 'Ask for more' : 'Get squares'}</button>
    </section>`;
}

function requestSheet() {
  const open = openSquares();
  const max = Math.min(open, 25);
  const price = view.board.squarePrice;
  openSheet('Get squares', html`
    <form data-form="request" class="form" novalidate>
      <label class="field"><span>Your name, as it should appear on the board</span>
        <input name="name" required minlength="2" maxlength="40" autocomplete="name" placeholder="e.g. Pat R." value="${findName}" autofocus></label>
      <label class="field"><span>How many squares</span>
        <input class="num" name="count" type="number" inputmode="numeric" min="1" max="${max}" value="1" required></label>
      <label class="field"><span>Phone or email <span class="muted">(optional, so the organizer can reach you)</span></span>
        <input name="contact" maxlength="80" autocomplete="tel" inputmode="tel"></label>
      <label class="field"><span>Note <span class="muted">(optional)</span></span>
        <input name="note" maxlength="200" placeholder="e.g. Put one in Grandma’s name"></label>
      <p class="hint">${price ? html`${money(price)} per square. ` : ''}Your organizer places the squares by hand and will tick them paid when your money arrives.${open < 10 ? html` Only <span class="num">${open}</span> left.` : ''}</p>
      ${hasRules() ? html`<p class="hint">By asking for squares you agree to the <button type="button" class="link-btn" data-action="rules">house rules</button>.</p>` : ''}
      <button class="btn btn-primary btn-block" type="submit">Send request</button>
    </form>`);
}

// After a request: what to pay and where, with the amount and a note prefilled where the app allows.
function requestDoneSheet(req) {
  const b = view.board;
  const amount = req.count * (b.squarePrice || 0);
  const note = `${b.name} squares x${req.count} · ${req.name}`;
  const methods = payMethods(b.payHandles, { amount, note });
  openSheet('Request sent', html`
    <p class="sheet-text">Thanks, ${req.name.replace(/\.$/, '')}. Your organizer will add your ${req.count} square${req.count === 1 ? '' : 's'} to the board. Keep this page; it updates by itself.</p>
    ${amount ? html`
      <div class="pay-line">
        <p><b class="num">${money(amount)}</b> for ${req.count} square${req.count === 1 ? '' : 's'} at ${money(b.squarePrice)} each.</p>
        ${methods.length ? html`<p class="pay-how">Pay your organizer: <span class="pay-methods">${methods.map((m) => m.href
          ? html`<a class="pay-chip" href="${m.href}" target="_blank" rel="noopener noreferrer">${m.label} <b>${m.value}</b></a>`
          : html`<span class="pay-chip">${m.label} <b>${m.value}</b></span>`)}</span></p>
          <p class="fine">The amount and a note are filled in for you where the app allows it. Squares Pool never handles the money.</p>` : html`<p class="fine">Your organizer will tell you how to pay.</p>`}
      </div>` : ''}
    <button class="btn btn-primary btn-block" data-action="close-sheet">Done</button>`);
}

const myQuery = () => findName.trim().toLowerCase();
const isMine = (nm, q = myQuery()) => !!(q && nm && nm.toLowerCase().includes(q));
const uniqueNames = () => [...new Set(view.board.grid.flat().filter(Boolean).map((n) => n.trim()))].sort((a, b) => a.localeCompare(b));
const drawn = () => !!(view.board.winDigits && view.board.loseDigits);

function myCells(q = myQuery()) {
  const out = [];
  view.board.grid.forEach((row, ri) => row.forEach((nm, ci) => { if (isMine(nm, q)) out.push([ri, ci]); }));
  return out;
}

// The name you hold is remembered per board on this device; it drives the ledger and the grid
// highlight. Picked from a dropdown of the names on the board (a native select, so VoiceOver and
// the iOS wheel work for free), on the grid's own header row.
function namePicker() {
  const names = uniqueNames();
  const cur = findName.trim();
  const exact = names.find((n) => n.toLowerCase() === cur.toLowerCase());
  const set = !!cur;
  return html`
    <div class="who">
      ${set ? html`<span class="who-label" aria-hidden="true">You are</span>` : ''}
      <span class="who-select ${set ? 'is-set' : 'is-empty'}">
        <label class="sr-only" for="find-name">Which name is yours? Your squares are outlined and your winnings tracked, on this device only.</label>
        <select id="find-name" name="q">
          <option value="">${set ? 'Not me' : 'Your name'}</option>
          ${set && !exact ? html`<option value="${cur}" selected>${cur}</option>` : ''}
          ${names.map((n) => html`<option value="${n}" ${exact === n ? 'selected' : ''}>${n}</option>`)}
        </select>
      </span>
    </div>`;
}

function boardBar() {
  if (view.board.namesHidden) return html`<div class="board-bar"><h2 class="list-label">The board <span class="label-aside">· names hidden</span></h2></div>`;
  if (!uniqueNames().length) return '';
  const q = myQuery();
  return html`
    <div class="board-bar">
      <h2 class="list-label">The board${q ? html` <span class="label-aside">· yours outlined</span>` : ''}</h2>
      ${namePicker()}
    </div>`;
}

function youSection() {
  if (view.board.namesHidden) return '';
  const names = uniqueNames();
  if (!names.length) return '';
  const q = myQuery();
  if (!q) return html`<p class="hint">Pick your name above the board to see your squares, numbers and winnings. It’s saved on this device only.</p>`;
  const mine = myCells(q);
  if (!mine.length) {
    return html`<p class="you-none">No squares match “${findName}”. Check the spelling your organizer used.</p>`;
  }
  const lb = view.leaderboard.filter((r) => isMine(r.name, q));
  const won = lb.reduce((s, r) => s + r.total, 0);
  const wins = lb.reduce((s, r) => s + r.wins, 0);
  const leading = liveLeads().filter((l) => isMine(l.holder, q));
  const W = view.board.winDigits, L = view.board.loseDigits;
  const SHOW = 10;
  const left = unitsLeft();
  const near = oneScoreAway(q);
  return html`
    <section class="you" aria-label="Your squares">
      <dl class="ledger ledger-4">
        <div><dt>Won so far</dt><dd class="num is-money">${money(won)}</dd></div>
        <div><dt>Still to play for</dt><dd class="num">${money(view.board.past ? 0 : view.totals.remaining)}</dd><span class="ledger-sub">${left.count ? `${left.count} ${left.word} left` : 'all paid out'}</span></div>
        <div><dt>Your squares</dt><dd class="num">${mine.length}</dd></div>
        <div><dt>Wins</dt><dd class="num">${wins}</dd></div>
      </dl>
      ${payStatus(findName)}
      ${leading.length ? html`<p class="banner banner-win">${liveDot()} You’re winning ${leading[0].label} right now${leading[0].amount ? html` · <b class="num">${money(leading[0].amount)}</b>` : ''}</p>` : ''}
      ${near ? html`<div class="numchips near" aria-label="One score away">
          <span class="numchips-label">${near.label}:</span>
          ${near.chips.length ? near.chips.map((c) => html`<button class="numchip near-chip" data-action="cell" data-r="${c.r}" data-c="${c.c}" title="${c.title}"><b>${c.play}</b> <span class="num">${c.score}</span></button>`) : html`<span class="muted">none of your squares is one score away</span>`}
        </div>` : ''}
      ${drawn() ? html`
        <div class="numchips" aria-label="Your numbers">
          <span class="numchips-label">Your numbers</span>
          ${mine.slice(0, SHOW).map(([ri, ci]) => html`<button class="numchip num" data-action="cell" data-r="${ri}" data-c="${ci}">${W[ci]}–${L[ri]}</button>`)}
          ${mine.length > SHOW ? html`<span class="numchips-more">+${mine.length - SHOW} more</span>` : ''}
        </div>` : html`<p class="hint">Your numbers appear here once they’re drawn.</p>`}
    </section>`;
}

// Payout units still to be decided: quarters not yet paid, or games not yet final.
function unitsLeft() {
  const rounds = view.board.payouts.rounds || {};
  if (quarters()) {
    const paid = new Set(view.results.filter((r) => r.prize != null).map((r) => r.payoutKey));
    const count = units().filter((u) => rounds[u.key]?.enabled && !paid.has(u.key)).length;
    return { count, word: count === 1 ? 'quarter' : 'quarters' };
  }
  const games = (view.games || []).filter((g) => g.round != null && g.status !== 'post' && rounds[String(g.round)]?.enabled);
  return { count: games.length, word: games.length === 1 ? 'game' : 'games' };
}

// The square a scoreline lands on: columns are the home (or winning) team's digit, rows the
// away (or losing) team's. Null before the draw.
function squareAt(home, away) {
  const b = view.board;
  if (!b.winDigits || !b.loseDigits) return null;
  const [cs, rs] = ev().axis === 'home-away' ? [home, away] : [Math.max(home, away), Math.min(home, away)];
  const c = b.winDigits.indexOf(cs % 10), r = b.loseDigits.indexOf(rs % 10);
  return c < 0 || r < 0 ? null : { r, c };
}

// "What you need": during a live unit, which of your squares would win after one more score.
const PLAYS = {
  football: [[3, 'FG'], [7, 'TD'], [6, 'TD, no XP'], [8, 'TD + 2'], [2, 'safety']],
  basketball: [[1, 'FT'], [2, 'two'], [3, 'three']],
};
function oneScoreAway(q) {
  if (!q || !drawn()) return null;
  const lead = liveLeads()[0];
  if (!lead) return null;
  const { r, g } = lead;
  const sc = unitScore(r, g) || { home: r.home?.score ?? 0, away: r.away?.score ?? 0 };
  const plays = PLAYS[ev().sport] || PLAYS.football;
  const chips = [];
  const seen = new Set();
  for (const [side, t] of [['home', g?.home || r.home], ['away', g?.away || r.away]]) {
    for (const [pts, play] of plays) {
      const h = sc.home + (side === 'home' ? pts : 0), a = sc.away + (side === 'away' ? pts : 0);
      const sq = squareAt(h, a);
      if (!sq) continue;
      const k = sq.r + ':' + sq.c;
      if (seen.has(k) || !isMine(view.board.grid[sq.r][sq.c], q)) continue;
      seen.add(k);
      chips.push({ ...sq, play: `${teamName(t)} ${play}`, score: `${a}–${h}`, title: `${teamName(g?.away || r.away)} ${a}, ${teamName(g?.home || r.home)} ${h} would land on your square` });
    }
  }
  return { label: `One score away in ${lead.label}`, chips: chips.slice(0, 6) };
}

// Scores are not keeping up: ESPN is failing and the backup has not taken over (or there is
// no backup for this sport). Winners and payouts freeze until a feed answers again.
function delayBanner() {
  const f = view.feed || {};
  if (f.provider === 'ncaa') {
    return html`<p class="banner banner-delay" role="status">${liveDot()} Live scores are coming from NCAA.com while ESPN is down. Quarter-by-quarter payouts catch up when ESPN returns.</p>`;
  }
  if (!f.delayed) return '';
  return html`<p class="banner banner-delay" role="status">Scores delayed · last update ${relTime(f.freshAt || f.updatedAt)}. Winners and payouts update as soon as the score feed answers again.</p>`;
}

// What you still owe, pinned above the tabs so it is seen on every section. Only for the
// name picked as "me" on this device; the organizer's own view never shows it.
function oweBanner() {
  const b = view.board;
  if (view.role === 'admin' || !b.squarePrice || !findName.trim()) return '';
  const bal = balanceFor(b, findName);
  if (!bal || !bal.owed) return '';
  const n = bal.squares - bal.paid;
  const note = `${b.name} squares x${n} · ${findName.trim()}`;
  const methods = payMethods(b.payHandles, { amount: bal.owed, note });
  return html`
    <aside class="banner banner-owe" aria-label="What you owe">
      <p><b class="num">${money(bal.owed)}</b> due for ${n} of your ${bal.squares} square${bal.squares === 1 ? '' : 's'} at ${money(b.squarePrice)} each.
        ${methods.length ? '' : ' Your organizer will tell you how to pay.'}</p>
      ${methods.length ? html`<p class="pay-how">${payChips({ amount: bal.owed, note })}</p>` : ''}
      <p class="fine">Paid already? Your organizer ticks it off and this goes away.</p>
    </aside>`;
}

// How to pay the organizer, as chips. Links open the payment app; Zelle is text only.
// With `amount` and `note`, the apps that take them open with the payment filled in.
function payChips(opts = {}) {
  return html`<span class="pay-methods">${payMethods(view.board.payHandles, opts).map((m) => m.href
    ? html`<a class="pay-chip" href="${m.href}" target="_blank" rel="noopener noreferrer">${m.label} <b>${m.value}</b></a>`
    : html`<span class="pay-chip">${m.label} <b>${m.value}</b></span>`)}</span>`;
}

// Your own balance: squares, what is paid, and where to send the rest. Nobody else's.
function payStatus(nm) {
  const b = view.board;
  if (!b.squarePrice) return '';
  const bal = balanceFor(b, nm);
  if (!bal) return '';
  if (bal.paid === bal.squares) return html`<p class="pay-line is-paid">All ${bal.squares} square${bal.squares === 1 ? '' : 's'} paid. Thanks!</p>`;
  const note = `${b.name} squares x${bal.squares - bal.paid} · ${nm.trim()}`;
  return html`<div class="pay-line">
    <p><b class="num">${money(bal.owed)}</b> due for ${bal.squares - bal.paid} of ${bal.squares} square${bal.squares === 1 ? '' : 's'} at ${money(b.squarePrice)} each.</p>
    ${payMethods(b.payHandles).length ? html`<p class="pay-how">Pay your organizer: ${payChips({ amount: bal.owed, note })}</p>` : ''}
  </div>`;
}

// Squares that are winning a game or quarter in progress.
function liveLeads() {
  const pay = view.board.payouts.rounds;
  const out = [];
  for (const r of view.results) {
    if (r.prize != null || r.status !== 'in' || pay[keyOf(r)]?.enabled === false) continue;
    const g = (view.games || []).find((x) => x.id === r.gameId);
    const label = quarters() ? (SHORT_UNIT[r.payoutKey] || r.unitLabel || 'this quarter')
      : g ? `${teamName(g.away)} at ${teamName(g.home)}` : 'this game';
    out.push({ r, g, holder: r.holder, label, amount: pay[keyOf(r)]?.amount || 0 });
  }
  return out;
}

// One line between the title and the grid: the countdown before the board locks; then the
// live game, else the next one, else the last result. Never taller than two short rows, so
// the grid stays above the fold on a phone.
function now() {
  const b = view.board;
  const games = view.games || [];
  const live = games.find((g) => g.status === 'in');
  if (!b.locked && b.tipoff && !live) return preStart();
  if (!games.length) return '';
  if (live) return html`${nowLine(live, 'live')}${liveRow()}`;
  const next = games.filter((g) => g.status === 'pre').sort((x, y) => new Date(x.date) - new Date(y.date))[0];
  if (next) return nowLine(next, 'next');
  const last = games.filter((g) => g.status === 'post').sort((x, y) => new Date(y.date) - new Date(x.date))[0];
  return last ? nowLine(last, 'final') : '';
}

function preStart() {
  const b = view.board, e = ev();
  const filled = takenCount();
  const rounds = Object.values(b.payouts.rounds || {}).filter((r) => r.enabled).length;
  const pays = `${isBranded(b) ? 'Prizes worth' : 'Pays'} ${money(view.totals.pool)} across ${rounds} ${quarters() ? 'quarter' : 'round'}${rounds === 1 ? '' : 's'}`;
  return html`
    <section class="nowline" aria-label="Before ${e.startWord || 'the start'}">
      <span class="nowline-big num">${countdown(b.tipoff)}</span>
      <span class="nowline-grow">until ${e.startWord || 'the start'} · ${fmtDayLong(b.tipoff)}, ${fmtTime(b.tipoff)}</span>
      <span class="nowline-pills">
        <span class="pill ${drawn() ? 'is-ok' : 'is-wait'}" title="${drawRecord() || 'Numbers not drawn yet'}">${drawn() ? 'Numbers drawn' : 'Numbers not drawn'}</span>
        <span class="pill ${filled === 100 ? 'is-ok' : 'is-warn'}" title="${filled === 100 ? 'Every square has a name' : `${100 - filled} ${100 - filled === 1 ? 'square' : 'squares'} still open`}"><span><span class="num">${filled}</span>/100 filled</span></span>
        <span class="pill is-wait">${pays}</span>
      </span>
    </section>`;
}

function nowLine(g, kind) {
  const r = quarters() ? liveLeads()[0]?.r : resultFor(g.id);
  const pay = view.board.payouts.rounds;
  const amount = r ? (pay[keyOf(r)]?.enabled ? pay[keyOf(r)].amount : 0) : 0;
  const tbd = (t) => !t || !(t.short || t.name) || /^tbd$/i.test(t.short || t.name || '');
  const name = (t) => (tbd(t) ? 'TBD' : t.abbr || t.short || t.name);
  const team = (t) => html`<span class="nowline-team">${t && t.logo ? html`<img class="logo" src="${t.logo}" alt="" width="20" height="20" loading="lazy">` : ''}<span>${name(t)}</span>${kind !== 'next' ? html`<b class="num">${scoreDigits(t && t.score)}</b>` : ''}</span>`;
  let lead = '', tail = '';
  if (kind === 'live') {
    lead = html`<span class="pill is-live">${g.statusText || 'Live'}</span>`;
    tail = r && drawn() ? html`<span class="nowline-grow">${quarters() ? (SHORT_UNIT[r.payoutKey] || 'Now') : 'Now'}: <b>${r.holder || 'Empty'}</b>${amount ? html` · <span class="num">${money(amount)}</span>` : ''}</span>` : html`<span class="nowline-grow"></span>`;
  } else if (kind === 'next') {
    lead = html`<span class="pill is-wait">Next</span>`;
    tail = html`<span class="nowline-grow">${g.timeValid === false ? fmtDayLong(g.date) : `${fmtDayLong(g.date)}, ${fmtTime(g.date)}`}${!quarters() && g.round != null && pay[g.round]?.enabled ? html` · pays <span class="num">${money(pay[g.round].amount)}</span>` : ''}</span>`;
  } else {
    lead = html`<span class="pill is-wait">Final</span>`;
    tail = r ? html`<span class="nowline-grow"><b>${r.holder || 'Empty square'}</b>${r.prize ? html` <span class="prize num">+${money(r.prize)}</span>` : ''}</span>` : html`<span class="nowline-grow"></span>`;
  }
  return html`
    <section class="nowline ${kind === 'live' ? 'is-live' : ''}" aria-label="${kind === 'live' ? 'Live game' : kind === 'next' ? 'Next game' : 'Last result'}">
      ${lead}
      <span class="nowline-teams">${team(g.away)}<span class="nowline-at">at</span>${team(g.home)}</span>
      ${tail}
    </section>`;
}

// ── Lock Screen Live Activity (iOS app, docs/LIVE_ACTIVITY.md) ─────────────────────────────
// One button under the live line: start it, and the score and the winning square follow the
// person to the Lock Screen and the Dynamic Island; the activity is updated on every poll here
// and by the server once the app is in the background.
function liveRow() {
  if (!liveAvail || !drawn()) return '';
  const on = liveAct && liveAct.boardId === view.board.id;
  return html`<p class="live-row"><button type="button" class="btn small ${on ? 'ghost' : ''}" data-action="live-activity">${on ? 'Remove from Lock Screen' : 'Show on Lock Screen'}</button>${on ? '' : html`<span class="hint">Score and the winning square, without opening the app.</span>`}</p>`;
}
// The activity's content: plain text the page already shows, for the live game (or the last one).
function liveState() {
  const games = view.games || [];
  const g = games.find((x) => x.status === 'in') || games.filter((x) => x.status === 'post').sort((a, b) => new Date(b.date) - new Date(a.date))[0];
  if (!g) return null;
  const r = quarters() ? liveLeads()[0]?.r : resultFor(g.id);
  const pay = view.board.payouts.rounds;
  const amount = r && pay[keyOf(r)]?.enabled ? pay[keyOf(r)].amount : 0;
  const final = g.status === 'post';
  const q = myQuery();
  const holder = r ? r.holder || '' : '';
  const cells = q ? myCells(q) : [];
  const W = view.board.winDigits, L = view.board.loseDigits;
  const myDigits = cells.length && W && L ? cells.slice(0, 3).map(([ri, ci]) => `${W[ci]}/${L[ri]}`).join(' ') : '';
  return {
    away: teamName(g.away) || 'Away', home: teamName(g.home) || 'Home',
    awayScore: Number(g.away && g.away.score) || 0, homeScore: Number(g.home && g.home.score) || 0,
    clock: final ? 'Final' : g.statusText || 'Live',
    unit: r ? (quarters() ? (SHORT_UNIT[r.payoutKey] || r.unitLabel || 'Now') : (r.unitLabel || 'This game')) : 'Now',
    holder, mine: !!(q && holder && isMine(holder, q)), amount: Math.round(amount || 0), myDigits, final,
  };
}
async function liveStart() {
  const state = liveState();
  if (!state) return;
  try {
    const id = await startLiveActivity({ boardId: view.board.id, boardName: view.board.name, myName: findName.trim(), url: `https://playsquarespool.com/#/b/${view.board.id}`, state });
    liveAct = { id, boardId: view.board.id };
    haptic('light');
    toast('On your Lock Screen while the game is on.');
  } catch (err) { toast(errorText(err) || 'Could not start the Live Activity.', 'error'); }
}
async function liveEnd(final = false) {
  if (!liveAct) return;
  const { id } = liveAct;
  liveAct = null;
  await endLiveActivity(id, final ? liveState() : null);
}
// After each poll: keep the activity current, and let it end itself at the final.
async function liveSync() {
  if (!liveAct || liveAct.boardId !== view.board.id) return;
  const state = liveState();
  if (!state) return;
  if (state.final) return liveEnd(true);
  const ok = await updateLiveActivity(liveAct.id, state);
  if (ok === false) liveAct = null; // dismissed from the Lock Screen
}
async function liveMount(ctx) {
  if (!isNative()) return;
  if (liveAvail === null) liveAvail = await liveActivityAvailable();
  if (!liveAvail) return;
  onLiveActivityToken(({ boardId, token }) => {
    // The server keeps the Lock Screen current once the app is in the background (part 2).
    api(`/boards/${encodeURIComponent(boardId)}/live-activities`, { method: 'POST', body: { token, name: findName.trim() || undefined }, shareToken }).catch(() => {});
  });
  const mine = (await listLiveActivities()).find((a) => a.boardId === view.board.id);
  if (mine) liveAct = { id: mine.id, boardId: mine.boardId };
  if (document.querySelector('.nowline.is-live')) repaint(ctx);
}

function countdown(iso) {
  const ms = new Date(iso) - Date.now();
  if (ms <= 0) return 'Any minute';
  const m = Math.round(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d >= 120) return 'Months';
  if (d >= 21) return `${Math.round(d / 7)} weeks`;
  if (d >= 2) return `${d} days`;
  if (h >= 1) return `${h} hr ${m % 60} min`;
  return `${m} min`;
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
        return html`<button role="tab" id="day-${d}" aria-selected="${d === selectedDay ? 'true' : 'false'}" tabindex="${d === selectedDay ? '0' : '-1'}" class="day ${d === selectedDay ? 'is-on' : ''} ${d === today ? 'is-today' : ''}" data-action="day" data-day="${d}">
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
  const extras = r && r.extras ? r.extras.filter((x) => x.prize != null) : [];
  return html`<li class="list-row static unit-row">
    <span class="list-main"><span class="list-title">${label}${cfg.enabled && r ? html` <span class="label-aside muted">${money(cfg.amount)}</span>` : ''}</span>
      <span class="list-meta">${meta}</span>
      ${extras.length ? html`<span class="list-meta unit-extras">${extras.map((x) => html`<span>${KIND_LABEL[x.kind]}: <b>${x.holder || 'Empty'}</b> +${money(x.prize)}</span>`)}</span>` : ''}</span>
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
  const canEnter = view.role === 'admin' && !shareToken && view.board.locked && !view.board.past;
  const byHand = g.override ? html`<p class="game-byhand"><span class="pill is-warn" title="${g.override.note || ''}">Score entered by organizer</span>${g.override.note ? html` <span class="muted">${g.override.note}</span>` : ''}</p>` : '';
  const tools = canEnter || (view.role === 'admin' && !shareToken && g.override) ? html`<div class="game-tools">
      ${canEnter ? html`<button class="btn btn-ghost btn-sm" data-action="enter-score" data-game="${g.id}">${g.override ? 'Edit score' : 'Enter score by hand'}</button>` : ''}
      ${g.override ? html`<button class="btn btn-ghost btn-sm" data-action="revert-score" data-game="${g.id}">Revert to live feed</button>` : ''}
    </div>` : '';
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
      ${byHand}
      ${tools}
    </li>`;
}

// ── Scores by hand: the organizer types what the TV says when the feed is wrong or down ──
const Q_ROWS = [['q1', 'End of 1st quarter'], ['q2', 'Halftime'], ['q3', 'End of 3rd quarter'], ['final', 'Final (overtime included)']];
function scoreSheet(gameId) {
  const g = (view.games || []).find((x) => x.id === gameId);
  if (!g) return;
  const q = quarters();
  const ov = g.override;
  // Prefill from the override, else from the feed's line scores (cumulative).
  const cum = (side) => { const ls = (g[side].linescores || []); const out = []; let s = 0; for (const x of ls) { s += Number(x) || 0; out.push(s); } return out; };
  const ch = cum('home'), ca = cum('away');
  const pre = (i, side) => (ov ? (ov.periods ? ov.periods[i]?.[side] : '') : (q ? (side === 'home' ? ch[i] : ca[i]) : g[side].score)) ?? '';
  const rows = q ? Q_ROWS : [['final', 'Score']];
  openSheet(`Enter score · ${teamName(g.away)} at ${teamName(g.home)}`, html`
    <form data-form="score" class="form" novalidate data-game="${g.id}">
      <p class="hint">Use this when the live feed is wrong, late or down. ${q ? 'Type the score on the board at the end of each quarter, as a running total; leave quarters that haven’t been played blank.' : 'Type the score as it stands; tick “final” when the game is over.'} The board pays on what you enter, and the change is on the public activity log. You can switch back to the feed any time.</p>
      <table class="score-entry"><thead><tr><th></th><th scope="col">${teamName(g.away)}</th><th scope="col">${teamName(g.home)}</th></tr></thead>
        <tbody>${rows.map(([k, label], i) => html`<tr><th scope="row">${label}</th>
          <td><input class="num" name="away:${i}" type="number" inputmode="numeric" min="0" max="300" value="${pre(i, 'away')}" aria-label="${teamName(g.away)} ${label}"></td>
          <td><input class="num" name="home:${i}" type="number" inputmode="numeric" min="0" max="300" value="${pre(i, 'home')}" aria-label="${teamName(g.home)} ${label}"></td></tr>`)}</tbody></table>
      ${q ? html`<p class="hint">Filling in the Final row marks the game over.</p>` : html`<label class="check"><input type="checkbox" name="final" ${ov ? (ov.final ? 'checked' : '') : (g.status === 'post' ? 'checked' : '')}> The game is over (final score)</label>`}
      <label class="field"><span>Why <span class="muted">(optional, shown to everyone)</span></span>
        <input name="note" maxlength="120" placeholder="e.g. Feed stuck at halftime" value="${ov && ov.note ? ov.note : ''}"></label>
      <p class="form-error" id="score-error" role="alert" hidden></p>
      <button class="btn btn-primary btn-block" type="submit">Save score</button>
    </form>`);
}

async function submitScore(el, ctx) {
  const f = Object.fromEntries(new FormData(el));
  const gameId = el.dataset.game;
  const q = quarters();
  const errBox = el.querySelector('#score-error');
  const showErr = (m) => { errBox.textContent = m; errBox.hidden = !m; };
  showErr('');
  const periods = [];
  const n = q ? 4 : 1;
  for (let i = 0; i < n; i++) {
    const a = String(f[`away:${i}`] ?? '').trim(), h = String(f[`home:${i}`] ?? '').trim();
    if (!a && !h) break;
    if (!a || !h) { showErr('Fill in both teams for each period you enter.'); return; }
    periods.push({ home: Number(h), away: Number(a) });
  }
  if (!periods.length) { showErr('Enter at least one score.'); return; }
  const final = q ? periods.length === 4 : !!f.final;
  try {
    view = await api(`/admin/boards/${view.board.id}/scores/${encodeURIComponent(gameId)}`, { method: 'PUT', body: { periods, final, note: String(f.note || '').trim() || undefined } });
  } catch (e) { showErr(errorText(e)); return; }
  closeSheet();
  toast('Score saved. The board pays on it until you revert.');
  repaint(ctx);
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
  for (const r of allWins()) {
    if (r.row == null || r.col == null) continue;
    const k = r.row + ':' + r.col;
    (map[k] ||= { total: 0, wins: 0, live: false, list: [] });
    map[k].list.push(r);
    // A quarter can be paid while its game is still live, so a prize counts as a win on its own.
    const won = r.prize != null || r.status === 'post';
    if (won) { map[k].wins++; map[k].total += r.prize || 0; }
    else if (r.status === 'in' && view.board.payouts.rounds[keyOf(r)]?.enabled !== false) {
      map[k].live = true;
      map[k].liveAmount = view.board.payouts.rounds[keyOf(r)]?.amount || 0;
    }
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
  // Crosshair: the row and column of every square that is winning right now.
  const nowCols = new Set(), nowRows = new Set();
  for (const [k, w] of Object.entries(wins)) if (w.live) { const [r, c] = k.split(':'); nowRows.add(+r); nowCols.add(+c); }
  const anyWon = Object.values(wins).some((w) => w.wins);
  const heat = W && L && oddsOn ? heatFor(digits, ev(), oddsUnit || nextUnitKey()) : null;
  return html`
    ${(!W || !L) && b.locked ? html`<p class="banner">Numbers not drawn yet. Your organizer draws them before ${sw}; they show here as soon as they do.</p>` : ''}
    ${W && L ? oddsBar(heat) : digitStrip()}
    <div class="grid-scroll" tabindex="0" aria-label="Pool grid. Columns are ${ax.colWho}’s last digit; rows are ${ax.rowWho}’s last digit.">
      <table class="pool${revealDraw ? ' is-revealing' : ''}">
        <caption class="sr-only">Pool grid, 10 by 10. Column headers are ${ax.colWho}’s last digit, row headers are ${ax.rowWho}’s last digit.${W && L ? '' : ' Numbers are not drawn yet.'}</caption>
        <thead>
          <tr><th class="corner" scope="col"><span class="axis-w" aria-hidden="true">${ax.colShort}</span><span class="axis-l" aria-hidden="true">${ax.rowShort}</span><span class="sr-only">${ax.colShort} across, ${ax.rowShort} down</span></th>
            ${Array.from({ length: 10 }, (_, c) => html`<th scope="col" class="num rv rv-${c}${nowCols.has(c) ? ' is-now' : ''}" aria-label="${W ? `${ax.colShort} ${W[c]}` : `${ax.colShort} column ${c + 1}, not drawn`}${nowCols.has(c) ? ', current' : ''}">${W ? W[c] : '–'}</th>`)}</tr>
        </thead>
        <tbody>
          ${b.grid.map((row, ri) => html`
            <tr><th scope="row" class="num rv rv-${ri + 10}${nowRows.has(ri) ? ' is-now' : ''}" aria-label="${L ? `${ax.rowShort} ${L[ri]}` : `${ax.rowShort} row ${ri + 1}, not drawn`}${nowRows.has(ri) ? ', current' : ''}">${L ? L[ri] : '–'}</th>
              ${row.map((nm, ci) => {
                const w = wins[ri + ':' + ci];
                const hit = q && nm && nm.toLowerCase().includes(q);
                const taken = !nm && b.namesHidden && isTaken(ri, ci);
                const inNow = !(w && w.live) && (nowRows.has(ri) || nowCols.has(ci));
                const p = heat ? heat.probs[L[ri]][W[ci]] : null;
                const cls = ['cell', w && w.wins ? 'has-win' : '', w && w.live ? 'is-live' : '', inNow ? 'in-now' : '', hit ? 'is-hit' : '', q && !hit ? 'is-dim' : '', taken ? 'is-taken' : '', heat ? `heat-${heatBucket(p)}` : ''].join(' ');
                const where = W && L ? `${ax.colShort} ${W[ci]}, ${ax.rowShort} ${L[ri]}` : `row ${ri + 1}, column ${ci + 1}`;
                const label = `${nm || (taken ? 'Taken square' : 'Empty square')}, ${where}${w && w.total ? ', won ' + money(w.total) : ''}${w && w.live ? ', winning right now' + (w.liveAmount ? ' for ' + money(w.liveAmount) : '') : ''}${hit ? ', yours' : ''}`;
                return html`<td class="${cls}"><button class="cell-btn" data-action="cell" data-r="${ri}" data-c="${ci}" aria-label="${label}" data-pop="${w && (w.wins || w.live) ? '1' : ''}">
                  <span class="cell-name">${nm || ''}</span>
                  ${w && w.total ? html`<span class="cell-amt num">${money(w.total)}${w.wins > 1 ? html`<span class="cell-x">×${w.wins}</span>` : ''}</span>` : ''}
                  ${w && w.live ? html`<span class="cell-live" aria-hidden="true"><span class="cell-live-ring"></span><span class="cell-live-badge">$</span></span>` : ''}
                  ${heat && !(w && w.total) ? html`<span class="cell-odds num" aria-hidden="true">${pct(p)}</span>` : ''}
                </button></td>`;
              })}
            </tr>`)}
        </tbody>
      </table>
    </div>
    ${nowRows.size || anyWon || q || b.namesHidden || heat ? html`<ul class="grid-legend" aria-label="Legend">
      ${heat ? html`<li><span class="lg lg-heat"></span>Odds: darker came up more often</li>` : ''}
      ${b.namesHidden ? html`<li><span class="lg lg-taken"></span>Taken (name hidden)</li>` : ''}
      ${nowRows.size ? html`<li><span class="lg lg-live"><span class="cell-live-badge">$</span></span>Winning right now</li>` : ''}
      ${anyWon ? html`<li><span class="lg lg-won"></span>Won</li>` : ''}
      ${q ? html`<li><span class="lg lg-you"></span>Yours</li>` : ''}
    </ul>` : ''}
    <p class="fine">${gridHint(ax)}${drawn() ? html` ${drawRecord()}` : ''}${heat ? html` Odds from ${heat.total.toLocaleString('en-US')} ${heat.name} games, ${seasonSpan(heat.seasons)} (ESPN): how often each pair of last digits came up at the ${heat.unitLabel}. Past results, not a prediction.` : ''}</p>`;
}

// ── What if: type a score, see who wins ───────────────────────────────────────
// Column score is the home (or winning) team's, row score the away (or losing) team's, as on the
// grid. The scenario is in the sheet's URL so it can be shared and reopens the same way.
let whatIf = null; // { col, row, unit }
function whatIfDefaults() {
  const lead = liveLeads()[0];
  const sc = lead ? unitScore(lead.r, lead.g) : null;
  const ax = axes(ev());
  if (sc) return { col: ax.homeAway ? sc.home : Math.max(sc.home, sc.away), row: ax.homeAway ? sc.away : Math.min(sc.home, sc.away), unit: lead.r.payoutKey };
  return { col: ev().sport === 'basketball' ? 70 : 24, row: ev().sport === 'basketball' ? 65 : 17, unit: nextUnitKey() };
}
function whatIfUrl(w) {
  const base = shareToken ? `#/s/${shareToken}` : `#/b/${view.board.id}`;
  return `${location.origin}${location.pathname}${base}/w/${w.col}-${w.row}${quarters() && w.unit ? `/${w.unit}` : ''}`;
}
function whatIfOutcome(w) {
  const b = view.board, ax = axes(ev());
  const sq = squareAt(ax.homeAway ? w.col : Math.max(w.col, w.row), ax.homeAway ? w.row : Math.min(w.col, w.row));
  if (!sq) return null;
  const nm = b.grid[sq.r][sq.c];
  const holder = nm || (b.namesHidden && isTaken(sq.r, sq.c) ? 'Someone (name hidden until the draw)' : 'Nobody: that square is open');
  const rk = quarters() ? (w.unit || 'final') : null;
  const cfg = rk ? (b.payouts.rounds[rk] || {}) : null;
  const unitLabel = rk ? (units().find((u) => u.key === rk)?.label || rk) : 'the game';
  const branded = b.kind === 'branded';
  const prize = rk ? (cfg.enabled ? (branded && b.brand?.prizes?.[rk]) || (cfg.amount ? money(cfg.amount) : null) : null) : null;
  return { ...sq, holder, isSomeone: !!nm, unitLabel, prize, paid: rk ? !!cfg.enabled : true };
}
function whatIfSheet(init) {
  whatIf = init || whatIf || whatIfDefaults();
  const ax = axes(ev());
  const g = (view.games || []).find((x) => x.status !== 'post') || (view.games || [])[0];
  const colName = ax.homeAway ? teamName(g?.home) || ax.col : 'Winning team';
  const rowName = ax.homeAway ? teamName(g?.away) || ax.row : 'Losing team';
  const unitName = { q1: 'Q1', q2: 'Half', q3: 'Q3', final: 'Final' };
  openSheet('What if…', html`
    <form data-form="what-if" class="form" novalidate>
      <p class="sheet-text">Type a score and see which square it pays. ${quarters() ? 'Pick the quarter it would end.' : ''}</p>
      <div class="whatif-scores">
        <label class="field"><span>${rowName}</span><input class="num" name="row" type="number" inputmode="numeric" min="0" max="200" value="${whatIf.row}"></label>
        <span class="whatif-dash" aria-hidden="true">–</span>
        <label class="field"><span>${colName}</span><input class="num" name="col" type="number" inputmode="numeric" min="0" max="200" value="${whatIf.col}"></label>
      </div>
      ${quarters() ? html`<div class="seg-pills seg-mini" role="group" aria-label="At the end of">
        ${units().map((u) => html`<button type="button" class="${(whatIf.unit || 'final') === u.key ? 'is-active' : ''}" data-action="what-if-unit" data-unit="${u.key}">${unitName[u.key] || u.label}</button>`)}
      </div>` : ''}
      <div id="what-if-out" class="whatif-out" aria-live="polite">${whatIfResult()}</div>
      <div class="row-actions">
        <button class="btn btn-primary" type="button" data-action="what-if-share">Share this scenario</button>
        <button class="btn btn-secondary" type="button" data-action="what-if-square">Show the square</button>
      </div>
    </form>`);
}
function whatIfResult() {
  const o = whatIfOutcome(whatIf);
  if (!o) return html`<p class="muted">Numbers aren’t drawn yet.</p>`;
  const ax = axes(ev());
  const W = view.board.winDigits, L = view.board.loseDigits;
  return html`
    <p class="whatif-line">${ax.colShort} <b class="num">${W[o.c]}</b> · ${ax.rowShort} <b class="num">${L[o.r]}</b></p>
    <p class="whatif-who">${o.isSomeone ? html`<b>${o.holder}</b> wins ${o.unitLabel}` : o.holder}${o.isSomeone && o.prize ? html` · <b class="num is-money">${o.prize}</b>` : ''}${o.isSomeone && !o.paid ? html` <span class="muted">(not paid in this pool)</span>` : ''}</p>`;
}
function readWhatIf() {
  const f = document.querySelector('form[data-form="what-if"]');
  if (!f) return;
  const n = (v) => Math.max(0, Math.min(200, Math.round(Number(v) || 0)));
  whatIf = { ...whatIf, col: n(f.col.value), row: n(f.row.value) };
  const out = document.getElementById('what-if-out');
  if (out) mount(out, whatIfResult());
}
async function shareWhatIf() {
  const o = whatIfOutcome(whatIf);
  if (!o) return;
  const ax = axes(ev());
  const g = (view.games || []).find((x) => x.status !== 'post') || (view.games || [])[0];
  const colName = ax.homeAway ? teamName(g?.home) || 'home' : 'the winner';
  const rowName = ax.homeAway ? teamName(g?.away) || 'away' : 'the loser';
  const text = `What if ${o.unitLabel === 'the game' ? 'it ends' : `${o.unitLabel} ends`} ${rowName} ${whatIf.row}, ${colName} ${whatIf.col}? ${o.isSomeone ? `${o.holder} wins${o.prize ? ` ${o.prize}` : ''}` : 'Nobody wins: that square is open'} on ${view.board.name}. Try your own:`;
  const url = whatIfUrl(whatIf);
  const r = await shareLink({ title: view.board.name, text, url });
  if (r === 'fallback') { try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Copied.'); } catch { toast(`${text} ${url}`); } }
}

// ── Historical odds ───────────────────────────────────────────────────────────
// The next payout unit still to be decided (the heat map defaults to it).
function nextUnitKey() {
  if (!quarters()) return 'final';
  const paid = new Set(view.results.filter((r) => r.prize != null).map((r) => r.payoutKey));
  const rounds = view.board.payouts.rounds || {};
  const next = units().find((u) => rounds[u.key]?.enabled && !paid.has(u.key));
  return next ? next.key : 'final';
}

// Before the draw: which digits have been best and worst, so people know what to hope for.
function digitStrip() {
  const s = digitSummary(digits, ev());
  if (!s) return '';
  const list = (a) => a.map((n) => html`<b class="num">${n}</b>`).reduce((acc, x, i) => (i ? html`${acc}${i === a.length - 1 ? ' and ' : ', '}${x}` : x), '');
  return html`<p class="odds-strip">${sportIcons[ev().sport] ? sportIcons[ev().sport]() : ''} <span>Before the draw: historically the luckiest numbers are ${list(s.best)}; the unluckiest are ${list(s.worst)}. <span class="muted">${s.games.toLocaleString('en-US')} ${s.name} games, ${seasonSpan(s.seasons)}.</span></span></p>`;
}

// After the draw: a toggle for the heat map and, on quarter boards, which quarter it shows.
function oddsBar(heat) {
  if (!digits) return '';
  const t = heatFor(digits, ev(), 'final');
  if (!t) return '';
  const unitName = { q1: 'Q1', q2: 'Half', q3: 'Q3', final: 'Final' };
  return html`<div class="odds-bar">
      <button class="btn btn-ghost btn-sm${oddsOn ? ' is-on' : ''}" data-action="odds" aria-pressed="${oddsOn ? 'true' : 'false'}">${oddsOn ? 'Hide odds' : 'Show odds'}</button>
      ${heat && t.units.length > 1 ? html`<div class="seg-pills seg-mini" role="group" aria-label="Odds for">
        ${t.units.map((k) => html`<button class="${heat.unit === k ? 'is-active' : ''}" data-action="odds-unit" data-unit="${k}" aria-pressed="${heat.unit === k ? 'true' : 'false'}">${unitName[k]}</button>`)}
      </div>` : ''}
      ${!oddsOn ? html`<span class="odds-hint">How often each square's numbers have come up in ${t.games.toLocaleString('en-US')} ${t.name} games.</span>` : ''}
    </div>`;
}

function oddsLine(ri, ci) {
  const b = view.board;
  if (!(b.winDigits && b.loseDigits)) return '';
  const h = heatFor(digits, ev(), oddsUnit || nextUnitKey());
  if (!h) return '';
  const p = h.probs[b.loseDigits[ri]][b.winDigits[ci]];
  return html`<p class="sheet-text muted">Historically ${pct(p)} of ${h.name} ${h.unitLabel} scores landed here (No. ${h.rank[b.loseDigits[ri]][b.winDigits[ci]]} of 100).</p>`;
}

// Keepsakes: once the numbers are in, the board can be printed as a poster; once a payout has
// landed, each win has a card to share. Both carry the sponsor and a Squares Pool credit.
function keepsakeBar() {
  if (!drawn()) return '';
  const finals = view.results.filter((r) => r.prize != null);
  const top = finals.slice().sort((a, b) => b.prize - a.prize)[0];
  return html`
    <div class="keepsakes">
      <button class="btn btn-secondary btn-sm" data-action="what-if">${tabIcons.payouts()}What if…</button>
      ${finals.length ? html`<a class="btn btn-secondary btn-sm" href="${shareToken ? `#/s/${shareToken}/recap` : `#/b/${view.board.id}/recap`}">${tabIcons.standings()}${view.board.past ? 'Season recap' : 'Recap so far'}</a>` : ''}
      <button class="btn btn-secondary btn-sm" data-action="print-poster">${tabIcons.grid()}Print poster</button>
      ${top ? html`<button class="btn btn-secondary btn-sm" data-action="win-card" data-game="${top.gameId}" data-key="${top.payoutKey}">${tabIcons.payouts()}Share a winner card</button>` : ''}
      <span class="keepsakes-hint">${top ? 'Tap any win in a square or the Money tab to share its card.' : 'Try a score and see who it pays; share it with the group.'}</span>
    </div>`;
}

function resultByKey(gameId, key) {
  return view.results.find((r) => String(r.gameId) === String(gameId) && String(r.payoutKey) === String(key)) || null;
}

function gridHint(ax) {
  const tap = quarters() ? 'Tap a square to see its quarters.' : 'Tap a square to see its games.';
  if (!ax.homeAway) return `${tap} Across the top: the winning team’s last digit. Down the side: the losing team’s.`;
  return ax.named
    ? `${tap} Across the top: ${ax.colWho}’s last digit. Down the side: ${ax.rowWho}’s.`
    : `${tap} Across the top: the home team’s last digit. Down the side: the away team’s.`;
}

function cellDetails(ri, ci) {
  const b = view.board;
  const nm = b.grid[ri][ci] || (b.namesHidden && isTaken(ri, ci) ? 'Taken square' : 'Empty square');
  const list = (cellWins()[ri + ':' + ci] || { list: [] }).list;
  const ax = axes(ev());
  const digits = !(b.winDigits && b.loseDigits) ? 'Numbers not drawn yet'
    : ax.homeAway && !ax.named ? `Home ends in ${b.winDigits[ci]}, away ends in ${b.loseDigits[ri]}`
    : ax.homeAway ? `${ax.col} ends in ${b.winDigits[ci]}, ${ax.row} ends in ${b.loseDigits[ri]}`
    : `Winner ends in ${b.winDigits[ci]}, loser ends in ${b.loseDigits[ri]}`;
  const paidLine = b.squarePrice && b.grid[ri][ci] ? html`<p class="sheet-text ${b.paid[ri][ci] ? 'is-paid' : 'is-unpaid'}">${b.paid[ri][ci] ? 'Paid' : `Not paid yet · ${money(b.squarePrice)}`}</p>` : '';
  const body = html`
    <p class="sheet-text">${digits}</p>
    ${oddsLine(ri, ci)}
    ${paidLine}
    ${list.length ? html`<ul class="list">${list.map(resultLine)}</ul>` : html`<p class="muted">${quarters() ? 'No quarter has landed on this square yet.' : 'No games have landed on this square yet.'}</p>`}
  `;
  return { title: nm, body };
}

function cellSheet(ri, ci) {
  const d = cellDetails(ri, ci);
  openSheet(d.title, d.body);
}

// Hover card on desktop: the same details the tap sheet shows, without leaving the grid.
// Only squares that have won or are winning get one; touch devices keep the sheet.
const HOVER_OK = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;
let popEl = null, popTimer = null, popFor = null;
function hidePop() {
  clearTimeout(popTimer); popTimer = null; popFor = null;
  if (popEl) { popEl.remove(); popEl = null; }
}
function showPop(btn) {
  const ri = +btn.dataset.r, ci = +btn.dataset.c;
  if (popFor === btn) return;
  hidePop();
  popFor = btn;
  const d = cellDetails(ri, ci);
  popEl = document.createElement('div');
  popEl.className = 'cell-pop';
  popEl.setAttribute('role', 'tooltip');
  mount(popEl, html`<p class="cell-pop-title">${d.title}</p>${d.body}`);
  document.body.appendChild(popEl);
  const r = btn.getBoundingClientRect();
  const pw = popEl.offsetWidth, ph = popEl.offsetHeight, pad = 8;
  let left = r.left + r.width / 2 - pw / 2;
  left = Math.max(pad, Math.min(left, window.innerWidth - pw - pad));
  let top = r.top - ph - 10;
  if (top < pad) { top = r.bottom + 10; popEl.classList.add('is-below'); }
  popEl.style.left = `${Math.round(left)}px`;
  popEl.style.top = `${Math.round(top)}px`;
  popEl.style.setProperty('--arrow-x', `${Math.round(r.left + r.width / 2 - left)}px`);
}
function onPopOver(e) {
  const btn = e.target.closest?.('.cell-btn[data-pop="1"]');
  if (!btn) return;
  clearTimeout(popTimer);
  popTimer = setTimeout(() => showPop(btn), 120);
}
function onPopOut(e) {
  const btn = e.target.closest?.('.cell-btn');
  if (!btn) return;
  const to = e.relatedTarget;
  if (to && (btn.contains(to) || popEl?.contains(to))) return;
  hidePop();
}
function installHover(root) {
  if (!HOVER_OK()) return;
  root.addEventListener('mouseover', onPopOver);
  root.addEventListener('mouseout', onPopOut);
  root.addEventListener('focusin', (e) => { const b = e.target.closest?.('.cell-btn[data-pop="1"]'); if (b) showPop(b); });
  root.addEventListener('focusout', onPopOut);
  root.addEventListener('click', hidePop, true);
  window.addEventListener('scroll', hidePop, { passive: true, capture: true });
  installHover._root = root;
}
function removeHover() {
  hidePop();
  const root = installHover._root;
  if (!root) return;
  root.removeEventListener('mouseover', onPopOver);
  root.removeEventListener('mouseout', onPopOut);
  root.removeEventListener('click', hidePop, true);
  window.removeEventListener('scroll', hidePop, { passive: true, capture: true });
  installHover._root = null;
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
  const kind = r.kind && r.kind !== 'win' ? ` · ${KIND_LABEL[r.kind]}` : '';
  return html`
    <li class="list-row static">
      <span class="list-main">
        <span class="list-title">${title}</span>
        <span class="list-meta">${label}${kind} · ${live ? 'In progress' : new Date(r.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
      </span>
      ${live ? liveDot() : r.prize ? html`<span class="prize num">${isBranded(view.board) ? prizeOf(keyOf(r), r.prize) : `+${money(r.prize)}`}</span>` : html`<span class="muted">—</span>`}
      ${r.prize && (!r.kind || r.kind === 'win') ? html`<button class="icon-btn card-btn" data-action="win-card" data-game="${r.gameId}" data-key="${r.payoutKey}" aria-label="Share a winner card for ${r.holder || 'this square'}" title="Share a winner card">${tabIcons.payouts()}</button>` : ''}
    </li>`;
}

// ── Money: totals, leaders, payouts, activity ─────────────────────────────
function moneyTab() {
  return html`${standingsTab()}
    ${sidePotSection()}
    <h2 class="list-label">${isBranded(view.board) ? 'Prizes' : 'Payouts'}</h2>${payoutsTab()}
    ${houseRules()}
    <h2 class="list-label">Activity log <span class="label-aside"><span class="num">${view.activity.length}</span></span></h2>${activityTab()}`;
}

// ── House rules: the organizer's own words, a link and a photo of the sheet ──
const hasRules = () => { const r = view.board.rules || {}; return !!(r.text || r.url || r.image); };
function rulesBody() {
  const r = view.board.rules || {};
  return html`
    ${r.text ? html`<div class="rules-text">${r.text.split(/\n{2,}/).map((p) => html`<p>${p.split('\n').map((line, i) => (i ? html`<br>${line}` : line))}</p>`)}</div>` : ''}
    ${r.url ? html`<p><a class="rules-link" href="${r.url}" target="_blank" rel="noopener noreferrer">Full rules ↗</a></p>` : ''}
    ${r.image ? html`<a class="rules-img" href="${mediaUrl(r.image)}" target="_blank" rel="noopener"><img src="${mediaUrl(r.image)}" alt="Photo of the rules sheet" loading="lazy"></a>` : ''}`;
}
function houseRules() {
  if (!hasRules()) return '';
  return html`<h2 class="list-label">House rules <span class="label-aside">· set by your organizer</span></h2><section class="card rules-card">${rulesBody()}</section>`;
}
function rulesSheet() { openSheet('House rules', html`${rulesBody()}<p class="fine">Written by your organizer. Squares Pool doesn’t enforce or arbitrate house rules.</p>`); }

function standingsTab() {
  const t = view.totals;
  return html`
    <div class="stats">
      <div class="stat"><span class="stat-val num">${money(t.paid)}</span><span class="stat-label">${isBranded(view.board) ? 'Won so far' : 'Paid out'}</span></div>
      <div class="stat"><span class="stat-val num">${money(t.remaining)}</span><span class="stat-label">Still to play for</span></div>
      ${quarters()
        ? html`<div class="stat"><span class="stat-val num">${view.results.filter((r) => r.prize != null).length} of ${units().length}</span><span class="stat-label">${isBranded(view.board) ? 'Quarters won' : 'Quarters paid'}</span></div>`
        : html`<div class="stat"><span class="stat-val num">${t.gamesFinal}</span><span class="stat-label">Games final</span></div>`}
    </div>
    <h2 class="list-label">Leaders</h2>
    ${view.leaderboard.length ? html`
      <ol class="list standings">
        ${view.leaderboard.map((r, i) => html`
          <li><button class="list-row" data-action="person" data-name="${r.name}">
            <span class="rank num">${i + 1}</span>
            <span class="list-main"><span class="list-title">${r.name}</span>
              <span class="list-meta">${r.wins} win${r.wins === 1 ? '' : 's'}${isMine(r.name) ? ' · you' : ''}</span></span>
            <span class="prize num">${money(r.total)}</span>
          </button></li>`)}
      </ol>` : html`<div class="empty"><h2>No winners yet</h2><p>${quarters() ? 'Standings fill in at the end of each quarter.' : 'Standings fill in as games go final.'}</p></div>`}`;
}

function personSheet(nm) {
  const list = allWins().filter((r) => r.holder === nm && (quarters() ? r.prize != null : r.status === 'post'));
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
        const branded = isBranded(view.board);
        const prizeText = branded && view.board.brand && view.board.brand.prizes ? view.board.brand.prizes[rk] : null;
        const meta = !cfg.enabled ? (branded ? 'No prize this round' : 'Not paid in this pool')
          : q ? (winners ? `1 × · ${branded ? 'Won' : 'Paid'}` : `1 × · ${branded ? 'Not won yet' : 'Not paid yet'}`)
          : `${n} game${n === 1 ? '' : 's'} · ${winners} ${branded ? 'won' : 'paid'}`;
        return html`<li><button class="list-row" data-action="round" data-round="${rk}" ${cfg.enabled ? '' : 'disabled'}>
          <span class="list-main"><span class="list-title">${u.label}${prizeText && cfg.enabled ? html` <span class="label-aside muted">${prizeText}</span>` : ''}</span>
            <span class="list-meta">${meta}</span></span>
          <span class="amount num">${cfg.enabled ? money(cfg.amount) : '—'}</span>
        </button></li>`;
      })}
    </ul>
    ${rulesText()}
    <div class="total-row"><span>${isBranded(view.board) ? (ruleOn('reverse') || ruleOn('touching') ? 'Prizes worth (up to)' : 'Prizes worth') : ruleOn('reverse') || ruleOn('touching') ? 'Total pool (up to)' : 'Total pool'}</span><span class="num">${money(view.totals.pool)}</span></div>
    ${view.board.squarePrice ? html`<div class="total-row"><span>Per square</span><span class="num">${money(view.board.squarePrice)}</span></div>
      ${payMethods(view.board.payHandles).length ? html`<p class="pay-how">Pay your organizer: ${payChips()}</p>` : ''}` : ''}
    <p class="fine">${q
      ? 'At the end of each quarter, the last digit of each team’s total score picks one square. Whoever holds it gets that quarter’s prize. Overtime counts toward the final score.'
      : 'When a game ends, the last digit of each team’s score picks one square. Whoever holds it gets that round’s prize.'} ${isBranded(view.board)
      ? html`Prizes are provided by ${view.board.sponsor ? view.board.sponsor.name : 'the business running this board'}. Squares are free; no purchase is necessary and this app doesn’t collect or send money.${view.board.brand && view.board.brand.terms ? html` ${view.board.brand.terms}` : ''}`
      : 'Payouts are set by your organizer; this app doesn’t collect or send money.'}</p>`;
}

// The board's bonus rules, in words.
function rulesText() {
  const r = rulesOf();
  const parts = [];
  if (r.reverse && r.reverse.enabled) parts.push(html`<li><b>Reverse square</b> pays ${r.reverse.percent}% of each payout: the square where the two digits are swapped${ev().axis === 'home-away' ? ' (away digit across, home digit down)' : ' (loser’s digit across, winner’s down)'}. If both digits match, there is no reverse.</li>`);
  if (r.touching && r.touching.enabled) parts.push(html`<li><b>Touching squares</b> pay ${r.touching.percent}% of each payout to each square directly above, below, left and right of the winner. Edges and corners have fewer neighbors.</li>`);
  if (r.upset && r.upset.enabled) parts.push(html`<li><b>Upset bonus</b> pays ${money(r.upset.perPoint)} a point to the winning square when the lower seed wins a game. Points are ${r.upset.mode === 'seed' ? 'the winner’s seed' : r.upset.mode === 'diffRound' ? 'the seed difference times the round' : 'the difference in seeds'} (a 16 seed over a 1 seed is ${r.upset.mode === 'seed' ? '16' : r.upset.mode === 'diffRound' ? '15 × the round' : '15'} points). Paid on top of the pool.</li>`);
  if (!parts.length) return '';
  return html`<h2 class="list-label">Bonus rules</h2><ul class="rules">${parts}</ul>`;
}

function roundSheet(rk) {
  const list = allWins().filter((r) => keyOf(r) === String(rk) && r.prize != null);
  const empty = quarters() ? 'This quarter hasn’t finished yet.' : 'No games in this round have finished yet.';
  openSheet(`${unitName(ev(), rk)} ${quarters() ? 'winner' : 'winners'}`, list.length
    ? html`<ul class="list">${list.map((r) => {
      const sc = unitScore(r) || { home: r.home.score, away: r.away.score };
      return html`<li class="list-row static"><span class="list-main"><span class="list-title">${r.holder || 'Empty square'}${r.kind !== 'win' ? html` <span class="label-aside muted">${KIND_LABEL[r.kind]}</span>` : ''}</span><span class="list-meta">${teamName(r.away)} ${sc.away}, ${teamName(r.home)} ${sc.home}</span></span><span class="prize num">+${money(r.prize || 0)}</span></li>`;
    })}</ul>`
    : html`<p class="muted">${empty}</p>`);
}

// ── Activity ──────────────────────────────────────────────────────────────
function activityTab() {
  const foot = html`<p class="fine">Every change to this board is recorded here with its time: names added or removed, the draw, payout changes and any score entered by hand. Entries can’t be edited or deleted.</p>`;
  if (!view.activity.length) return html`<p class="hint">Names, numbers, results and payouts show up here as they happen.</p>${foot}`;
  const MAX = 8;
  const items = showAllActivity ? view.activity : view.activity.slice(0, MAX);
  return html`
    <ol class="feed">
      ${items.map((a) => html`
        <li class="feed-item feed-${a.type}">
          <span class="feed-marker" aria-hidden="true"></span>
          <div class="feed-body"><p class="feed-text">${a.text}</p><time class="feed-time" datetime="${a.at}">${fmtDateTime(a.at)}</time></div>
          ${a.amount ? html`<span class="prize num">+${money(a.amount)}</span>` : ''}
        </li>`)}
    </ol>
    ${!showAllActivity && view.activity.length > MAX ? html`<button class="btn btn-ghost" data-action="more-activity">Show all ${view.activity.length}</button>` : ''}
    ${foot}`;
}

// ── Chat: the thread under the board (docs/API.md "Comments") ──────────────
const POST_NAME_KEY = () => 'postName:' + view.board.id;
function chatTab() {
  const posts = view.posts || { items: [], total: 0 };
  const name = localStorage.getItem(POST_NAME_KEY()) || findName || '';
  const off = view.board.comments === false;
  return html`
    <section class="chat">
      ${off ? html`<p class="hint">The organizer turned comments off for this board.</p>` : html`
      <form class="card chat-form" data-form="post" novalidate>
        <div class="chat-fields">
          <label class="field"><span class="sr-only">Your name</span>
            <input name="name" maxlength="40" required placeholder="Your name" value="${name}" autocomplete="nickname"></label>
          <label class="field chat-body-field"><span class="sr-only">Comment</span>
            <textarea name="body" rows="2" maxlength="500" required placeholder="${posts.items.length ? 'Say something to the group…' : 'Be the first to say something…'}"></textarea></label>
        </div>
        <div class="chat-actions"><span class="fine">Everyone with the link can read this. Be kind.</span>
          <button class="btn btn-primary btn-sm" type="submit">Post</button></div>
      </form>`}
      ${posts.items.length ? html`
        <ol class="chat-list">
          ${posts.items.map((p) => html`
            <li class="chat-item ${p.hidden ? 'is-hidden' : ''} ${p.organizer ? 'is-org' : ''}">
              <div class="chat-meta"><b class="chat-author">${p.author}</b>${p.organizer ? html`<span class="chat-org">Organizer</span>` : ''}
                <time class="feed-time" datetime="${p.at}">${relTime(p.at)}</time>
                ${p.hidden ? html`<span class="chat-hidden">Hidden</span>` : view.role === 'admin' ? html`<button class="btn btn-ghost btn-sm" data-action="hide-post" data-id="${p.id}">Hide</button>` : ''}</div>
              <p class="chat-text">${p.body.split('\n').map((line, i) => (i ? html`<br>${line}` : line))}</p>
            </li>`)}
        </ol>
        ${posts.total > posts.items.filter((p) => !p.hidden).length ? html`<p class="fine">Showing the latest ${posts.items.filter((p) => !p.hidden).length} of ${posts.total}.</p>` : ''}`
        : off ? '' : html`<div class="empty"><h2>Nothing yet</h2><p>Trash talk, payout questions, where the party is. It all goes here.</p></div>`}
    </section>`;
}

// ── Side pot: one number each, closest to the final game's total (docs/API.md "Side pot") ──
const GUESS_KEY = () => 'sidepot:' + view.board.id;
function sidePotSection() {
  const sp = view.sidePot;
  if (!sp) return '';
  const names = view.board.namesHidden ? [] : uniqueNames();
  const mine = (() => { try { return JSON.parse(localStorage.getItem(GUESS_KEY()) || 'null'); } catch { return null; } })();
  const title = sp.game ? `total points in ${sp.game.title}` : 'total points in the final game';
  const head = html`<h2 class="list-label">Side pot${sp.amount ? html` <span class="label-aside prize num">${money(sp.amount)}</span>` : ''}</h2>`;
  if (sp.open) {
    const taken = new Set(sp.taken);
    return html`${head}
      <form class="card sidepot" data-form="sidepot" novalidate>
        <p class="hint">Pick a number nobody else has: the ${title}. Closest wins${sp.amount ? ` ${money(sp.amount)}` : ''}; a tie goes to the lower number. Numbers stay secret until the board locks.${mine ? html` <b>Your number: <span class="num">${mine.guess}</span></b> (as ${mine.name}).` : ''}</p>
        <div class="sidepot-fields">
          ${names.length ? html`<label class="field"><span>Your name on the board</span>
              <select class="select" name="name" required>
                <option value="" ${!(mine && mine.name) && !findName ? 'selected' : ''}>Pick your name</option>
                ${names.map((n) => html`<option value="${n}" ${(mine && mine.name === n) || (!mine && isMine(n)) ? 'selected' : ''}>${n}</option>`)}
              </select></label>`
            : html`<label class="field"><span>Your name, as it is on the board</span><input name="name" maxlength="40" required value="${mine ? mine.name : findName}"></label>`}
          <label class="field"><span>Total points</span><input class="num" name="guess" type="number" inputmode="numeric" min="0" max="300" step="1" required value="${mine ? mine.guess : ''}" placeholder="e.g. 47"></label>
          <button class="btn btn-primary btn-sm" type="submit">${mine ? 'Change my number' : 'Lock in my number'}</button>
        </div>
        ${taken.size ? html`<p class="fine">Taken: ${[...taken].sort((a, b) => a - b).map((n) => html`<span class="taken-num num ${mine && mine.guess === n ? 'is-mine' : ''}">${n}</span>`)}</p>` : html`<p class="fine">No numbers taken yet.</p>`}
        <p class="field-error" id="sidepot-error" role="alert" hidden></p>
      </form>`;
  }
  const list = sp.guesses || [];
  const total = sp.game && sp.game.total != null ? sp.game.total : null;
  return html`${head}
    <div class="card sidepot">
      <p class="hint">${sp.final ? 'Final' : total != null ? 'So far' : 'Waiting on'}: the ${title}${total != null ? html` is <b class="num">${total}</b>` : ''}. Closest number wins${sp.amount ? ` ${money(sp.amount)}` : ''}; a tie goes to the lower number.</p>
      ${sp.leader ? html`<p class="sidepot-lead ${sp.final ? 'is-final' : ''}"><b>${sp.leader.name}</b> ${sp.final ? 'wins' : 'leads'} with <span class="num">${sp.leader.guess}</span>${sp.leader.diff ? html` (<span class="num">${sp.leader.diff}</span> off)` : ' (exactly)'}${sp.final && sp.amount ? html` · <span class="prize num">${money(sp.amount)}</span>` : ''}${isMine(sp.leader.name) ? ' · you' : ''}</p>` : ''}
      ${list.length ? html`<ul class="sidepot-list">
        ${list.map((g) => html`<li class="${sp.leader && sp.leader.name === g.name ? 'is-leader' : ''} ${isMine(g.name) ? 'is-mine' : ''}"><span class="num sidepot-num">${g.guess}</span><span>${g.name}</span>${total != null ? html`<span class="fine num">${Math.abs(g.guess - total) || 'exact'}</span>` : ''}</li>`)}
      </ul>` : html`<p class="fine">Nobody picked a number before the board locked.</p>`}
    </div>`;
}

// ── Events ────────────────────────────────────────────────────────────────
function repaint(ctx) {
  const main = document.getElementById('view');
  const scroll = main.querySelector('.grid-scroll');
  const sx = scroll ? scroll.scrollLeft : 0;
  mount(main, shell(ctx.state));
  applyTeamColor(document.documentElement, view.board.teamColor);
  watchImpressions(main);
  const s2 = main.querySelector('.grid-scroll');
  if (s2) s2.scrollLeft = sx;
  mountUpdatesCaptcha();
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
  else if (action === 'more-activity') { showAllActivity = true; repaint(ctx); }
  else if (action === 'hide-post') {
    await api(`/admin/boards/${encodeURIComponent(view.board.id)}/posts/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' });
    view = await load(ctx.params); repaint(ctx); toast('Comment hidden.');
  }
  else if (action === 'rules') rulesSheet();
  else if (action === 'what-if') whatIfSheet();
  else if (action === 'what-if-unit') { whatIf = { ...whatIf, unit: el.dataset.unit }; whatIfSheet(whatIf); }
  else if (action === 'what-if-share') await shareWhatIf();
  else if (action === 'what-if-square') { const o = whatIfOutcome(whatIf); if (o) { closeSheet(); setTimeout(() => cellSheet(o.r, o.c), 250); } }
  else if (action === 'odds') { oddsOn = !oddsOn; localStorage.setItem('odds', oddsOn ? '1' : '0'); repaint(ctx); }
  else if (action === 'live-activity') {
    if (liveAct && liveAct.boardId === view.board.id) await liveEnd(); else await liveStart();
    repaint(ctx);
  }
  else if (action === 'odds-unit') { oddsUnit = el.dataset.unit; repaint(ctx); }
  else if (action === 'enter-score') scoreSheet(el.dataset.game);
  else if (action === 'revert-score') {
    view = await api(`/admin/boards/${view.board.id}/scores/${encodeURIComponent(el.dataset.game)}`, { method: 'DELETE' });
    toast('Back on the live feed.');
    repaint(ctx);
  }
  else if (action === 'print-poster') {
    printPoster({ view, event: ev(), sport: resolveTheme(view.board.theme, ev().sport), winsByCell: cellWins(), unitName: (k) => unitName(ev(), k) });
  } else if (action === 'win-card') {
    const r = resultByKey(el.dataset.game, el.dataset.key);
    if (!r || r.prize == null) { toast('That payout has not landed yet.'); return; }
    const sc = unitScore(r) || {};
    const card = { ...r, winScore: sc.home ?? r.winScore, loseScore: sc.away ?? r.loseScore };
    await shareWinCard({ view, event: ev(), sport: resolveTheme(view.board.theme, ev().sport), result: card, unitLabel: r.unitLabel || unitName(ev(), r.payoutKey) });
  } else if (action === 'share-card-text') { await shareWinText(el.dataset.text); }
  else if (action === 'request' || action === 'request-again') requestSheet();
  else if (action === 'request-pay') { const r = pendingRequest(); if (r) requestDoneSheet(r); }
  else if (action === 'follow') {
    await api(`/boards/${view.board.id}/follow`, { method: 'POST', body: {}, shareToken: shareToken || sessionStorage.getItem('shareToken') });
    (ctx.state.followed ||= {})[view.board.id] = true;
    toast('Saved. Find it any time under Saved boards.');
    repaint(ctx);
  }
}

export async function onSubmit(form, el, ctx) {
  if (form === 'score') { await submitScore(el, ctx); return; }
  if (form === 'post') {
    const f = Object.fromEntries(new FormData(el));
    const body = { name: String(f.name || '').trim(), body: String(f.body || '').trim() };
    if (body.name.length < 2) throw new Error('Add your name first.');
    if (!body.body) throw new Error('Write something first.');
    await api(`/boards/${encodeURIComponent(view.board.id)}/posts`, { method: 'POST', body, shareToken: shareToken || sessionStorage.getItem('shareToken') });
    localStorage.setItem(POST_NAME_KEY(), body.name);
    haptic('success');
    view = await load(ctx.params); repaint(ctx);
    return;
  }
  if (form === 'updates') {
    const f = Object.fromEntries(new FormData(el));
    const errBox = el.querySelector('#updates-error');
    const showErr = (msg) => { if (errBox) { errBox.textContent = msg; errBox.hidden = !msg; } };
    showErr('');
    const email = String(f.email || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { showErr('Enter a valid email.'); return; }
    const body = { email };
    if (findName) body.name = findName;
    const cap = await captchaToken();
    if (cap !== undefined) body.captchaToken = cap || undefined;
    try {
      const res = await api(`/boards/${encodeURIComponent(view.board.id)}/updates`, { method: 'POST', body, shareToken: shareToken || sessionStorage.getItem('shareToken') });
      localStorage.setItem(UPD_KEY(), email);
      haptic('success');
      toast(res.status === 'confirmed' ? 'Updates are already on for that address.' : `Check ${email} for a confirmation link.`);
      repaint(ctx);
    } catch (err) { showErr(errorText(err)); }
    return;
  }
  if (form === 'sidepot') {
    const f = Object.fromEntries(new FormData(el));
    const errBox = el.querySelector('#sidepot-error');
    const showErr = (msg) => { if (errBox) { errBox.textContent = msg; errBox.hidden = !msg; } };
    showErr('');
    const body = { name: String(f.name || '').trim(), guess: Number(f.guess) };
    if (body.name.length < 2) { showErr('Pick your name first.'); return; }
    if (!Number.isInteger(body.guess) || body.guess < 0 || body.guess > 300) { showErr('Enter a whole number from 0 to 300.'); return; }
    try {
      const res = await api(`/boards/${encodeURIComponent(view.board.id)}/side-pot`, { method: 'POST', body, shareToken: shareToken || sessionStorage.getItem('shareToken') });
      localStorage.setItem(GUESS_KEY(), JSON.stringify(res.guess));
      if (!findName) setFind(res.guess.name);
      haptic('success');
      toast(`You’re in with ${res.guess.guess}.`);
      view = await load(ctx.params); repaint(ctx);
    } catch (err) {
      showErr(errorText(err));
    }
    return;
  }
  if (form === 'request') {
    const f = Object.fromEntries(new FormData(el));
    const body = { name: String(f.name || '').trim(), count: Number(f.count) || 0 };
    if (String(f.contact || '').trim()) body.contact = String(f.contact).trim();
    if (String(f.note || '').trim()) body.note = String(f.note).trim();
    if (body.name.length < 2) throw new Error('Enter the name to put on the board.');
    if (!(body.count >= 1)) throw new Error('How many squares do you want?');
    const res = await api(`/boards/${encodeURIComponent(view.board.id)}/requests`, {
      method: 'POST', body, shareToken: shareToken || sessionStorage.getItem('shareToken'),
    });
    const req = { id: res.request.id, name: res.request.name, count: res.request.count, at: res.request.createdAt };
    localStorage.setItem(REQ_KEY(), JSON.stringify(req));
    setFind(req.name);
    haptic('success');
    closeSheet();
    repaint(ctx);
    requestDoneSheet(req);
  }
}

export function onInput(target) {
  if (target.form && target.form.dataset.form === 'what-if') readWhatIf();
}

export function onChange(target, ctx) {
  if (target.id === 'find-name') {
    setFind(target.value);
    repaint(ctx);
  }
}

function setFind(v) {
  findName = v.slice(0, 60);
  if (findName.trim()) localStorage.setItem('find:' + view.board.id, findName);
  else localStorage.removeItem('find:' + view.board.id);
}

// ── Polling: every minute while visible; every 15 seconds while the board waits for its
// numbers, so people can watch the draw happen. ──────────────────────────────
let polling = false;
export function mounted(ctx) {
  stopPolling();
  polling = true;
  // A shared scenario link opens the sheet straight away (once, on the board it names).
  if (ctx.params.whatIf && drawn()) {
    const w = ctx.params.whatIf;
    whatIfSheet({ col: w.col, row: w.row, unit: quarters() ? (w.unit || nextUnitKey()) : null });
    ctx.params.whatIf = null;
  }
  watchImpressions(document.getElementById('view'));
  installHover(document.getElementById('view'));
  mountUpdatesCaptcha();
  if (view.board.adFree) hideAds(); else showAds({ event: view.board.event, boardId: view.board.id });
  const schedule = () => {
    clearTimeout(pollTimer);
    // Every 15 s before the draw (people watch it happen), 20 s while a game is live (the server
    // refreshes the feed every 20 s), otherwise once a minute.
    const live = (view.games || []).some((g) => g.status === 'in');
    if (polling && !document.hidden) pollTimer = setTimeout(tick, !drawn() && !view.board.locked ? 15_000 : live ? 20_000 : 60_000);
  };
  async function tick() {
    if (document.hidden || !polling) return;
    try {
      const wasDrawn = drawn();
      const before = winningsFor(view, findName);
      view = await load(ctx.params);
      const after = winningsFor(view, findName);
      if (before && after && after.wins > before.wins) {
        haptic('success');
        toast(`${findName.trim()} just won ${money(after.total - before.total)}!`);
      }
      if (!wasDrawn && drawn()) {
        revealDraw = true; tab = 'board';
        haptic('draw');
        toast('The numbers are in!');
        repaint(ctx);
        document.querySelector('.grid-scroll')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => { revealDraw = false; }, 4000);
      } else if (!document.querySelector('.sheet') && document.activeElement?.id !== 'find-name') repaint(ctx);
      liveSync().catch(() => {});
    } catch (err) {
      if (err.status === 401 || err.status === 403 || err.status === 404) { stopPolling(); toast(errorText(err), 'error'); return; }
    }
    schedule();
  }
  applyTeamColor(document.documentElement, view.board.teamColor);
  schedule();
  liveMount(ctx).catch(() => {});
  function onVis() { if (!document.hidden) tick(); }
  document.addEventListener('visibilitychange', onVis);
  mounted._onVis = onVis;
}
function stopPolling() {
  polling = false;
  clearTimeout(pollTimer); pollTimer = null;
  if (mounted._onVis) document.removeEventListener('visibilitychange', mounted._onVis);
}
export function unmount() { stopPolling(); removeHover(); hideAds(); unmountCaptcha(); applyTeamColor(document.documentElement, null); }
function mountUpdatesCaptcha() {
  const el = document.getElementById('updates-captcha');
  if (el) mountCaptcha(el); else unmountCaptcha();
}
