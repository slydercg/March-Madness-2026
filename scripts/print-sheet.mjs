// Builds web/squares-sheet.pdf: a blank, printable 10x10 squares sheet, branded, with a QR
// code to https://playsquarespool.com/app. Admins hand it round, then photograph it and use
// "Import from photo" in the editor. Run after changing the design: node scripts/print-sheet.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { qrSvg, loadQr } from '../web/js/setup.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const { chromium } = createRequire(import.meta.url)('playwright');
const APP_URL = 'https://playsquarespool.com/app';

await loadQr();
const logo = readFileSync(root + 'web/assets/icon.svg', 'utf8').replace(/<title>.*?<\/title>/, '').replace('<svg ', '<svg width="44" height="44" ');
const qr = qrSvg(APP_URL, { margin: 2, title: 'Open Squares Pool' }).replace('<svg ', '<svg width="92" height="92" ');
const font = (f) => readFileSync(root + 'web/fonts/' + f).toString('base64');

const cells = Array.from({ length: 10 }, () => '<td></td>'.repeat(10));
const page = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@font-face { font-family: B; src: url(data:font/woff2;base64,${font('barlow-latin-400-normal.woff2')}) format('woff2'); font-weight: 400; }
@font-face { font-family: B; src: url(data:font/woff2;base64,${font('barlow-latin-600-normal.woff2')}) format('woff2'); font-weight: 600; }
@font-face { font-family: BC; src: url(data:font/woff2;base64,${font('barlow-condensed-latin-700-normal.woff2')}) format('woff2'); font-weight: 700; }
@page { size: letter; margin: 0.45in; }
* { box-sizing: border-box; } body { margin: 0; font: 400 11pt/1.3 B, Arial, sans-serif; color: #14130f; }
.head { display: flex; align-items: center; gap: 12pt; }
.brand { display: flex; align-items: center; gap: 8pt; } .brand b { font: 700 24pt/1 BC; letter-spacing: .01em; }
.title { flex: 1; } .title .line { display: flex; gap: 10pt; margin-top: 6pt; font-size: 10pt; color: #5c574c; }
.line span { flex: 1; border-bottom: 1pt solid #14130f; height: 20pt; white-space: nowrap; }
.qr { text-align: center; font-size: 8pt; color: #5c574c; line-height: 1.2; } .qr svg { display: block; margin: 0 auto 2pt; }
.axis-top { margin: 14pt 0 0 42pt; text-align: center; font: 600 10pt B; letter-spacing: .06em; text-transform: uppercase; color: #1f3a5f; }
.axis-top small { display: block; font-weight: 400; text-transform: none; letter-spacing: 0; color: #5c574c; }
.wrap { display: flex; align-items: stretch; margin-top: 4pt; }
.axis-left { width: 42pt; display: flex; align-items: center; justify-content: center; }
.axis-left div { writing-mode: vertical-rl; transform: rotate(180deg); text-align: center; font: 600 10pt B; letter-spacing: .06em; text-transform: uppercase; color: #1f3a5f; }
.axis-left small { display: block; font-weight: 400; text-transform: none; letter-spacing: 0; color: #5c574c; }
table { border-collapse: collapse; table-layout: fixed; flex: 1; }
td, th { border: 1.2pt solid #14130f; height: 50pt; padding: 0; }
th { height: 34pt; width: 34pt; background: #eef2f7; }
th.corner { background: #1f3a5f; border-color: #1f3a5f; }
thead th:not(.corner), tbody th { font: 700 12pt BC; color: #9aa3ad; }
.foot { margin-top: 12pt; display: flex; justify-content: space-between; gap: 16pt; font-size: 9pt; color: #5c574c; }
.foot ol { margin: 0; padding-left: 14pt; } .foot li { margin: 1pt 0; }
</style></head><body>
<div class="head">
  <div class="brand">${logo}<b>Squares Pool</b></div>
  <div class="title"><div class="line"><span>Board:</span><span>Game:</span><span>$ per square:</span></div></div>
  <div class="qr">${qr}Scan to open the app<br>playsquarespool.com</div>
</div>
<div class="axis-top">Winning team: last digit of the score<small>Leave the gray boxes blank. The app draws the numbers after the squares are filled.</small></div>
<div class="wrap">
  <div class="axis-left"><div>Losing team: last digit<small>numbers drawn in the app</small></div></div>
  <table>
    <thead><tr><th class="corner"></th>${'<th></th>'.repeat(10)}</tr></thead>
    <tbody>${cells.map((r) => `<tr><th></th>${r}</tr>`).join('')}</tbody>
  </table>
</div>
<div class="foot">
  <ol>
    <li>Write one name per square, in block letters, dark pen.</li>
    <li>When the sheet is full, photograph it flat and well lit.</li>
    <li>In the app, open your board and tap <b>Import from photo</b>. Review the names, then <b>Draw numbers</b>.</li>
  </ol>
  <div>Players: scan the code or go to <b>playsquarespool.com</b>, open the board link from your organizer, and tap <b>Find my squares</b>.</div>
</div>
</body></html>`;

const b = await chromium.launch();
const p = await b.newPage();
await p.setContent(page, { waitUntil: 'load' });
await p.evaluate(() => document.fonts.ready);
const pdf = await p.pdf({ format: 'Letter', printBackground: true, preferCSSPageSize: true });
writeFileSync(root + 'web/squares-sheet.pdf', pdf);
await p.screenshot({ path: process.env.PREVIEW || '/dev/null', fullPage: true }).catch(() => {});
await b.close();
console.log(`wrote web/squares-sheet.pdf (${(pdf.length / 1024).toFixed(0)} KB)`);
