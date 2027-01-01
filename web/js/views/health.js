// Public service status (#/status): what is up, what is degraded, when scores last refreshed.
// Reads GET /api/status; nothing here needs an account.
import { api } from '../api.js';
import { html } from '../html.js';
import { fmtDateTime, relTime } from '../ui.js';
import { WEB_BUILD } from '../version.js';
import { nativeInfo } from '../native.js';

export const name = 'health';
export const title = 'Status';
export const back = () => '/';

const WORDS = { ok: 'Operational', degraded: 'Degraded', down: 'Down', off: 'Not enabled' };
const PILL = { ok: 'is-ok', degraded: 'is-warn', down: 'is-bad', off: 'is-wait' };
const HEADLINE = {
  ok: 'All systems operational',
  degraded: 'Some things are degraded',
  down: 'Squares Pool is having trouble',
};

export async function render() {
  let s;
  try { s = await api('/status'); }
  catch (err) {
    return html`
      <section class="page">
        <header class="page-head"><h1 class="page-title">Status</h1></header>
        <div class="card"><p class="sheet-text"><span class="pill is-bad">Down</span> The status check itself failed (${err.message}). If this page loaded, the site is up but the API is not answering. Try again in a minute.</p></div>
      </section>`;
  }
  return html`
    <section class="page">
      <header class="page-head">
        <h1 class="page-title">Status</h1>
        <p class="page-sub status-head"><span class="pill ${PILL[s.status]}">${WORDS[s.status]}</span><span>${HEADLINE[s.status]} · checked ${relTime(s.checkedAt)}</span></p>
      </header>
      ${s.notice ? html`<div class="card status-notice" role="status"><h2 class="card-title">Notice</h2><p class="sheet-text">${s.notice}</p></div>` : ''}
      <div class="card">
        <ul class="list" aria-label="Components">${s.components.map((c) => html`
          <li class="status-row">
            <span class="list-main"><span class="list-title">${c.name}</span>
              <span class="list-meta">${[c.detail, c.updatedAt ? 'updated ' + relTime(c.updatedAt) : null].filter(Boolean).join(' · ')}</span></span>
            <span class="pill ${PILL[c.status] || 'is-wait'}">${WORDS[c.status] || c.status}</span>
          </li>`)}</ul>
      </div>
      ${appCard()}
      <p class="hint">Scores come from ESPN’s public scoreboard and refresh every few minutes during games; if ESPN fails during a college game, NCAA.com’s scoreboard takes over for live scores and the board says so. Your board, names and payouts are stored by us and backed up nightly. Something wrong that isn’t shown here? Email support@playsquarespool.com.</p>
      <p class="fine">Checked ${fmtDateTime(s.checkedAt)}. This page refreshes when you reopen it.</p>
    </section>`;
}

// What this copy of the app is: the web bundle it runs, and in the iPhone app the native
// plugins it was built with. Useful in a support screenshot; tucked away here on purpose.
function appCard() {
  const n = nativeInfo();
  if (!n) return html`<div class="card"><h2 class="card-title">This site</h2><p class="list-meta">Web bundle ${WEB_BUILD}</p></div>`;
  return html`
    <div class="card">
      <h2 class="card-title">This app</h2>
      <ul class="list" aria-label="App details">
        <li class="status-row"><span class="list-main"><span class="list-title">Web bundle</span></span><span class="list-meta">${WEB_BUILD}</span></li>
        <li class="status-row"><span class="list-main"><span class="list-title">Platform</span></span><span class="list-meta">${n.platform}</span></li>
        <li class="status-row"><span class="list-main"><span class="list-title">Native plugins</span>
          <span class="list-meta">${n.plugins.length ? n.plugins.join(', ') : 'none found'}</span></span></li>
      </ul>
    </div>`;
}
