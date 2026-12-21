// Keepsakes: a printable poster of the finished board and a winner card to share.
// Both carry the organizer's sponsor and, unless the board has the paid ad-free upgrade, a
// Squares Pool credit (docs/MONETIZATION.md). No new network calls: everything is drawn from
// the BoardView already on the page, in the browser.

import { html, mount, raw } from './html.js';
import { mediaUrl } from './api.js';
import { money, openSheet, toast } from './ui.js';
import { shareLink } from './native.js';

const APP_URL = 'playsquarespool.com';
const SPORT_INK = { court: '#e8742a', gridiron: '#f2b705', diamond: '#d7263d', pitch: '#8bd450' };
const SPORT_BG = { court: ['#7a4a26', '#2b1a10'], gridiron: ['#1f5f2b', '#0c2a13'], diamond: ['#24602f', '#0f2c16'], pitch: ['#22642f', '#0d2a14'] };

// ── Poster ────────────────────────────────────────────────────────────────
// A letter-landscape page: title, sponsor, the 10×10 grid with winners marked, the winners list.
export function printPoster({ view, event, sport, winsByCell, unitName }) {
  const b = view.board;
  const W = b.winDigits || [], L = b.loseDigits || [];
  const sp = b.sponsor;
  const finals = view.results.filter((r) => r.prize != null);
  const ax = event.axisLabels || {};
  document.getElementById('print-poster')?.remove();
  const el = document.createElement('div');
  el.id = 'print-poster';
  el.className = `print-poster${sport ? ` poster-${sport}` : ''}`;
  mount(el, html`
    <header class="poster-head">
      <div>
        <p class="poster-kicker">Squares pool · final board</p>
        <h1 class="poster-title">${b.name}</h1>
        <p class="poster-sub">${b.seasonLabel || event.seasonLabel || ''}</p>
      </div>
      ${sp ? html`<div class="poster-sponsor">${sp.logo ? html`<img src="${mediaUrl(sp.logo)}" alt="" width="56" height="56">` : ''}<span><small>Presented by</small><b>${sp.name}</b></span></div>` : ''}
    </header>
    <div class="poster-body">
      <table class="poster-grid">
        <thead><tr><th class="poster-corner"><span>${ax.col || 'Across'}</span><span>${ax.row || 'Down'}</span></th>${Array.from({ length: 10 }, (_, c) => html`<th>${W[c] ?? '–'}</th>`)}</tr></thead>
        <tbody>${b.grid.map((row, ri) => html`<tr><th>${L[ri] ?? '–'}</th>${row.map((nm, ci) => {
          const w = winsByCell[`${ri}:${ci}`];
          return html`<td class="${w && w.wins ? 'won' : ''}"><span class="nm">${nm || ''}</span>${w && w.total ? html`<span class="amt">${money(w.total)}</span>` : ''}</td>`;
        })}</tr>`)}</tbody>
      </table>
      <aside class="poster-side">
        <h2>Winners</h2>
        ${finals.length ? html`<ol>${finals.map((r) => html`<li><b>${r.holder || 'Empty square'}</b><span>${r.unitLabel || unitName(r.payoutKey)} · ${teamShort(r.away)} ${r.loseScore ?? r.away?.score ?? ''}, ${teamShort(r.home)} ${r.winScore ?? r.home?.score ?? ''}</span><em>${money(r.prize)}</em></li>`)}</ol>` : html`<p>No payouts yet.</p>`}
        <p class="poster-pool">${b.kind === 'branded' ? `Prizes worth ${money(view.totals.pool)}` : `Total pool ${money(view.totals.pool)}`}</p>
      </aside>
    </div>
    <footer class="poster-foot">${b.adFree ? '' : `Made free with Squares Pool · ${APP_URL}`}${b.drawnAt ? `${b.adFree ? '' : ' · '}Numbers drawn at random ${new Date(b.drawnAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}` : ''}</footer>`);
  document.body.appendChild(el);
  document.body.classList.add('printing-poster');
  const done = () => { document.body.classList.remove('printing-poster'); el.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  // Give the browser one frame to lay the poster out before the print dialog snapshots it.
  requestAnimationFrame(() => { window.print(); setTimeout(done, 60_000); });
}

const teamShort = (t) => (t ? t.short || t.abbr || t.name || '' : '');

// ── Winner card ───────────────────────────────────────────────────────────
// A 1080×1350 image (portrait, fits every feed) drawn on a canvas, then shared or saved.
export async function shareWinCard({ view, event, sport, result, unitLabel }) {
  const b = view.board;
  const png = await drawWinCard({ board: b, event, sport, result, unitLabel });
  if (!png) { toast('Could not make the card on this device.', 'error'); return; }
  const file = new File([png], `${slug(b.name)}-${slug(result.holder || 'winner')}.png`, { type: 'image/png' });
  const prizeText = b.kind === 'branded' && b.brand?.prizes?.[String(result.payoutKey)] ? b.brand.prizes[String(result.payoutKey)] : money(result.prize);
  const text = `${result.holder || 'Someone'} won ${prizeText} on ${b.name}!`;
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: b.name, text }); return; } catch { /* cancelled: fall through to the sheet */ }
  }
  const url = URL.createObjectURL(png);
  openSheet('Winner card', html`
    <p class="sheet-text">Save the image or share it with your group.</p>
    <img class="win-card-img" src="${url}" alt="Winner card: ${text}" width="540" height="675">
    <div class="row-actions">
      <a class="btn btn-primary" href="${url}" download="${file.name}">Save image</a>
      <button class="btn btn-secondary" data-action="share-card-text" data-text="${text}">Share the link</button>
    </div>`);
}

export async function shareWinText(text) {
  const url = location.href;
  const r = await shareLink({ title: 'Squares Pool', text, url });
  if (r === 'fallback') { try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Copied.'); } catch { toast(`${text} ${url}`); } }
}

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'card';

async function drawWinCard({ board, event, sport, result, unitLabel }) {
  const Wd = 1080, H = 1350;
  const c = document.createElement('canvas'); c.width = Wd; c.height = H;
  const g = c.getContext('2d');
  if (!g) return null;
  try { await Promise.all(['700 120px "Barlow Condensed"', '600 44px "Barlow"', '400 40px "Barlow"'].map((f) => document.fonts.load(f))); } catch { /* system fonts */ }
  const accent = SPORT_INK[sport] || board.teamColor || '#1f3a5f';
  const [bg1, bg2] = SPORT_BG[sport] || ['#1f3a5f', '#0b1626'];
  const grad = g.createLinearGradient(0, 0, 0, H); grad.addColorStop(0, bg1); grad.addColorStop(1, bg2);
  g.fillStyle = grad; g.fillRect(0, 0, Wd, H);
  drawField(g, sport, Wd, H);
  // Dark panel so text reads on any field
  g.fillStyle = 'rgba(0,0,0,.42)'; roundRect(g, 60, 60, Wd - 120, H - 120, 36); g.fill();
  g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 2; roundRect(g, 60, 60, Wd - 120, H - 120, 36); g.stroke();

  g.textAlign = 'center'; g.fillStyle = accent;
  g.font = '600 40px "Barlow", sans-serif'; g.fillText('WINNER', Wd / 2, 190);
  g.fillStyle = '#fff'; g.font = '700 120px "Barlow Condensed", "Barlow", sans-serif';
  fitText(g, result.holder || 'Empty square', Wd / 2, 330, Wd - 200, 120);
  const prizeLabel = board.kind === 'branded' && board.brand?.prizes?.[String(result.payoutKey)];
  g.fillStyle = '#7ee2a0'; g.font = `700 ${prizeLabel ? 96 : 170}px "Barlow Condensed", "Barlow", sans-serif`;
  if (prizeLabel) fitText(g, prizeLabel, Wd / 2, 500, Wd - 160, 96); else g.fillText(money(result.prize), Wd / 2, 520);
  g.fillStyle = 'rgba(255,255,255,.85)'; g.font = '600 44px "Barlow", sans-serif';
  g.fillText(unitLabel, Wd / 2, 600);
  const away = result.away || {}, home = result.home || {};
  const sc = `${teamShort(away)} ${result.loseScore ?? away.score ?? ''}  ·  ${teamShort(home)} ${result.winScore ?? home.score ?? ''}`;
  g.fillStyle = 'rgba(255,255,255,.7)'; g.font = '400 40px "Barlow", sans-serif';
  g.fillText(sc.trim(), Wd / 2, 660);
  // Square: the two digits
  const W = board.winDigits || [], L = board.loseDigits || [];
  if (result.col != null && result.row != null && W.length && L.length) {
    g.fillStyle = 'rgba(255,255,255,.08)'; roundRect(g, Wd / 2 - 170, 720, 340, 200, 24); g.fill();
    g.strokeStyle = accent; g.lineWidth = 4; roundRect(g, Wd / 2 - 170, 720, 340, 200, 24); g.stroke();
    g.fillStyle = '#fff'; g.font = '700 120px "Barlow Condensed", "Barlow", sans-serif';
    g.fillText(`${W[result.col]}–${L[result.row]}`, Wd / 2, 850);
    g.fillStyle = 'rgba(255,255,255,.6)'; g.font = '400 30px "Barlow", sans-serif';
    g.fillText('the winning square', Wd / 2, 900);
  }
  // Board and event
  g.fillStyle = '#fff'; g.font = '600 48px "Barlow", sans-serif';
  fitText(g, board.name, Wd / 2, 1010, Wd - 200, 48);
  g.fillStyle = 'rgba(255,255,255,.7)'; g.font = '400 34px "Barlow", sans-serif';
  fitText(g, board.seasonLabel || event.seasonLabel || event.name || '', Wd / 2, 1060, Wd - 200, 34);
  // Sponsor
  const sp = board.sponsor;
  let y = 1140;
  if (sp) {
    const logo = sp.logo ? await loadImage(mediaUrl(sp.logo)) : null;
    const label = 'Presented by';
    g.font = '400 30px "Barlow", sans-serif'; const lw = g.measureText(label).width;
    g.font = '600 40px "Barlow", sans-serif'; const nw = g.measureText(sp.name).width;
    const total = (logo ? 84 : 0) + lw + 18 + nw;
    let x = Wd / 2 - total / 2;
    if (logo) { g.save(); roundRect(g, x, y - 46, 68, 68, 12); g.clip(); g.fillStyle = '#fff'; g.fillRect(x, y - 46, 68, 68); g.drawImage(logo, x + 4, y - 42, 60, 60); g.restore(); x += 84; }
    g.textAlign = 'left'; g.fillStyle = 'rgba(255,255,255,.7)'; g.font = '400 30px "Barlow", sans-serif'; g.fillText(label, x, y); x += lw + 18;
    g.fillStyle = '#fff'; g.font = '600 40px "Barlow", sans-serif'; g.fillText(sp.name, x, y);
    g.textAlign = 'center';
    y += 80;
  }
  if (!board.adFree) {
    g.fillStyle = 'rgba(255,255,255,.55)'; g.font = '400 30px "Barlow", sans-serif';
    g.fillText(`Made free with Squares Pool · ${APP_URL}`, Wd / 2, Math.min(y, 1250));
  }
  return new Promise((res) => { try { c.toBlob((blob) => res(blob), 'image/png'); } catch { res(null); } });
}

function drawField(g, sport, Wd, H) {
  g.save(); g.globalAlpha = 0.35; g.strokeStyle = '#fff'; g.lineWidth = 6;
  if (sport === 'court') { g.beginPath(); g.arc(Wd / 2, H, 420, Math.PI, 0); g.stroke(); g.beginPath(); g.moveTo(Wd / 2, 0); g.lineTo(Wd / 2, H); g.stroke(); }
  else if (sport === 'gridiron') { for (let x = 0; x <= Wd; x += Wd / 10) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); } }
  else if (sport === 'diamond') { g.beginPath(); g.moveTo(Wd / 2, H); g.lineTo(0, H - Wd / 2); g.stroke(); g.beginPath(); g.moveTo(Wd / 2, H); g.lineTo(Wd, H - Wd / 2); g.stroke(); g.beginPath(); g.arc(Wd / 2, H, 520, Math.PI, 0); g.stroke(); }
  else if (sport === 'pitch') { g.strokeRect(Wd * 0.2, H - 420, Wd * 0.6, 420); g.strokeRect(Wd * 0.35, H - 180, Wd * 0.3, 180); }
  g.restore();
}

function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function fitText(g, text, x, y, maxW, size) {
  let s = size; const fam = g.font.replace(/^\S+\s+\S+\s+/, ''); const weight = g.font.split(' ')[0];
  while (s > 20 && g.measureText(text).width > maxW) { s -= 4; g.font = `${weight} ${s}px ${fam}`; }
  g.fillText(text, x, y);
}
function loadImage(src) {
  return new Promise((res) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => res(im); im.onerror = () => res(null); im.src = src; });
}
