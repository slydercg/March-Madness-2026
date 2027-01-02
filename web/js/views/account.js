import { api, isNative, setBearer, getBearer, privacyUrl, appStoreUrl } from '../api.js';
import { WEB_BUILD } from '../version.js';
import { nativeInfo } from '../native.js';
import { html } from '../html.js';
import { fmtDateTime, relTime, toast, confirmDialog, openSheet, closeSheet } from '../ui.js';
import { withReauth } from '../reauth.js';
import { createPasskey, passkeysSupported } from '../passkeys.js';
import { biometricAvailable, hasStoredSession, storeSession, clearStoredSession, sessionLocked } from '../native.js';
import { pushSupported, pushWanted, pushPermission, enablePush, disablePush, testPush, pushState } from '../push.js';
import { themeControl } from '../theme.js';

export const name = 'account';
export const title = 'Account';
export const back = () => '/boards';

export async function render({ state }) {
  const [{ passkeys }, { sessions }, bioOk, bioOn, pushPerm, pushDev] = await Promise.all([
    api('/auth/passkeys'), api('/auth/sessions'), biometricAvailable(), sessionLocked(), pushPermission(),
    api('/push/devices').catch(() => null), // on the web too: says whether an iPhone is registered
  ]);
  const pushOn = pushWanted() && pushPerm === 'granted';
  const pushDevices = pushDev ? pushDev.devices : null;
  sendDiagnostics();
  const u = state.user;
  return html`
    <section class="page">
      <header class="page-head">
        <h1 class="page-title">${u.displayName}</h1>
        <p class="page-sub">${u.email}${u.isAdmin ? ' · Pool admin' : ''}</p>
      </header>

      ${u.emailVerified ? '' : html`
        <div class="card card-notice">
          <div class="card-head"><h2 class="card-title">Confirm your email</h2><span class="pill is-warn">Not confirmed</span></div>
          <p class="hint">We sent a link to <strong>${u.email}</strong> when you signed up. Confirming lets you share boards and recover your account. Nothing there? Check spam, or send it again.</p>
          <button class="btn btn-secondary btn-sm" data-action="resend-verify">Send the link again</button>
        </div>`}

      <div class="card">
        <div class="card-head"><h2 class="card-title">Appearance</h2></div>
        ${themeControl()}
        <p class="hint">System follows your device’s light and dark setting. Remembered on this device.</p>
      </div>

      <div class="card">
        <div class="card-head"><h2 class="card-title">Password</h2>
          <button class="btn btn-secondary btn-sm" data-action="change-password">Change password</button></div>
        <p class="hint">Changing it signs out every other device. This one stays signed in.</p>
      </div>

      <div class="card">
        <div class="card-head"><h2 class="card-title">Passkeys</h2>
          ${passkeysSupported() ? html`<button class="btn btn-secondary btn-sm" data-action="add-passkey">Add a passkey</button>` : ''}</div>
        <p class="hint">Sign in with Face ID or Touch ID instead of a password. Passkeys stay on your device and can’t be phished.</p>
        ${passkeys.length ? html`<ul class="list">${passkeys.map((p) => html`
          <li class="list-row static"><span class="list-main"><span class="list-title">${p.nickname || 'Passkey'}</span>
            <span class="list-meta">Added ${fmtDateTime(p.createdAt)}${p.lastUsedAt ? ' · last used ' + fmtDateTime(p.lastUsedAt) : ''}</span></span>
            <button class="btn btn-ghost btn-sm" data-action="remove-passkey" data-id="${p.id}">Remove</button></li>`)}</ul>`
        : html`<p class="muted">No passkeys yet.</p>`}
      </div>

      ${isNative() && bioOk ? html`
        <div class="card">
          <label class="switch switch-row"><span class="list-main"><span class="list-title">Require Face ID to open</span>
            <span class="list-meta">You stay signed in on this iPhone either way. With this on, the app asks for Face ID (or your passcode) when it opens after 15 minutes away.</span></span>
            <input type="checkbox" data-bio-toggle ${bioOn ? 'checked' : ''}><span class="switch-ui" aria-hidden="true"></span></label>
        </div>` : ''}

      ${!pushSupported() ? html`
        <div class="card">
          <div class="card-head"><h2 class="card-title">Notifications</h2>
            ${pushDevices > 0 ? html`<button class="btn btn-secondary btn-sm" data-action="test-push">Send a test notification</button>` : ''}</div>
          <p class="hint">${pushDevices > 0
            ? `${pushDevices === 1 ? 'Your iPhone is' : `${pushDevices} devices are`} set up for notifications from the Squares Pool app. Send a test from here while the phone is locked to check they come through.`
            : pushDevices === 0
              ? html`No iPhone is registered on this account (<strong>${u.email}</strong>). In the Squares Pool app, check that Account shows this same email, then turn on Notifications there. The test button appears here once a device is registered.`
              : 'Couldn’t check this account’s devices right now.'}</p>
        </div>` : ''}

      ${pushSupported() ? html`
        <div class="card">
          <label class="switch switch-row"><span class="list-main"><span class="list-title">Notifications</span>
            <span class="list-meta">${pushPerm === 'denied'
              ? 'Turned off in iPhone Settings. Allow notifications for Squares Pool there to get them.'
              : 'A heads-up when the numbers are drawn and when one of your squares wins.'}</span></span>
            <input type="checkbox" data-push-toggle ${pushOn ? 'checked' : ''} ${pushPerm === 'denied' ? 'disabled' : ''}><span class="switch-ui" aria-hidden="true"></span></label>
          ${pushOn ? html`
            <p class="hint">${pushStatusLine(pushDevices)}</p>
            <div class="btn-row"><button class="btn btn-secondary btn-sm" data-action="test-push">Send a test notification</button></div>` : ''}
        </div>` : ''}

      ${u.isAdmin ? html`
        <div class="card">
          <label class="switch switch-row"><span class="list-main"><span class="list-title">Tips for organizers</span>
            <span class="list-meta">A few short emails in your first days: filling the board, what to do before kickoff, and what’s there after the game.</span></span>
            <input type="checkbox" data-tips-toggle ${u.tips === false ? '' : 'checked'}><span class="switch-ui" aria-hidden="true"></span></label>
        </div>` : ''}

      <details class="card card-fold">
        <summary><h2 class="card-title">Where you’re signed in</h2><span class="label-aside">${sessions.length === 1 ? 'Just this device' : `${sessions.length} devices`}</span><span class="fold-chev" aria-hidden="true"></span></summary>
        <ul class="list">${sessions.map((s) => html`
          <li class="list-row static"><span class="list-main">
            <span class="list-title">${s.device}${s.current ? html` <span class="pill is-ok">This device</span>` : ''}</span>
            <span class="list-meta">${s.current ? 'Active now' : 'Last active ' + relTime(s.lastSeenAt)} · signed in ${fmtDateTime(s.createdAt)}</span></span>
            ${s.current ? '' : html`<button class="btn btn-ghost btn-sm" data-action="revoke-session" data-id="${s.id}">Sign out</button>`}
          </li>`)}</ul>
        <div class="btn-row">
          <button class="btn btn-secondary" data-action="logout">Sign out</button>
          ${sessions.length > 1 ? html`<button class="btn btn-secondary" data-action="logout-all">Sign out everywhere</button>` : ''}
        </div>
      </details>

      <div class="card card-danger">
        <h2 class="card-title">Delete account</h2>
        <p class="hint">Permanently deletes your account and passkeys. Boards where you are the only admin are deleted too.</p>
        <button class="btn btn-danger btn-sm" data-action="delete-account">Delete my account</button>
      </div>
      <p class="fine"><a href="${privacyUrl()}" target="_blank" rel="noopener">Privacy Policy</a> · <a href="#/status">Service status</a>${u.owner ? html` · <a href="#/funnel">Funnel</a>` : ''}${isNative() ? '' : html` · <a href="${appStoreUrl()}" target="_blank" rel="noopener">Get the iPhone app</a>`} · <a class="credit" href="https://www.slyderconsultinggroup.com" target="_blank" rel="noopener"><img class="credit-logo" src="/assets/scg.svg" alt="" width="14" height="14">Built and powered by SCG</a> · ${appStamp()}</p>
    </section>`;
}

// The build stamp alone; the plugin inventory lives on the status page ("This app").
function appStamp() {
  return html`<span class="muted">${isNative() ? 'App' : 'Web'} ${WEB_BUILD}</span>`;
}
let diagSent = false;
function sendDiagnostics() {
  const n = nativeInfo();
  if (!n || diagSent) return;
  diagSent = true;
  const detail = `web ${WEB_BUILD}; platform ${n.platform}; registerPlugin ${n.registerPlugin}; plugins ${n.plugins.join(',') || 'none'}; push ${pushSupported()}`;
  api('/client-errors', { method: 'POST', body: { message: 'iOS app diagnostics', detail, level: 'info', platform: 'native', version: WEB_BUILD } }).catch(() => {});
}

// One honest line about where this device stands with notifications. The app side
// (pushState) says whether Apple gave us a token and whether the server took it; the
// server side (devices) says how many devices this account can be reached on.
function pushStatusLine(devices) {
  const st = pushState();
  if (st.startsWith('apns:')) return `Apple didn’t issue a token for this iPhone (${st.slice(5)}). Check that the build has the Push Notifications capability.`;
  if (st.startsWith('server:')) return `This iPhone got its token but the server didn’t save it (${st.slice(7)}). Try the toggle again.`;
  if (st === 'waiting') return 'Waiting for Apple to issue this iPhone a token…';
  if (devices === 0) return 'No device is registered on this account yet. Turn the switch off and on again.';
  if (devices === 1) return 'One device is registered on this account.';
  if (devices > 1) return `${devices} devices are registered on this account.`;
  return 'Registered on this account.';
}

async function signedOut(ctx) {
  await clearStoredSession();
  setBearer(null);
  ctx.setUser(null);
  ctx.go('/');
}

export async function onAction(action, el, ctx) {
  if (action === 'test-push') {
    el.disabled = true;
    try {
      const r = await testPush();
      if (r.sent) toast(`Apple accepted it for ${r.devices === 1 ? 'your iPhone' : `${r.devices} devices`}. It should show up in a moment.`, 'success');
      else if (r.error === 'no_devices') toast('No device is registered on this account yet. Turn notifications off and on again, then retry.');
      else toast(`Apple didn’t accept it: ${r.error}. The status page has the details.`);
    } finally { el.disabled = false; }
    return;
  }
  if (action === 'add-passkey') {
    const { flowId, ...options } = await api('/auth/passkey/register/options', { method: 'POST', body: {} });
    let response;
    try { response = await createPasskey(options); } catch { toast('Passkey setup was cancelled.'); return; }
    const nickname = isNative() ? 'iPhone' : (navigator.userAgentData?.platform || 'This device');
    await api('/auth/passkey/register/verify', { method: 'POST', body: { flowId, response, nickname } });
    toast('Passkey added.'); ctx.rerender();
  } else if (action === 'remove-passkey') {
    if (!(await confirmDialog('You won’t be able to sign in with this passkey anymore.', { ok: 'Remove', danger: true }))) return;
    await api(`/auth/passkeys/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' });
    toast('Passkey removed.'); ctx.rerender();
  } else if (action === 'logout') {
    await api('/auth/logout', { method: 'POST', body: {} }).catch(() => {});
    await signedOut(ctx);
  } else if (action === 'logout-all') {
    if (!(await confirmDialog('This signs you out on every device, including this one.', { ok: 'Sign out everywhere' }))) return;
    try { await withReauth(() => api('/auth/logout-all', { method: 'POST', body: {} }), 'sign out everywhere'); }
    catch (err) { if (err.code === 'cancelled') return; throw err; }
    await signedOut(ctx);
  } else if (action === 'resend-verify') {
    const r = await api('/auth/verify/resend', { method: 'POST', body: {} });
    if (r.alreadyVerified) { ctx.setUser({ ...ctx.state.user, emailVerified: true }); toast('Your email is already confirmed.'); ctx.rerender(); return; }
    toast(`Sent. Check ${ctx.state.user.email} for the link.`, 'success');
  } else if (action === 'revoke-session') {
    await api(`/auth/sessions/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' });
    toast('That device was signed out.'); ctx.rerender();
  } else if (action === 'change-password') {
    openSheet('Change password', html`
      <form data-form="change-password" class="form" novalidate>
        <input type="text" name="username" autocomplete="username" value="${ctx.state.user.email}" hidden>
        <label class="field"><span>Current password</span><input name="currentPassword" type="password" autocomplete="current-password" required autofocus></label>
        <label class="field"><span>New password</span><input name="newPassword" type="password" autocomplete="new-password" required minlength="10">
          <span class="hint">At least 10 characters. A short sentence works well.</span></label>
        <p class="hint">Saving signs out every other device. Your passkeys keep working.</p>
        <button class="btn btn-primary btn-block" type="submit">Save new password</button>
      </form>`);
  } else if (action === 'delete-account') {
    openSheet('Delete account', html`
      <form data-form="delete-account" class="form" novalidate>
        <p class="sheet-text">Enter your password to confirm. This can’t be undone.</p>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
        <button class="btn btn-danger btn-block" type="submit">Delete my account</button>
      </form>`);
  }
}

export async function onSubmit(form, el, ctx) {
  if (form === 'change-password') {
    const f = Object.fromEntries(new FormData(el));
    const res = await api('/auth/password', { method: 'POST', body: { currentPassword: f.currentPassword, newPassword: f.newPassword, client: isNative() ? 'native' : 'web' } });
    // This session was rotated: adopt the new token and refresh the Face ID copy of it.
    if (res.token) {
      setBearer(res.token);
      if (await hasStoredSession()) await storeSession(ctx.state.user.email, res.token, { lock: sessionLocked() });
    }
    closeSheet();
    toast('Your password was changed. Other devices were signed out.', 'success');
    ctx.rerender();
    return;
  }
  if (form === 'delete-account') {
    await api('/auth/account', { method: 'DELETE', body: { password: new FormData(el).get('password') } });
    closeSheet();
    toast('Your account was deleted.');
    await signedOut(ctx);
  }
}

export async function onChange(t, ctx) {
  if (t.hasAttribute('data-tips-toggle')) {
    const r = await api('/auth/tips', { method: 'POST', body: { enabled: t.checked } });
    ctx.setUser(r.user);
    toast(t.checked ? 'You’ll get the organizer tips.' : 'No more organizer tips.');
    return;
  }
  if (t.hasAttribute('data-push-toggle')) {
    if (t.checked) {
      const on = await enablePush((path) => ctx.go(path));
      if (!on) { t.checked = false; toast('Notifications weren’t allowed. You can turn them on in iPhone Settings.'); return; }
      toast('Notifications are on.');
      document.addEventListener('push:state', () => ctx.rerender(), { once: true });
      ctx.rerender();
    } else {
      await disablePush();
      toast('Notifications are off for this device.');
    }
    return;
  }
  if (!t.hasAttribute('data-bio-toggle')) return;
  if (t.checked) {
    const token = getBearer();
    if (!token || !(await storeSession(ctx.state.user.email, token, { lock: true }))) { t.checked = false; toast('Sign in again to turn on Face ID.'); return; }
    toast('Face ID is required to open the app.');
  } else {
    // Back to the plain Keychain item: still signed in next launch, no prompt.
    const token = getBearer();
    if (token) await storeSession(ctx.state.user.email, token); else await clearStoredSession();
    toast('Face ID is no longer required to open the app.');
  }
}
