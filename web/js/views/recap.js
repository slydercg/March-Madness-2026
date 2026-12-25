// Season recap (#/b/<id>/recap, #/s/<token>/recap): one page that tells the story of a finished
// pool: the money, who won what, every payout in order, the digits that hit, and the side pot.
// Reads the same BoardView as the board page.
import { api } from '../api.js';
import { html } from '../html.js';
import { money, unitName, fmtDayLong, fmtTime, emblem, errorText, toast } from '../ui.js';
import { boardEvent } from '../events.js';
import { shareLink } from '../native.js';
import { resolveTheme } from './board.js';

export const name = 'recap';
export const title = () => (view ? `${view.board.name} · recap` : 'Recap');
export const back = (p) => (p.shareToken ? `/s/${p.shareToken}` : `/b/${p.id}`);

let view = null;
let shareToken = null;

async function load(params) {
  if (params.shareToken) { shareToken = params.shareToken; sessionStorage.setItem('shareToken', shareToken); return api('/share/view', { shareToken }); }
  shareToken = null;
  return api(`/boards/${encodeURIComponent(params.id)}/view`);
}

export async function render({ params }) {
  view = await load(params);
  return tpl(params);
}

const finals = () => view.results.filter((r) => r.status === 'post');
const boardHref = (p) => (p.shareToken ? `#/s/${p.shareToken}` : `#/b/${p.id}`);

function digitHits() {
  // Which column and row digits came up, counting every decided unit.
  const col = Array(10).fill(0), row = Array(10).fill(0);
  for (const r of finals()) {
    if (Number.isInteger(r.col) && view.board.winDigits) col[view.board.winDigits[r.col]]++;
    if (Number.isInteger(r.row) && view.board.loseDigits) row[view.board.loseDigits[r.row]]++;
  }
  return { col, row };
}

function tpl(params) {
  const b = view.board;
  const e = boardEvent(view);
  const sport = resolveTheme(b.theme, e.sport);
  const done = finals();
  const paidUnits = done.filter((r) => r.prize != null);
  const biggest = paidUnits.slice().sort((x, y) => y.prize - x.prize)[0];
  const lb = view.leaderboard || [];
  const hits = digitHits();
  const over = b.past || (view.totals.remaining === 0 && paidUnits.length > 0);
  const ax = e.axisLabels || {};
  const line = (r) => (r.payoutKey?.startsWith('q') || r.payoutKey === 'final'
    ? `${r.home.short} ${r.winScore}, ${r.away.short} ${r.loseScore}`
    : `${(r.home.score >= r.away.score ? r.home : r.away).short} ${r.winScore}, ${(r.home.score >= r.away.score ? r.away : r.home).short} ${r.loseScore}`);
  return html`
    <section class="page recap" ${sport ? html`data-sport="${sport}"` : ''}>
      <header class="page-head">
        <p class="page-sub">${over ? 'Season recap' : 'Recap so far'}</p>
        <h1 class="page-title">${emblem(sport)}${b.name}</h1>
        <p class="page-sub">${b.seasonLabel || e.seasonLabel || ''}${b.sponsor ? html` · Presented by ${b.sponsor.name}` : ''}</p>
      </header>

      <div class="stats recap-stats">
        <div class="stat"><span class="stat-val num">${money(view.totals.paid)}</span><span class="stat-label">${b.kind === 'branded' ? 'Prizes won' : 'Paid out'}${view.totals.pool > view.totals.paid ? html` of ${money(view.totals.pool)}` : ''}</span></div>
        <div class="stat"><span class="stat-val num">${lb.length}</span><span class="stat-label">${lb.length === 1 ? 'Winner' : 'Winners'}</span></div>
        <div class="stat"><span class="stat-val num">${biggest ? money(biggest.prize) : '—'}</span><span class="stat-label">${biggest ? `Biggest win · ${biggest.holder || 'open square'}` : 'Biggest win'}</span></div>
      </div>

      ${lb.length ? html`
        <h2 class="list-label">Final standings</h2>
        <ol class="list standings">
          ${lb.map((r, i) => html`<li><span class="list-row static">
            <span class="rank num">${i + 1}</span>
            <span class="list-main"><span class="list-title">${r.name}</span><span class="list-meta">${r.wins} win${r.wins === 1 ? '' : 's'}</span></span>
            <span class="prize num">${money(r.total)}</span></span></li>`)}
        </ol>` : html`<div class="empty"><h2>No payouts yet</h2><p>The recap fills in as units go final.</p></div>`}

      ${done.length ? html`
        <h2 class="list-label">Every payout <span class="label-aside"><span class="num">${done.length}</span></span></h2>
        <ol class="recap-timeline">
          ${done.slice().sort((x, y) => String(x.date || '').localeCompare(String(y.date || ''))).map((r) => html`
            <li class="recap-unit ${r.prize ? '' : 'is-quiet'}">
              <div class="recap-when"><b>${r.unitLabel || unitName(e, r.payoutKey)}</b><span class="fine">${r.date ? `${fmtDayLong(r.date)} · ${fmtTime(r.date)}` : ''}</span></div>
              <div class="recap-what">
                <span class="recap-score num">${line(r)}</span>
                <span>${r.holder ? html`<b>${r.holder}</b>` : 'Open square'} · square <span class="num">${b.winDigits ? b.winDigits[r.col] : '?'}–${b.loseDigits ? b.loseDigits[r.row] : '?'}</span>${r.prize ? html` · <span class="prize num">${money(r.prize)}</span>` : ' · no payout'}</span>
                ${(r.extras || []).filter((x) => x.prize).map((x) => html`<span class="fine">${x.holder || 'Open square'} took <span class="num">${money(x.prize)}</span> for ${x.kind === 'reverse' ? 'the reverse square' : x.kind === 'upset' ? `the upset bonus (${x.upset.winSeed} seed over ${x.upset.loseSeed})` : 'a touching square'}</span>`)}
              </div>
            </li>`)}
        </ol>` : ''}

      ${done.length && b.winDigits ? html`
        <h2 class="list-label">The digits that hit</h2>
        <div class="card recap-digits">
          <div><span class="fine">${ax.col || 'Across'}</span><div class="digit-bars">${hits.col.map((n, d) => html`<span class="digit-bar ${n ? 'is-hit' : ''} h-${Math.min(n, 6)}"><b class="num">${d}</b><i></i><small class="num">${n || ''}</small></span>`)}</div></div>
          <div><span class="fine">${ax.row || 'Down'}</span><div class="digit-bars">${hits.row.map((n, d) => html`<span class="digit-bar ${n ? 'is-hit' : ''} h-${Math.min(n, 6)}"><b class="num">${d}</b><i></i><small class="num">${n || ''}</small></span>`)}</div></div>
        </div>` : ''}

      ${view.sidePot && view.sidePot.leader ? html`
        <h2 class="list-label">Side pot${view.sidePot.amount ? html` <span class="label-aside prize num">${money(view.sidePot.amount)}</span>` : ''}</h2>
        <div class="card"><p class="sidepot-lead ${view.sidePot.final ? 'is-final' : ''}"><b>${view.sidePot.leader.name}</b> ${view.sidePot.final ? 'won' : 'leads'} with <span class="num">${view.sidePot.leader.guess}</span>${view.sidePot.game && view.sidePot.game.total != null ? html` · total was <span class="num">${view.sidePot.game.total}</span>` : ''}</p></div>` : ''}

      <div class="btn-row recap-actions">
        <button class="btn btn-primary" data-action="share-recap">Share the recap</button>
        <a class="btn btn-secondary" href="${boardHref(params)}">Open the board</a>
      </div>
      <p class="fine">${b.adFree ? '' : 'Made free with Squares Pool · playsquarespool.com'}</p>
    </section>`;
}

export async function onAction(action, el, ctx) {
  if (action === 'share-recap') {
    const b = view.board;
    const lb = (view.leaderboard || []).slice(0, 3).map((r, i) => `${i + 1}. ${r.name} ${money(r.total)}`).join(' · ');
    const url = `${location.origin}${location.pathname}${location.hash}`;
    const text = `${b.name} recap: ${money(view.totals.paid)} paid out${lb ? `. ${lb}` : ''}.`;
    try {
      const r = await shareLink({ title: `${b.name} recap`, text, url });
      if (r === 'fallback') { try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Copied.'); } catch { toast(`${text} ${url}`); } }
    } catch (err) { toast(errorText(err), 'error'); }
    void ctx;
  }
}
