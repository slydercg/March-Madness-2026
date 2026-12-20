// Native (iOS/Capacitor) integrations: Keychain session storage (with an optional
// Face ID lock) and the system share sheet. Every function degrades gracefully on the web.

import { isNative, nativePlugin, apiBase } from './api.js';

// Session persistence on the iPhone. The server session (a bearer token) lives in the
// iOS Keychain, keyed by the API host, so the app stays signed in across launches for
// as long as the server keeps the session alive (30 days sliding, 90 days absolute;
// see server/src/security/sessions.js). Two modes, recorded in localStorage (the mode
// is not a secret, the token never leaves the Keychain):
//   'plain'  — default after any sign-in: read silently at launch, no prompt.
//   'faceid' — opt-in: the Keychain item is gated by the Secure Enclave, so reading it
//              at launch raises Face ID. Invalidated if Face ID enrollment changes.
// If the Keychain plugin is missing from a build, the token falls back to localStorage
// (WKWebView keeps it on disk for capacitor://localhost), which still survives relaunch.
const MODE = 'session:mode';
const LEGACY_FLAG = 'faceid:on'; // builds before 1.1 stored '1' here for the Face ID mode
const LS_TOKEN = 'session:token';
const bio = () => nativePlugin('NativeBiometric');
function apiHost() {
  try { return new URL(apiBase() || location.origin).host; } catch { return 'squares'; }
}
function mode() {
  const m = localStorage.getItem(MODE);
  if (m) return m;
  return localStorage.getItem(LEGACY_FLAG) === '1' ? 'faceid' : null;
}
function setMode(m) {
  localStorage.removeItem(LEGACY_FLAG);
  if (m) localStorage.setItem(MODE, m); else localStorage.removeItem(MODE);
}

export async function biometricAvailable() {
  if (!isNative() || !bio()) return false;
  try { return !!(await bio().isAvailable()).isAvailable; } catch { return false; }
}

// True when the Face ID lock is on (the session itself is kept either way).
export const sessionLocked = () => mode() === 'faceid';

export async function hasStoredSession() {
  if (!isNative()) return false;
  const m = mode();
  if (!m) return false;
  return m === 'faceid' ? biometricAvailable() : true;
}

// Returns the stored token or null. In Face ID mode the prompt is raised by the Secure
// Enclave-gated Keychain read itself (getSecureCredentials), not a JS-level check;
// cancelled, failed, or enrollment changed → null → normal sign-in.
export async function unlockStoredSession() {
  if (mode() === 'faceid') {
    try {
      const c = await bio().getSecureCredentials({ server: apiHost(), reason: 'Sign in to your pools' });
      return c && c.password ? c.password : null;
    } catch { return null; }
  }
  if (bio()) {
    try {
      const c = await bio().getCredentials({ server: apiHost() });
      if (c && c.password) return c.password;
    } catch { /* nothing in the Keychain; try the fallback */ }
  }
  return localStorage.getItem(LS_TOKEN) || null;
}

// Keep the session on this device. { lock: true } gates it behind Face ID (needs
// biometrics enrolled); otherwise it is stored plainly and restored silently at launch.
export async function storeSession(email, token, { lock = false } = {}) {
  if (!isNative() || !token) return false;
  if (lock) {
    if (!(await biometricAvailable())) return false;
    try { await bio().deleteCredentials({ server: apiHost() }); } catch { /* none stored */ }
    // accessControl 1 = BIOMETRY_CURRENT_SET: item is invalidated if Face ID enrollment changes.
    await bio().setCredentials({ username: email, password: token, server: apiHost(), accessControl: 1 });
    localStorage.removeItem(LS_TOKEN);
    setMode('faceid');
    return true;
  }
  let inKeychain = false;
  if (bio()) {
    try {
      try { await bio().deleteCredentials({ server: apiHost() }); } catch { /* none stored */ }
      await bio().setCredentials({ username: email, password: token, server: apiHost() });
      inKeychain = true;
    } catch { /* plugin present but the write failed: fall back below */ }
  }
  if (inKeychain) localStorage.removeItem(LS_TOKEN); else localStorage.setItem(LS_TOKEN, token);
  setMode('plain');
  return true;
}

export async function clearStoredSession() {
  setMode(null);
  localStorage.removeItem(LS_TOKEN);
  if (!isNative() || !bio()) return;
  try { await bio().deleteCredentials({ server: apiHost() }); } catch { /* none stored */ }
}

// Share a read-only link. Returns 'shared' | 'cancelled' | 'fallback'.
export async function shareLink({ title, text, url }) {
  if (isNative() && nativePlugin('Share')) {
    try { await nativePlugin('Share').share({ title, text, url, dialogTitle: title }); return 'shared'; } catch { return 'cancelled'; }
  }
  if (navigator.share) {
    try { await navigator.share({ title, text, url }); return 'shared'; } catch { return 'cancelled'; }
  }
  return 'fallback';
}

// Haptics: a light tap of feedback on the iPhone (Taptic Engine), a short buzz on
// Android browsers, nothing elsewhere. kind: 'success' (a win) | 'draw' (numbers in).
export async function haptic(kind = 'success') {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const h = nativePlugin('Haptics');
  if (h) {
    try {
      if (kind === 'success') await h.notification({ type: 'SUCCESS' });
      else await h.impact({ style: 'MEDIUM' });
    } catch { /* plugin missing in this build */ }
    return;
  }
  if (navigator.vibrate) navigator.vibrate(kind === 'success' ? [30, 60, 30] : 20);
}

export function smsHref(text, url) {
  // `sms:?&body=` works on iOS and Android.
  return 'sms:?&body=' + encodeURIComponent(`${text} ${url}`);
}

export async function copyText(s) {
  try { await navigator.clipboard.writeText(s); return true; } catch { return false; }
}

// ── In-app purchases (iOS) ─────────────────────────────────────────────────
// A local StoreKit 2 plugin (ios/App/App/PurchasesPlugin.swift). The server grants the upgrade
// only after confirming the transaction with Apple, so the plugin leaves the transaction
// unfinished until finishPurchase() is called.
const store = () => nativePlugin('Purchases');
export const canBuyNative = () => isNative() && !!store();

export async function nativePrice(productId) {
  try {
    const r = await store().products({ ids: [productId] });
    return (r.products || []).find((p) => p.id === productId)?.displayPrice || null;
  } catch { return null; }
}

// Resolves { state: 'purchased', transactionId } | { state: 'cancelled' } | { state: 'pending' }.
export async function buyNative(productId, appAccountToken) {
  return store().purchase({ id: productId, appAccountToken });
}
export async function finishPurchase(transactionId) {
  try { await store().finish({ transactionId }); } catch { /* finished later from unfinished() */ }
}
// Transactions the app paid for but never finished (the confirm call failed, the app was
// killed): [{ transactionId, productId, appAccountToken }], for the editor to retry.
export async function unfinishedPurchases() {
  try { return (await store().unfinished()).transactions || []; } catch { return []; }
}
