// Email updates: the confirm and stop links from the emails (#/updates/confirm/<token>,
// #/updates/stop/<token>) and the stop link in pick'em reminders (#/pickem/stop/<entryToken>).
// One request on open, then a short answer.
import { api } from '../api.js';
import { html } from '../html.js';
import { errorText } from '../ui.js';

export const name = 'updates';
export const title = () => 'Email updates';
export const back = () => '/';

export async function render({ params }) {
  let res, err = null;
  const path = params.action === 'pickem-stop' ? '/pickem/email/stop' : params.action === 'tips-stop' ? '/auth/tips/stop' : `/updates/${params.action}`;
  try { res = await api(path, { method: 'POST', body: { token: params.token } }); }
  catch (e) { err = e; }
  if (!err && params.action === 'tips-stop') {
    return html`
      <section class="auth">
        <h1 class="page-title">No more tips</h1>
        <p class="sheet-text"><strong>${res.email}</strong> won’t get any more organizer tips. You can turn them back on from Account.</p>
        <a class="btn btn-secondary" href="#/account">Open Account</a>
      </section>`;
  }
  if (!err && params.action === 'pickem-stop') {
    const p = res.pool;
    return html`
      <section class="auth">
        <h1 class="page-title">No more reminders</h1>
        <p class="sheet-text"><strong>${res.email}</strong> won’t get any more pick’em emails${p ? html` for <strong>${p.name}</strong>` : ''}. Your picks stay in; you can add your email again when you change them.</p>
        ${p ? html`<a class="btn btn-secondary" href="#/p/${p.token}">Open the pool</a>` : html`<a class="btn btn-secondary" href="#/">Back</a>`}
      </section>`;
  }
  if (err) {
    return html`<section class="auth"><h1 class="page-title">That link didn’t work</h1><p class="sheet-text">${errorText(err)}</p><p class="hint">Ask for updates again from the board page to get a fresh link.</p><a class="btn btn-secondary" href="#/">Back</a></section>`;
  }
  const b = res.board;
  if (params.action === 'confirm') {
    return html`
      <section class="auth">
        <h1 class="page-title">You’re on the list</h1>
        <p class="sheet-text"><strong>${res.email}</strong> will hear about <strong>${b.name}</strong>: when the numbers are drawn, the day before kickoff, each payout as it is decided, and the final results. Every email has a link to stop.</p>
        <a class="btn btn-primary" href="#/b/${b.id}">Open the board</a>
      </section>`;
  }
  return html`
    <section class="auth">
      <h1 class="page-title">No more emails</h1>
      <p class="sheet-text"><strong>${res.email}</strong> won’t get any more updates${b ? html` about <strong>${b.name}</strong>` : ''}. You can ask again any time from the board page.</p>
      ${b ? html`<a class="btn btn-secondary" href="#/b/${b.id}">Open the board</a>` : html`<a class="btn btn-secondary" href="#/">Back</a>`}
    </section>`;
}
