// Native (iOS/Capacitor) integrations: Keychain session storage (with an optional
// Face ID lock) and the system share sheet. Every function degrades gracefully on the web.

import { isNative, nativePlugin, apiBase } from './api.js';

// Session persistence on the iPhone. The server session (a bearer token) lives in the
// iOS Keychain, keyed by the API host, so the app stays signed in across launches for
// as long as the server keeps the session alive (30 days sliding, 90 days absolute;
// see server/src/security/sessions.js). Two modes, recorded in localStorage (the mode
// is not a secret, the token never leaves the Keychain):
//   'plain'  — default after any sign-in: read silently at launch, no prompt.
//   'faceid' — opt-in lock: the app asks for Face ID (or the device passcode when Face ID
//              is unavailable or fails) before restoring the session, but only when the
//              last unlock is older than UNLOCK_GRACE_MS, so hopping between apps or
//              reopening a few minutes later never prompts. iOS already protects the
//              device with its own lock; this is a second check for shared phones.
// If the Keychain plugin is missing from a build, the token falls back to localStorage
// (WKWebView keeps it on disk for capacitor://localhost), which still survives relaunch.
const MODE = 'session:mode';
const LEGACY_FLAG = 'faceid:on'; // builds before 1.1 (3) stored '1' here for the Face ID mode
const LS_TOKEN = 'session:token';
const UNLOCKED_AT = 'session:unlockedAt';
const UNLOCK_GRACE_MS = 15 * 60e3;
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
const recentlyUnlocked = () => Date.now() - Number(localStorage.getItem(UNLOCKED_AT) || 0) < UNLOCK_GRACE_MS;
const markUnlocked = () => localStorage.setItem(UNLOCKED_AT, String(Date.now()));

export async function biometricAvailable() {
  if (!isNative() || !bio()) return false;
  try { return !!(await bio().isAvailable({ useFallback: true })).isAvailable; } catch { return false; }
}

// True when the Face ID lock is on (the session itself is kept either way).
export const sessionLocked = () => mode() === 'faceid';

// A session is stored on this device (whatever the lock state).
export async function hasStoredSession() {
  return isNative() && mode() !== null;
}

// Why the last unlock did not produce a token: 'cancelled' (Face ID / passcode dismissed
// or failed), 'missing' (nothing in the Keychain), or null. Lets the sign-in page offer
// "Unlock" instead of a password when the person simply cancelled.
let lastMiss = null;
export const lockedSessionPending = () => isNative() && sessionLocked() && lastMiss === 'cancelled';
export const lastUnlockMiss = () => lastMiss;

// Read the token the Keychain holds, with no prompt. Items written by builds before
// 1.1 (3) in Face ID mode are Secure Enclave-gated: those are read with the biometric
// call (one Face ID prompt) and rewritten plainly, so the grace period applies from then on.
async function readKeychain() {
  if (bio()) {
    try {
      const c = await bio().getCredentials({ server: apiHost() });
      if (c && c.password) return c;
    } catch { /* nothing plain in the Keychain */ }
    if (sessionLocked()) {
      try {
        const c = await bio().getSecureCredentials({ server: apiHost(), reason: 'Unlock your pools' });
        if (c && c.password) { await writeKeychain(c.username, c.password); markUnlocked(); return c; }
      } catch { /* no legacy item, or cancelled */ }
    }
  }
  const t = localStorage.getItem(LS_TOKEN);
  return t ? { username: '', password: t } : null;
}
async function writeKeychain(email, token) {
  if (bio()) {
    try {
      try { await bio().deleteCredentials({ server: apiHost() }); } catch { /* none stored */ }
      await bio().setCredentials({ username: email, password: token, server: apiHost() });
      localStorage.removeItem(LS_TOKEN);
      return true;
    } catch { /* plugin present but the write failed: fall back below */ }
  }
  localStorage.setItem(LS_TOKEN, token);
  return false;
}

// Returns the stored token or null. In Face ID mode, asks for Face ID or the passcode
// first unless the last unlock was within the grace period.
export async function unlockStoredSession() {
  lastMiss = null;
  if (!isNative() || mode() === null) return null;
  if (sessionLocked() && !recentlyUnlocked()) {
    let ok = false;
    try {
      await bio().verifyIdentity({ reason: 'Unlock your pools', title: 'Squares Pool', useFallback: true, maxAttempts: 3 });
      ok = true;
    } catch { ok = false; }
    if (!ok) { lastMiss = 'cancelled'; return null; }
    markUnlocked();
  }
  const c = await readKeychain();
  if (!c) { lastMiss = 'missing'; return null; }
  return c.password;
}

// Keep the session on this device. { lock: true } adds the Face ID / passcode check at
// launch (needs a device lock set up); otherwise it is restored silently.
export async function storeSession(email, token, { lock = false } = {}) {
  if (!isNative() || !token) return false;
  if (lock && !(await biometricAvailable())) return false;
  await writeKeychain(email, token);
  setMode(lock ? 'faceid' : 'plain');
  if (lock) markUnlocked(); // the person just signed in: no second prompt for a while
  return true;
}

export async function clearStoredSession() {
  setMode(null);
  localStorage.removeItem(LS_TOKEN);
  localStorage.removeItem(UNLOCKED_AT);
  lastMiss = null;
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

// What this copy of the app is: platform and the native plugins compiled in. Null on the web.
export function nativeInfo() {
  const cap = window.Capacitor;
  if (!isNative() || !cap) return null;
  const headers = Array.isArray(cap.PluginHeaders) ? cap.PluginHeaders.map((h) => h && h.name).filter(Boolean) : [];
  return { platform: typeof cap.getPlatform === 'function' ? cap.getPlatform() : 'native', plugins: headers, registerPlugin: typeof cap.registerPlugin === 'function' };
}

// ── Live Activities (iOS 16.2+): a board's game on the Lock Screen (docs/LIVE_ACTIVITY.md).
// The board page starts one while a game is live, updates it on every poll, and ends it at
// the final. The activity's push token is handed to `onPushToken` so the page can register it
// with the server, which keeps the activity current once the app is in the background.
const live = () => nativePlugin('LiveActivity');
export async function liveActivityAvailable() {
  if (!isNative() || !live()) return false;
  try { return !!(await live().isAvailable()).available; } catch { return false; }
}
export async function startLiveActivity({ boardId, boardName, myName, url, state }) {
  const r = await live().start({ boardId, boardName, myName: myName || '', url, state });
  return r && r.id;
}
export async function updateLiveActivity(id, state) {
  try { return (await live().update({ id, state })).ok; } catch { return false; }
}
export async function endLiveActivity(id, state = null) {
  try { await live().end(state ? { id, state } : { id }); } catch { /* already gone */ }
}
export async function listLiveActivities() {
  if (!isNative() || !live()) return [];
  try { return (await live().list()).activities || []; } catch { return []; }
}
let tokenHandle = null;
export function onLiveActivityToken(fn) {
  if (!isNative() || !live() || typeof live().addListener !== 'function') return;
  if (tokenHandle && tokenHandle.remove) tokenHandle.remove();
  tokenHandle = live().addListener('pushToken', fn);
}
