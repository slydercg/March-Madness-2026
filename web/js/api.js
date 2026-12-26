// Thin fetch wrapper for /api. Same-origin cookie on web, bearer token on native.

let bearer = null;

export function isNative() {
  return !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
}

// API origin: empty = same-origin (web). The iOS app runs from capacitor://localhost,
// so it calls the production API unless <meta name="api-base"> points somewhere else
// (for example a staging server or a Mac on the local network).
export const NATIVE_API_BASE = 'https://playsquarespool.com';
export function apiBase() {
  const meta = document.querySelector('meta[name="api-base"]');
  const v = (meta && meta.content.trim()) || window.__API_BASE__ || (isNative() ? NATIVE_API_BASE : '');
  return v.replace(/\/+$/, '');
}

// Reach a Capacitor plugin by name. web/ has no bundler, so @capacitor/core (which defines
// Capacitor.registerPlugin) is never loaded in the app. The runtime the WebView injects does
// give us what we need: PluginHeaders (the plugins compiled into the app), nativePromise()
// for method calls and addListener() for events. Build a small proxy on those. Returns null
// on the web and for plugins the app was built without.
const pluginCache = {};
export function nativePlugin(name) {
  if (!isNative()) return null;
  const cap = window.Capacitor;
  if (pluginCache[name] !== undefined) return pluginCache[name];
  let plugin = null;
  if (typeof cap.registerPlugin === 'function') {
    plugin = cap.registerPlugin(name);
  } else if (typeof cap.nativePromise === 'function' && pluginAvailable(cap, name)) {
    plugin = bridgeProxy(cap, name);
  }
  return (pluginCache[name] = plugin);
}

function pluginAvailable(cap, name) {
  if (Array.isArray(cap.PluginHeaders)) return cap.PluginHeaders.some((h) => h && h.name === name);
  return typeof cap.isPluginAvailable === 'function' ? cap.isPluginAvailable(name) : false;
}

function bridgeProxy(cap, name) {
  const addListener = (event, cb) => cap.addListener(name, event, cb);
  const target = { addListener, removeAllListeners: () => cap.nativePromise(name, 'removeAllListeners', {}) };
  return new Proxy(target, {
    get(t, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined; // not thenable
      if (prop in t) return t[prop];
      return (options = {}) => cap.nativePromise(name, prop, options);
    },
  });
}
export function setBearer(t) { bearer = t || null; }
export function getBearer() { return bearer; }

export class ApiError extends Error {
  constructor(status, body) {
    super((body && body.message) || `Request failed (${status})`);
    this.status = status;
    this.code = (body && body.error) || 'server';
    this.fields = (body && body.fields) || null;
  }
}

export async function api(path, { method = 'GET', body, shareToken, form, keepalive = false } = {}) {
  const headers = { 'X-Requested-With': 'fetch', Accept: 'application/json' };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (shareToken) headers['X-Share-Token'] = shareToken;
  let payload;
  if (form) payload = form; // multipart — browser sets the boundary
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }

  let res;
  try {
    // Native: bearer token only, never cookies. Web: same-origin session cookie.
    res = await fetch(apiBase() + '/api' + path, { method, headers, body: payload, keepalive, credentials: isNative() ? 'omit' : 'same-origin' });
  } catch {
    window.dispatchEvent(new Event('api:unreachable'));
    throw new ApiError(0, { error: 'network', message: 'Can’t reach the server. Check your connection and try again.' });
  }
  window.dispatchEvent(new Event('api:reachable'));
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) { try { data = await res.json(); } catch { data = null; } }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

// Privacy policy: a page on the site. In the iOS app it opens in Safari (target=_blank).
export const privacyUrl = () => (apiBase() || '') + '/privacy';
// For commissioners moving from an older pool site (web/switch.html).
export const switchUrl = () => (apiBase() || '') + '/switch';
// Printable blank sheet (scripts/print-sheet.mjs) for pools that fill in names on paper.
export const sheetUrl = () => (apiBase() || '') + '/squares-sheet.pdf';
// The iOS app's App Store page (Squares Pool: Live Scores). Shown on the web only: inside the
// app it would just bounce the person back to where they already are.
export const APP_STORE_URL = 'https://apps.apple.com/app/squares-pool-live-scores/id6848790424';
export const appStoreUrl = () => APP_STORE_URL;
// Uploaded files (sponsor logos) are paths like /media/…; the app loads them from the server.
export const mediaUrl = (path) => (path ? (apiBase() || '') + path : '');

export const client = () => (isNative() ? 'native' : 'web');
