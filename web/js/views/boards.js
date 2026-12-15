import { api } from '../api.js';
import { html } from '../html.js';
import { chevronIcon } from '../ui.js';
import { eventLine, startWord, loadEvents } from '../events.js';

export const name = 'boards';
export const title = 'My boards';

export async function render({ state }) {
  const [{ boards }] = await Promise.all([api('/boards'), loadEvents()]);
  const admin = boards.filter((b) => b.role === 'admin');
  const following = boards.filter((b) => b.role !== 'admin');
  return html`
    <section class="page">
      <header class="page-head">
        <h1 class="page-title">My boards</h1>
        <p class="page-sub">Signed in as ${state.user.displayName}</p>
      </header>
      ${boards.length === 0 ? html`
        <div class="empty">
          <h2>No boards yet</h2>
          <p>Ask your pool organizer to text you the board link. Open it while signed in and tap “Save to my boards”.</p>
        </div>` : ''}
      ${admin.length ? group('Boards you run', admin) : ''}
      ${following.length ? group('Boards you follow', following) : ''}
    </section>`;
}

function group(label, list) {
  return html`
    <h2 class="list-label">${label}</h2>
    <ul class="list">
      ${list.map((b) => html`
        <li><a class="list-row" href="#/b/${b.id}">
          <span class="list-main">
            <span class="list-title">${b.name}</span>
            <span class="list-meta">${eventLine(b.event, b.seasonLabel) || b.season} · ${b.locked ? `Locked at ${startWord(b.event)}` : 'Open for edits'}</span>
          </span>
          ${chevronIcon()}
        </a></li>`)}
    </ul>`;
}
