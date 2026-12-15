// Native (iOS/Capacitor) integrations: Face ID-protected session storage and
// the system share sheet. Every function degrades gracefully on the web.

import { isNative, nativePlugin } from './api.js';

// Keychain items are keyed by the API host. The flag in localStorage only says
// "something is stored" (not secret) so we don't prompt Face ID needlessly.
const FLAG = 'faceid:on';
const bio = () => nativePlugin('NativeBiometric');
function apiHost() {
  const meta = document.querySelector('meta[name="api-base"]');
  try { return new URL((meta && meta.content) || location.origin).host; } catch { return 'squares'; }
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

export function smsHref(text, url) {
  // `sms:?&body=` works on iOS and Android.
  return 'sms:?&body=' + encodeURIComponent(`${text} ${url}`);
}

export async function copyText(s) {
  try { await navigator.clipboard.writeText(s); return true; } catch { return false; }
}
