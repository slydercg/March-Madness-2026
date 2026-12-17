import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright');
// Usage: node scripts/appstore-screenshots.mjs <share-link-url> [outdir]  (harness on :3997 in the live phase)
const url = process.argv[2];
const D = (process.argv[3] || 'docs/app-store/screenshots') + '/';
const b = await chromium.launch();
// iPhone 16 Pro Max: 440x956 pt @3x = 1320x2868. Top padding stands in for the status bar + safe area.
const ctx = await b.newContext({ viewport:{width:440,height:956}, deviceScaleFactor:3, isMobile:true, hasTouch:true, colorScheme:'light', userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' });
await ctx.addInitScript(() => { const s=document.createElement('style'); s.textContent=':root{--sat:59px;--sab:34px} .topbar{padding-top:59px!important;min-height:112px!important} .tabbar{padding-bottom:34px!important} body{padding-bottom:0}'; document.addEventListener('DOMContentLoaded',()=>document.head.appendChild(s)); });
const p = await ctx.newPage(); const errs=[]; p.on('pageerror', e => errs.push(String(e)));
const shot = async (n) => { await p.waitForTimeout(500); await p.screenshot({ path: D+n+'.png' }); console.log('shot', n); };
await p.goto('http://localhost:3997/#/'); await p.waitForSelector('.landing-title'); await shot('1-landing');
await p.goto(url); await p.waitForSelector('.you, .grid'); await shot('2-board');
await p.fill('#find-name','Sam Ortiz'); await p.press('#find-name','Enter'); await shot('3-find');
await p.click('.tabbar [data-tab="games"]'); await shot('4-games');
await p.click('.tabbar [data-tab="money"]'); await shot('5-money');
console.log('errors:', JSON.stringify(errs)); await b.close();
