// Native (iOS/Capacitor) integrations: Face ID-protected session storage and
// the system share sheet. Every function degrades gracefully on the web.

import { isNative, nativePlugin, apiBase } from './api.js';

// Keychain items are keyed by the API host. The flag in localStorage only says
// "something is stored" (not secret) so we don't prompt Face ID needlessly.
const FLAG = 'faceid:on';
const bio = () => nativePlugin('NativeBiometric');
function apiHost() {
  try { return new URL(apiBase() || location.origin).host; } catch { return 'squares'; }
}

export async function biometricAvailable() {
  if (!isNative() || !bio()) return false;
  try { return !!(await bio().isAvailable()).isAvailable; } catch { return false; }
}

export async function hasStoredSession() {
  return localStorage.getItem(FLAG) === '1' && (await biometricAvailable());
}

// Face ID prompt is raised by the Secure Enclave-gated Keychain read itself
// (getSecureCredentials), not a JS-level verifyIdentity check. Returns token or null.
export async function unlockStoredSession() {
  try {
    const c = await bio().getSecureCredentials({ server: apiHost(), reason: 'Sign in to your pools' });
    return c && c.password ? c.password : null;
  } catch { return null; } // cancelled, failed, or enrollment changed → normal sign-in
}

export async function storeSession(email, token) {
  if (!(await biometricAvailable())) return false;
  // accessControl 1 = BIOMETRY_CURRENT_SET: item is invalidated if Face ID enrollment changes.
  await bio().setCredentials({ username: email, password: token, server: apiHost(), accessControl: 1 });
  localStorage.setItem(FLAG, '1');
  return true;
}

export async function clearStoredSession() {
  localStorage.removeItem(FLAG);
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
