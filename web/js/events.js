// Event catalog (GET /api/events, public). Fetched once at boot and kept in memory.
// An event decides the rounds, payout units, axis labels and start word of a board.

import { api } from './api.js';
import { html } from './html.js';

let events = [];
let pending = null;

export function loadEvents() {
  if (!pending) {
    pending = api('/events')
      .then((r) => { events = (r && Array.isArray(r.events)) ? r.events : []; return events; })
      .catch(() => { pending = null; return events; }); // retry on the next call
  }
  return pending;
}

export const eventList = () => events;
export const findEvent = (id) => events.find((e) => e.id === id) || null;
export const eventName = (id) => (findEvent(id) || {}).name || '';

// The event a board view uses: the server's copy, else the catalog's.
export function boardEvent(view) {
  if (view && view.event) return view.event;
  const id = view && view.board && view.board.event;
  return findEvent(id || 'ncaam') || genericEvent(view && view.board);
}

// Last resort when neither the view nor the catalog has the event (older server).
function genericEvent(board) {
  const keys = Object.keys((board && board.payouts && board.payouts.rounds) || {});
  return {
    id: (board && board.event) || 'ncaam', name: '', axis: 'win-lose', scoring: 'final',
    axisLabels: { col: 'Winner', row: 'Loser' }, rounds: {},
    payoutUnits: keys.map((k) => ({ key: k, label: `Round ${k}`, count: 0 })),
    seasonLabel: board && board.season ? String(board.season) : '', startWord: 'start', matchup: null,
  };
}

// "Name · season label", without repeating the name when the label already has it.
export function eventLine(eventId, seasonLabel) {
  const name = eventName(eventId);
  if (!seasonLabel) return name;
  // "NFL · single game" is already said by "2026 NFL season · Week 16 · Texans at Eagles".
  const stem = name.split(' · ')[0];
  if (!name || seasonLabel.toLowerCase().includes(stem.toLowerCase())) return seasonLabel;
  return `${name} · ${seasonLabel}`;
}

export const startWord = (eventId) => (findEvent(eventId) || {}).startWord || 'start';

// An event that has started can't be picked for a new board: nothing on it could ever change.
export const eventStarted = (id) => !!(findEvent(id) || {}).started;
export const openEvents = () => events.filter((e) => !e.started);

const LAST_KEY = 'lastEvent';
export function rememberEvent(id) { try { localStorage.setItem(LAST_KEY, id); } catch { /* private mode */ } }
// The remembered/last-used event, unless it has started; then the first event still open.
export function defaultEventId() {
  let id = null;
  try { id = localStorage.getItem(LAST_KEY); } catch { /* private mode */ }
  if (findEvent(id) && !eventStarted(id)) return id;
  const open = openEvents()[0];
  return open ? open.id : findEvent(id) ? id : 'ncaam';
}

// <select> of every event. `selected` defaults to the remembered/last-used event. Started events
// are listed but can't be chosen; `current` (the event a board already follows) stays selectable
// so an existing board's picker still shows what it follows.
export function eventSelect({ name = 'event', id = 'event-picker', selected, current = null, disabled = false, action = '' } = {}) {
  if (!selected || (eventStarted(selected) && selected !== current)) selected = defaultEventId();
  return html`<select class="select" id="${id}" name="${name}" ${action ? html`data-action-change="${action}"` : ''} ${disabled ? 'disabled' : ''}>
    ${events.map((e) => {
      const off = e.started && e.id !== current;
      return html`<option value="${e.id}" ${e.id === selected ? 'selected' : ''} ${off ? 'disabled' : ''}>${eventLine(e.id, e.seasonLabel)}${off ? ' · started' : ''}</option>`;
    })}
  </select>`;
}
