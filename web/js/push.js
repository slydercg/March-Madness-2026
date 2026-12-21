// Push notifications (iOS app only). The Capacitor PushNotifications plugin hands us the
// APNs device token; we register it with the API against the signed-in account. The server
// decides what to send (numbers drawn, a square won). Everything here no-ops on the web.
import { api, isNative, nativePlugin } from './api.js';
import { toast } from './ui.js';

const FLAG = 'push:on';
const plugin = () => nativePlugin('PushNotifications');
let listening = false;
let lastToken = null;
// What happened last on this device: 'idle' | 'waiting' (asked Apple for a token) |
// 'registered' (server has it) | 'server:<status>' | 'apns:<error>'. Shown on the Account page.
let regState = 'idle';
export function pushState() { return regState; }

export function pushSupported() { return isNative() && !!plugin(); }
export function pushWanted() { return localStorage.getItem(FLAG) === '1'; }

/** Current permission: 'granted' | 'denied' | 'prompt' | 'unsupported'. */
export async function pushPermission() {
  if (!pushSupported()) return 'unsupported';
  try { return (await plugin().checkPermissions()).receive; } catch { return 'unsupported'; }
}

function listen(onOpen) {
  if (listening) return;
  listening = true;
  const p = plugin();
  p.addListener('registration', async ({ value }) => {
    lastToken = value;
    console.info('[push] APNs token received', String(value).slice(0, 8) + '…');
    try {
      await api('/push/devices', { method: 'POST', body: { token: value, platform: 'ios' } });
      regState = 'registered';
      console.info('[push] device registered with the server');
    } catch (err) {
      // Not signed in yet, or offline: enable() runs again on the next sign-in.
      regState = `server:${err?.status || err?.message || 'error'}`;
      console.warn('[push] device registration failed', err?.status || err?.message || err);
    }
    document.dispatchEvent(new CustomEvent('push:state', { detail: regState }));
  });
  p.addListener('registrationError', (err) => {
    regState = `apns:${err?.error || err?.message || 'error'}`;
    console.error('[push] APNs registration failed', err?.error || err);
    localStorage.removeItem(FLAG);
    document.dispatchEvent(new CustomEvent('push:state', { detail: regState }));
  });
  // A push that lands while the app is open: iOS shows the banner (presentationOptions in
  // capacitor.config.json), and we echo it in-app too so a delivery is never invisible, for
  // instance the "You won" that follows turning notifications on while a game is already over.
  p.addListener('pushNotificationReceived', (n) => {
    console.info('[push] received in foreground', n?.title || '');
    const title = n?.title || 'Squares Pool', body = n?.body || '';
    toast(body ? `${title}: ${body}` : title, 'success');
  });
  // Tapping a notification opens the board it is about.
  p.addListener('pushNotificationActionPerformed', ({ notification }) => {
    const url = notification?.data?.url;
    if (typeof url === 'string' && url.startsWith('/#/')) onOpen?.(url.slice(2));
  });
}

/** Ask for permission (first time) and register this device. Returns true when on. */
export async function enablePush(onOpen) {
  if (!pushSupported()) return false;
  listen(onOpen);
  let perm = await pushPermission();
  if (perm === 'prompt' || perm === 'prompt-with-rationale') perm = (await plugin().requestPermissions()).receive;
  if (perm !== 'granted') { localStorage.removeItem(FLAG); return false; }
  localStorage.setItem(FLAG, '1');
  regState = 'waiting';
  await plugin().register(); // fires 'registration' with the token
  return true;
}

/** One alert to this account's devices, with the server's verdict. */
export function testPush() { return api('/push/test', { method: 'POST', body: {} }); }

/** Forget this device on the server and stop registering it. */
export async function disablePush() {
  localStorage.removeItem(FLAG);
  regState = 'idle';
  if (lastToken) {
    try { await api('/push/devices', { method: 'DELETE', body: { token: lastToken } }); } catch { /* best effort */ }
  }
  if (pushSupported()) { try { await plugin().unregister?.(); } catch { /* older plugin */ } }
}

/** On launch and after sign-in: re-register silently if the person turned push on before. */
export async function resumePush(onOpen) {
  if (!pushSupported()) return;
  listen(onOpen);
  if (pushWanted() && (await pushPermission()) === 'granted') { regState = 'waiting'; try { await plugin().register(); } catch { /* ignore */ } }
}
