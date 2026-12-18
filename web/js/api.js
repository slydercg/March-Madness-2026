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

// Lazily register an npm Capacitor plugin by name (no bundler in web/).
const pluginCache = {};
export function nativePlugin(name) {
  if (!isNative() || typeof window.Capacitor.registerPlugin !== 'function') return null;
  return (pluginCache[name] ||= window.Capacitor.registerPlugin(name));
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
// Printable blank sheet (scripts/print-sheet.mjs) for pools that fill in names on paper.
export const sheetUrl = () => (apiBase() || '') + '/squares-sheet.pdf';
// Uploaded files (sponsor logos) are paths like /media/…; the app loads them from the server.
export const mediaUrl = (path) => (path ? (apiBase() || '') + path : '');

export const client = () => (isNative() ? 'native' : 'web');
