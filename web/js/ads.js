// Advertising on read-only board views (docs/ADS.md). One slot, pinned above the tab bar, that
// lives outside the view so the board's repaints and polling never reload it. It shows a house
// ad we sell ourselves or, on the website only, a Google AdSense unit when one is configured.
// The admin editor never shows it. Views and taps are sent as counts per unit, never per person.

import { api, isNative, client } from './api.js';
import { html, mount } from './html.js';

const root = () => document.getElementById('ad-root');
let gen = 0;                 // bumped on every show/hide so a slow answer never lands on another page
let scriptLoad = null;       // the AdSense script loads once per page
const counted = new Set();   // units whose view this page already counted
const seen = new WeakSet();  // elements already being watched

export async function showAds({ event, boardId }) {
  const my = ++gen;
  const el = root();
  if (!el) return;
  let unit = null;
  try {
    unit = (await api(`/ads?event=${encodeURIComponent(event)}&board=${encodeURIComponent(boardId)}&client=${client()}`)).unit;
  } catch { unit = null; }
  if (my !== gen) return;
  if (!unit || (unit.kind === 'adsense' && isNative())) { hideAds(); return; }
  el.hidden = false;
  document.body.classList.add('has-ad');
  document.body.classList.toggle('has-net-ad', unit.kind === 'adsense');
  if (unit.kind === 'house') {
    mount(el, houseTpl(unit));
  } else {
    renderAdsense(el, unit, my);
  }
  watchImpressions(el);
}

export function hideAds() {
  gen++;
  const el = root();
  if (el) { el.hidden = true; el.replaceChildren(); }
  document.body.classList.remove('has-ad', 'has-net-ad');
}

function houseTpl(u) {
  return html`
    <a class="ad-house" href="${u.url}" target="_blank" rel="sponsored noopener noreferrer" data-ad-unit="house:${u.id}">
      ${u.image ? html`<img class="ad-house-img" src="${u.image}" alt="" width="40" height="40">` : ''}
      <span class="ad-house-text">
        <span class="ad-house-name">${u.name}</span>
        ${u.tagline ? html`<span class="ad-house-tag">${u.tagline}</span>` : ''}
      </span>
      <span class="ad-label">Sponsored</span>
    </a>`;
}

// AdSense, non-personalized, in a fixed-size unit so the page never jumps. If the script is
// blocked or Google has nothing to show, the slot goes away instead of sitting empty.
function renderAdsense(el, u, my) {
  const wide = window.innerWidth >= 760;
  const wrap = document.createElement('div');
  wrap.className = 'ad-net';
  wrap.dataset.adUnit = 'adsense';
  const label = document.createElement('span');
  label.className = 'ad-label';
  label.textContent = 'Ad';
  const ins = document.createElement('ins');
  ins.className = 'adsbygoogle';
  ins.style.display = 'inline-block';
  ins.style.width = wide ? '728px' : '320px';
  ins.style.height = wide ? '90px' : '50px';
  ins.dataset.adClient = u.client;
  ins.dataset.adSlot = u.slot;
  wrap.append(label, ins);
  el.replaceChildren(wrap);
  new MutationObserver(() => { if (ins.dataset.adStatus === 'unfilled' && my === gen) hideAds(); })
    .observe(ins, { attributes: true, attributeFilter: ['data-ad-status'] });
  loadAdsense(u.client).then(() => {
    if (my !== gen) return;
    const q = (window.adsbygoogle = window.adsbygoogle || []);
    q.requestNonPersonalizedAds = 1;
    q.push({});
  }).catch(() => { if (my === gen) hideAds(); });
}

function loadAdsense(clientId) {
  if (scriptLoad) return scriptLoad;
  scriptLoad = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(clientId)}`;
    s.onload = resolve;
    s.onerror = () => { scriptLoad = null; reject(new Error('ad script blocked')); };
    document.head.append(s);
  });
  return scriptLoad;
}

// ── Counting ──────────────────────────────────────────────────────────────
// A view counts once per unit per page load, when at least half of it has been on screen.
// Elements carry data-ad-unit: the ad slot's own unit, and the board's "Presented by" line.
const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    io.unobserve(e.target);
    const unit = e.target.dataset.adUnit;
    if (unit && !counted.has(unit)) { counted.add(unit); record(unit, 'impression'); }
  }
}, { threshold: 0.5 }) : null;

export function watchImpressions(container = document) {
  for (const el of container.querySelectorAll('[data-ad-unit]')) {
    if (seen.has(el)) continue;
    seen.add(el);
    if (io) io.observe(el);
    else if (!counted.has(el.dataset.adUnit)) { counted.add(el.dataset.adUnit); record(el.dataset.adUnit, 'impression'); }
  }
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-ad-unit]');
  if (a) record(a.dataset.adUnit, 'tap');
}, true);

function record(unit, type) {
  api('/ads/events', { method: 'POST', body: { unit, type } }).catch(() => { /* counting never gets in the way */ });
}
