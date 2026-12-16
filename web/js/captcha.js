// Cloudflare Turnstile on the sign-up form. The server says whether it is on
// (GET /api/auth/captcha); when it is off, every function here is a no-op.
import { api } from './api.js';

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let siteKeyP = null, scriptP = null, widget = null, token = null, waiters = [];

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

export async function mountCaptcha(el) {
  unmountCaptcha();
  const key = await siteKey();
  if (!key || !el || !el.isConnected) return;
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
  if (widget != null && window.turnstile) { try { window.turnstile.remove(widget); } catch { /* already gone */ } }
  widget = null; token = null;
}

export function resetCaptcha() {
  token = null;
  if (widget != null && window.turnstile) window.turnstile.reset(widget);
}

// Token for the sign-up request: undefined when the check is off, null if it never completed.
export async function captchaToken() {
  if (!(await siteKey())) return undefined;
  if (token) return token;
  return new Promise(resolve => { waiters.push(resolve); setTimeout(() => resolve(token), 20000); });
}
