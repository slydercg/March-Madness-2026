// The owner's funnel (docs/API.md "Funnel"): first-party daily counts, from the home page to
// a drawn board. Anyone not in OWNER_EMAILS gets the API's 404 and a short "not found".
import { api } from '../api.js';
import { html } from '../html.js';
import { errorText } from '../ui.js';

export const name = 'funnel';
export const title = () => 'Funnel';
export const back = () => '/account';

let days = 30;
export async function render({ params }) {
  days = Number(params.days) || days;
  let r;
  try { r = await api(`/stats/funnel?days=${days}`); }
  catch (err) {
    if (err.status === 404) return html`<section class="auth"><h1 class="page-title">Not found</h1><p class="sheet-text">There is nothing here.</p><a class="btn btn-secondary" href="#/">Back</a></section>`;
    return html`<section class="auth"><h1 class="page-title">Funnel</h1><p class="sheet-text">${errorText(err)}</p></section>`;
  }
  const top = r.funnel[0]?.n || 0;
  const t = r.totals;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');
  const other = Object.entries(t).filter(([k]) => !k.startsWith('view:') && !k.startsWith('client:') && !r.funnel.some(f => f.name === k)).sort((a, b) => b[1] - a[1]);
  const views = Object.entries(t).filter(([k]) => k.startsWith('view:')).sort((a, b) => b[1] - a[1]);
  return html`
    <section class="page">
      <header class="page-head">
        <h1 class="page-title">Funnel</h1>
        <p class="page-sub">Last ${r.days} days, counted on the server. No one is tracked: a day, a name and a number.</p>
      </header>
      <div class="segmented" role="tablist" aria-label="Range">
        ${[7, 30, 90, 365].map(d => html`<a class="seg ${d === r.days ? 'is-on' : ''}" role="tab" aria-selected="${d === r.days}" href="#/funnel/${d}">${d === 365 ? 'Year' : `${d} days`}</a>`)}
      </div>
      <div class="card">
        <h2 class="card-title">From the home page to a drawn board</h2>
        <ol class="list funnel">${r.funnel.map((f, i) => html`
          <li class="funnel-row">
            <div class="list-main"><span class="list-title">${f.label}</span>
              <span class="list-meta">${f.n.toLocaleString()}${i ? html` · ${pct(f.n, r.funnel[i - 1].n)} of the step before · ${pct(f.n, top)} of the top` : ''}</span></div>
            <progress class="funnel-bar" max="${top || 1}" value="${f.n}" aria-label="${f.label}: ${f.n}"></progress>
          </li>`)}</ol>
      </div>
      <div class="stats">
        <div class="stat"><span class="stat-val">${(t['client:web'] || 0).toLocaleString()}</span><span class="stat-label">web screens</span></div>
        <div class="stat"><span class="stat-val">${(t['client:native'] || 0).toLocaleString()}</span><span class="stat-label">app screens</span></div>
        <div class="stat"><span class="stat-val">${(t['purchase'] || 0).toLocaleString()}</span><span class="stat-label">ad-free purchases</span></div>
      </div>
      ${other.length ? html`<div class="card"><h2 class="card-title">Everything else</h2>
        <ul class="list">${other.map(([k, n]) => html`<li class="list-row static"><span class="list-main"><span class="list-title">${k}</span></span><span class="label-aside">${n.toLocaleString()}</span></li>`)}</ul></div>` : ''}
      ${views.length ? html`<div class="card"><h2 class="card-title">Screens opened</h2>
        <ul class="list">${views.map(([k, n]) => html`<li class="list-row static"><span class="list-main"><span class="list-title">${k.slice(5)}</span></span><span class="label-aside">${n.toLocaleString()}</span></li>`)}</ul></div>` : ''}
    </section>`;
}
