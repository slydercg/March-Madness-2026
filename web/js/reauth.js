// Step-up confirmation (docs/SECURITY.md). The server answers 401 { error: 'reauth' } when a
// destructive action needs the session's owner to prove themselves again: deleting a board,
// signing out everywhere, emailing everyone on a board, changing payouts after the draw. This
// module turns that answer into a sheet asking for the password (or a passkey), tells the
// server, and runs the action again. Good for five minutes on this session.
import { api, client } from './api.js';
import { html } from './html.js';
import { openSheet, closeSheet, errorText } from './ui.js';
import { getPasskey, passkeysSupported } from './passkeys.js';

export const isReauth = (err) => !!err && err.status === 401 && err.code === 'reauth';

// Run fn; if the server asks for step-up, confirm and run it once more. Any other error, or the
// person closing the sheet, is thrown to the caller as usual.
export async function withReauth(fn, why) {
  try { return await fn(); }
  catch (err) {
    if (!isReauth(err)) throw err;
    if (!(await confirmIdentity(why))) throw Object.assign(new Error('Cancelled.'), { code: 'cancelled', status: 0 });
    return fn();
  }
}

// The sheet. Resolves true once the server accepted the password or passkey, false if closed.
export function confirmIdentity(why = 'this change') {
  return new Promise((resolve) => {
    openSheet('Confirm it’s you', html`
      <p class="sheet-text">To ${why}, confirm your password${passkeysSupported() ? ' or use a passkey' : ''}. You won’t be asked again for five minutes.</p>
      ${passkeysSupported() ? html`<button class="btn btn-secondary btn-block" data-action="reauth-passkey">Use a passkey</button>
        <div class="divider"><span>or</span></div>` : ''}
      <form data-form="reauth" class="form" novalidate>
        <label class="field"><span>Password</span>
          <input name="password" type="password" autocomplete="current-password" required minlength="1" autofocus></label>
        <p class="field-error" data-reauth-error role="alert" hidden></p>
        <button class="btn btn-primary btn-block" type="submit">Confirm</button>
      </form>`);
    const root = document.getElementById('sheet-root');
    const errBox = () => root.querySelector('[data-reauth-error]');
    const showErr = (msg) => { const e = errBox(); if (e) { e.textContent = msg; e.hidden = !msg; } };
    let done = false;
    const finish = (ok) => { if (done) return; done = true; root.removeEventListener('click', onClick, true); root.removeEventListener('submit', onSubmit, true); closeSheet(); resolve(ok); };
    const onSubmit = async (e) => {
      if (!e.target.matches('form[data-form="reauth"]')) return;
      e.preventDefault(); e.stopPropagation();
      const password = e.target.elements.password.value;
      if (!password) { showErr('Enter your password.'); return; }
      try { await api('/auth/reauth', { method: 'POST', body: { password } }); finish(true); }
      catch (err) { showErr(err.status === 401 ? 'That password is incorrect.' : errorText(err)); }
    };
    const onClick = async (e) => {
      const a = e.target.closest('[data-action]');
      if (!a) return;
      if (a.dataset.action === 'close-sheet') { e.stopPropagation(); finish(false); return; }
      if (a.dataset.action !== 'reauth-passkey') return;
      e.stopPropagation();
      try {
        const { options, flowId } = await api('/auth/passkey/login/options', { method: 'POST', body: {} });
        let response;
        try { response = await getPasskey(options); } catch { showErr('Passkey check was cancelled.'); return; }
        await api('/auth/passkey/reauth/verify', { method: 'POST', body: { flowId, response, client: client() } });
        finish(true);
      } catch (err) { showErr(errorText(err)); }
    };
    root.addEventListener('click', onClick, true);
    root.addEventListener('submit', onSubmit, true);
  });
}
