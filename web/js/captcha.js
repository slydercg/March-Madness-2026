// Cloudflare Turnstile on the sign-up form. The server says whether it is on
// (GET /api/auth/captcha); when it is off, every function here is a no-op.
import { api, apiBase, isNative } from './api.js';

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let siteKeyP = null, scriptP = null, widget = null, token = null, waiters = [];
let frame = null, onFrameMessage = null;

function siteKey() {
  return (siteKeyP ||= api('/auth/captcha').then(r => r.siteKey || null).catch(() => { siteKeyP = null; return null; }));
}

function loadScript() {
  return (scriptP ||= new Promise((resolve, reject) => {
    if (window.turnstile) return resolve();
    const s = document.createElement('script');
    s.src = SCRIPT; s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { scriptP = null; reject(new Error('Turnstile failed to load')); };
    document.head.appendChild(s);
  }));
}

function settle(t) { token = t; const w = waiters; waiters = []; w.forEach(r => r(t)); }

// In the iOS app the widget runs in a frame served from our domain (captcha-frame.html):
// Turnstile rejects the app's own capacitor://localhost pages.
function mountFrame(el) {
  const origin = new URL(apiBase()).origin;
  frame = document.createElement('iframe');
  frame.className = 'captcha-frame';
  frame.title = 'Security check';
  frame.src = origin + '/captcha-frame.html';
  onFrameMessage = e => {
    if (!frame || e.origin !== origin || e.source !== frame.contentWindow) return;
    const d = e.data || {};
    if (d.from !== 'squares-captcha') return;
    if (d.type === 'token' && typeof d.token === 'string') settle(d.token);
    else if (d.type === 'expired') token = null;
    else if (d.type === 'error') { frame.classList.add('is-interactive'); settle(null); } // show Cloudflare's message
    else if (d.type === 'show') frame.classList.add('is-interactive');
    else if (d.type === 'hide') frame.classList.remove('is-interactive');
  };
  window.addEventListener('message', onFrameMessage);
  el.appendChild(frame);
}

export async function mountCaptcha(el) {
  unmountCaptcha();
  const key = await siteKey();
  if (!key || !el || !el.isConnected) return;
  if (isNative()) return mountFrame(el);
  try { await loadScript(); } catch { settle(null); return; }
  if (!el.isConnected) return;
  widget = window.turnstile.render(el, {
    sitekey: key,
    action: 'signup',
    appearance: 'interaction-only', // invisible unless Cloudflare needs the person to click
    callback: t => settle(t),
    'expired-callback': () => { token = null; },
    'error-callback': () => { settle(null); },
  });
}

export function unmountCaptcha() {
  if (onFrameMessage) window.removeEventListener('message', onFrameMessage);
  if (frame) frame.remove();
  frame = null; onFrameMessage = null;
  if (widget != null && window.turnstile) { try { window.turnstile.remove(widget); } catch { /* already gone */ } }
  widget = null; token = null;
}

export function resetCaptcha() {
  token = null;
  if (frame && frame.contentWindow) frame.contentWindow.postMessage({ to: 'squares-captcha', type: 'reset' }, new URL(apiBase()).origin);
  if (widget != null && window.turnstile) window.turnstile.reset(widget);
}

// Token for the sign-up request: undefined when the check is off, null if it never completed.
export async function captchaToken() {
  if (!(await siteKey())) return undefined;
  if (token) return token;
  return new Promise(resolve => { waiters.push(resolve); setTimeout(() => resolve(token), 20000); });
}
