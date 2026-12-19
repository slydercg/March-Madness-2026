// Uncaught errors in the page go to our own API (POST /api/client-errors), which forwards
// them to error monitoring. The CSP allows no third-party scripts, so there is no Sentry SDK
// in the browser. Kept small on purpose: at most a few reports per page load, no duplicates,
// never anything typed into a form.
import { api, isNative } from './api.js';
import { WEB_BUILD } from './version.js';

const MAX_PER_LOAD = 5;
const seen = new Set();
let sent = 0;

function describe(err) {
  if (err instanceof Error) return { message: err.message || String(err), stack: (err.stack || '').slice(0, 4000) };
  if (typeof err === 'string') return { message: err.slice(0, 500) };
  try { return { message: JSON.stringify(err).slice(0, 500) }; } catch { return { message: 'Non-error thrown' }; }
}

export function reportError(err, extra = {}) {
  if (sent >= MAX_PER_LOAD) return;
  const d = describe(err);
  // Our own API errors (4xx/5xx the UI already shows) and offline failures are not bugs to track.
  if (err && (err.status || err.code === 'network')) return;
  const key = d.message + '|' + (d.stack || '').split('\n')[1];
  if (seen.has(key)) return;
  seen.add(key);
  sent++;
  const body = {
    ...d, ...extra,
    route: location.hash.slice(0, 200),
    platform: isNative() ? 'native' : 'web',
    userAgent: navigator.userAgent.slice(0, 300),
    version: WEB_BUILD,
  };
  api('/client-errors', { method: 'POST', body }).catch(() => {});
}

export function installErrorReporting() {
  window.addEventListener('error', (e) => {
    // Resource load failures (an image 404) fire here too, without an error object.
    if (!e.error && !e.message) return;
    reportError(e.error || e.message, e.filename ? { source: `${e.filename}:${e.lineno}:${e.colno}`.slice(0, 200) } : {});
  });
  window.addEventListener('unhandledrejection', (e) => reportError(e.reason));
}
