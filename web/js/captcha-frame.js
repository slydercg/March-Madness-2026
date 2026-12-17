// Runs in captcha-frame.html, which the iOS app frames during sign-up. Turnstile accepts
// only the hostnames its widget lists, and the app's pages load from capacitor://localhost,
// so the widget runs here on our domain and hands its token to the app with postMessage.
// Only the app and our own pages may frame this page (frame-ancestors in headers.js); a
// token is single use, expires in minutes and is only good for creating one account.
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let widget = null;

const send = msg => { if (window.parent !== window) window.parent.postMessage({ from: 'squares-captcha', ...msg }, '*'); };

function loadScript() {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT; s.async = true;
    s.onload = resolve; s.onerror = reject;
    document.head.appendChild(s);
  });
}

async function start() {
  let siteKey = null;
  try { siteKey = (await (await fetch('/api/auth/captcha', { credentials: 'omit' })).json()).siteKey; } catch { /* treated as an error below */ }
  if (!siteKey) return send({ type: 'error' });
  try { await loadScript(); } catch { return send({ type: 'error' }); }
  widget = window.turnstile.render('#cf', {
    sitekey: siteKey,
    action: 'signup',
    appearance: 'interaction-only',
    callback: token => send({ type: 'token', token }),
    'expired-callback': () => send({ type: 'expired' }),
    'error-callback': code => { send({ type: 'error', code: String(code) }); },
    'before-interactive-callback': () => send({ type: 'show' }),
    'after-interactive-callback': () => send({ type: 'hide' }),
  });
}

window.addEventListener('message', e => {
  if (e.source !== window.parent || !e.data || e.data.to !== 'squares-captcha') return;
  if (e.data.type === 'reset' && widget != null) window.turnstile.reset(widget);
});

start();
