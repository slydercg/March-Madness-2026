import { api, isNative, setBearer, getBearer, privacyUrl } from '../api.js';
import { html } from '../html.js';
import { fmtDateTime, toast, confirmDialog, openSheet, closeSheet } from '../ui.js';
import { createPasskey, passkeysSupported } from '../passkeys.js';
import { biometricAvailable, hasStoredSession, storeSession, clearStoredSession } from '../native.js';
import { pushSupported, pushWanted, pushPermission, enablePush, disablePush } from '../push.js';

export const name = 'account';
export const title = 'Account';
export const back = () => '/boards';

export async function render({ state }) {
  const [{ passkeys }, bioOk, bioOn, pushPerm] = await Promise.all([
    api('/auth/passkeys'), biometricAvailable(), hasStoredSession(), pushPermission(),
  ]);
  const pushOn = pushWanted() && pushPerm === 'granted';
  const u = state.user;
  return html`
    <section class="page">
      <header class="page-head">
        <h1 class="page-title">${u.displayName}</h1>
        <p class="page-sub">${u.email}${u.isAdmin ? ' · Pool admin' : ''}</p>
      </header>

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
          <label class="switch switch-row"><span class="list-main"><span class="list-title">Use Face ID to sign in</span>
            <span class="list-meta">Keeps you signed in on this iPhone, unlocked only by Face ID.</span></span>
            <input type="checkbox" data-bio-toggle ${bioOn ? 'checked' : ''}><span class="switch-ui" aria-hidden="true"></span></label>
        </div>` : ''}

      ${pushSupported() ? html`
        <div class="card">
          <label class="switch switch-row"><span class="list-main"><span class="list-title">Notifications</span>
            <span class="list-meta">${pushPerm === 'denied'
              ? 'Turned off in iPhone Settings. Allow notifications for Squares Pool there to get them.'
              : 'A heads-up when the numbers are drawn and when one of your squares wins.'}</span></span>
            <input type="checkbox" data-push-toggle ${pushOn ? 'checked' : ''} ${pushPerm === 'denied' ? 'disabled' : ''}><span class="switch-ui" aria-hidden="true"></span></label>
        </div>` : ''}

      <div class="card">
        <h2 class="card-title">Sessions</h2>
        <div class="btn-row">
          <button class="btn btn-secondary" data-action="logout">Sign out</button>
          <button class="btn btn-secondary" data-action="logout-all">Sign out everywhere</button>
        </div>
      </div>

      <div class="card card-danger">
        <h2 class="card-title">Delete account</h2>
        <p class="hint">Permanently deletes your account and passkeys. Boards where you are the only admin are deleted too.</p>
        <button class="btn btn-danger btn-sm" data-action="delete-account">Delete my account</button>
      </div>
      <p class="fine"><a href="${privacyUrl()}" target="_blank" rel="noopener">Privacy Policy</a></p>
    </section>`;
}

async function signedOut(ctx) {
  await clearStoredSession();
  setBearer(null);
  ctx.setUser(null);
  ctx.go('/');
}

export async function onAction(action, el, ctx) {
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
    await api('/auth/logout-all', { method: 'POST', body: {} });
    await signedOut(ctx);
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
  if (form === 'delete-account') {
    await api('/auth/account', { method: 'DELETE', body: { password: new FormData(el).get('password') } });
    closeSheet();
    toast('Your account was deleted.');
    await signedOut(ctx);
  }
}

export async function onChange(t, ctx) {
  if (t.hasAttribute('data-push-toggle')) {
    if (t.checked) {
      const on = await enablePush((path) => ctx.go(path));
      if (!on) { t.checked = false; toast('Notifications weren’t allowed. You can turn them on in iPhone Settings.'); return; }
      toast('Notifications are on.');
    } else {
      await disablePush();
      toast('Notifications are off for this device.');
    }
    return;
  }
  if (!t.hasAttribute('data-bio-toggle')) return;
  if (t.checked) {
    const token = getBearer();
    if (!token || !(await storeSession(ctx.state.user.email, token))) { t.checked = false; toast('Sign in again to turn on Face ID.'); return; }
    toast('Face ID is on.');
  } else {
    await clearStoredSession();
    toast('Face ID is off for this device.');
  }
}
