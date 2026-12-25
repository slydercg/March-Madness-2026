// Group standings (#/g/<token>): several boards from one organizer, everyone ranked by what
// they have won across all of them. Public by its link; reads GET /api/groups/:token.
import { api } from '../api.js';
import { html } from '../html.js';
import { money, emblem, fmtWhen } from '../ui.js';
import { eventLine, startWord } from '../events.js';
import { resolveTheme } from './board.js';

export const name = 'group';
export const title = () => (data ? data.group.name : 'Standings');
export const back = () => '/';

let data = null;

export async function render({ params }) {
  data = await api(`/groups/${encodeURIComponent(params.token)}`);
  return tpl();
}

function boardState(b) {
  if (b.over) return html`<span class="status is-final">Final</span>`;
  if (b.live) return html`<span class="status is-live"><span class="live-dot" aria-hidden="true"></span>Live now</span>`;
  if (b.locked) return html`<span class="status">In progress</span>`;
  return html`<span class="status is-ready">${b.drawn ? 'Ready' : 'Setting up'}${b.tipoff ? ` · ${startWord(b.event)} ${fmtWhen(b.tipoff)}` : ''}</span>`;
}

function tpl() {
  const { group, boards, standings, totals } = data;
  const me = (localStorage.getItem('group:me') || '').trim().toLowerCase();
  return html`
    <section class="page group">
      <header class="page-head">
        <p class="page-sub">Group standings</p>
        <h1 class="page-title">${group.name}</h1>
        <p class="page-sub"><span class="num">${totals.boards}</span> board${totals.boards === 1 ? '' : 's'} · <span class="num">${money(totals.paid)}</span> paid out${totals.pool > totals.paid ? html` of <span class="num">${money(totals.pool)}</span>` : ''}${totals.live ? ' · a game is live' : ''}</p>
      </header>

      ${standings.length ? html`
        <ol class="list standings">
          ${standings.map((r, i) => html`<li><span class="list-row static ${me && r.name.toLowerCase().includes(me) ? 'is-me' : ''}">
            <span class="rank num">${i + 1}</span>
            <span class="list-main"><span class="list-title">${r.name}</span>
              <span class="list-meta">${r.wins} win${r.wins === 1 ? '' : 's'} · ${boards.filter((b) => r.boards[b.id]).map((b) => `${b.name} ${money(r.boards[b.id])}`).join(' · ')}</span></span>
            <span class="prize num">${money(r.total)}</span></span></li>`)}
        </ol>` : html`<div class="empty"><h2>No winners yet</h2><p>Standings fill in as the boards pay out.</p></div>`}

      <h2 class="list-label">Boards in this group <span class="label-aside"><span class="num">${boards.length}</span></span></h2>
      <ul class="list">
        ${boards.map((b) => { const sport = resolveTheme(b.theme, b.sport); return html`
          <li><span class="list-row static board-row">
            <span class="list-badge ${sport ? 'has-emblem' : ''}" aria-hidden="true">${sport ? emblem(sport) : ''}</span>
            <span class="list-main">
              <span class="list-title">${b.name}</span>
              <span class="list-meta">${eventLine(b.event, b.seasonLabel) || b.seasonLabel}</span>
              <span class="board-status">${boardState(b)}<span class="status-money">${b.top ? html`Top: <b>${b.top.name}</b> · <b class="num prize">${money(b.top.total)}</b>` : `${money(b.paid)} of ${money(b.pool)} paid`}</span></span>
            </span>
          </span></li>`; })}
      </ul>
      <p class="fine">Names are matched across boards exactly as they are written on each one. Ask your organizer for a board's own link to see the grid.</p>
    </section>`;
}
