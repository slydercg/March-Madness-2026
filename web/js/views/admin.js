// Admin console: the boards you run. Only routed when user.isAdmin; the server
// enforces the same rule on every /api/admin call.

import { api } from '../api.js';
import { html } from '../html.js';
import { chevronIcon, openSheet, closeSheet, toast } from '../ui.js';
import { eventLine, eventList, eventSelect, rememberEvent, startWord, loadEvents } from '../events.js';

export const name = 'admin';
export const title = 'Manage';

export async function render() {
  const [{ boards }] = await Promise.all([api('/admin/boards'), loadEvents()]);
  return html`
    <section class="page">
      <header class="page-head row">
        <div><h1 class="page-title">Boards you run</h1>
          <p class="page-sub">${boards.length} board${boards.length === 1 ? '' : 's'} · each board keeps its own names, numbers and payouts</p></div>
        <button class="btn btn-primary btn-sm" data-action="new-board">New board</button>
      </header>
      <ul class="list">
        ${boards.map((b) => html`
          <li><a class="list-row" href="#/admin/b/${b.id}">
            <span class="list-main">
              <span class="list-title">${b.name}</span>
              <span class="list-meta">${eventLine(b.event, b.seasonLabel) || b.season} · ${b.locked ? 'Locked' : `Editable until ${startWord(b.event)}`} · ${b.admins.map((a) => a.displayName).join(', ')} · ${b.shareLinks} link${b.shareLinks === 1 ? '' : 's'}</span>
            </span>
            ${chevronIcon()}
          </a></li>`)}
      </ul>
    </section>`;
}

export function onAction(action) {
  if (action === 'new-board') {
    openSheet('New board', html`
      <form data-form="new-board" class="form" novalidate>
        <label class="field"><span>Board name</span>
          <input name="name" required maxlength="60" placeholder="e.g. Hornets 11U — Board 2" autofocus></label>
        <p class="hint">Names must be unique across your boards.</p>
        ${eventList().length ? html`<label class="field"><span>Event</span>${eventSelect({ id: 'new-board-event' })}</label>
        <p class="hint">Scores, rounds and payouts follow this event. You can change it until the first game starts.</p>` : ''}
        <button class="btn btn-primary btn-block" type="submit">Create board</button>
      </form>`);
  }
}

export async function onSubmit(form, el, ctx) {
  if (form === 'new-board') {
    const f = new FormData(el);
    const body = { name: String(f.get('name') || '').trim() };
    if (f.get('event')) body.event = String(f.get('event'));
    const res = await api('/admin/boards', { method: 'POST', body });
    if (body.event) rememberEvent(body.event);
    const board = res.board || res;
    closeSheet();
    toast('Board created.');
    ctx.go(`/admin/b/${board.id}`);
  }
}
