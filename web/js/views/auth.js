import { api, client, setBearer, isNative } from '../api.js';
import { html } from '../html.js';
import { openSheet, closeSheet, toast } from '../ui.js';
import { eventList, eventSelect, rememberEvent } from '../events.js';
import { getPasskey, passkeysSupported } from '../passkeys.js';
import { biometricAvailable, storeSession } from '../native.js';
import { mountCaptcha, unmountCaptcha, resetCaptcha, captchaToken } from '../captcha.js';

export const name = 'auth';
let signupRole = 'join';

export function render({ params }) {
  if (params.mode === 'signin') return signinTpl();
  if (params.mode === 'signup') return signupTpl();
  return landingTpl();
}

function landingTpl() {
  return html`
    <section class="landing">
      <img class="landing-mark" src="assets/icon.svg" alt="" width="72" height="72">
      <h1 class="landing-title">Your squares pool, kept honest.</h1>
      <p class="landing-sub">Scores update on their own from every game. Everyone sees the same board, the same winners and the same payouts.</p>
      <p class="landing-sub">Works for the college basketball tournament, college football playoff, NFL playoffs and the Super Bowl.</p>
      <div class="stack">
        <a class="btn btn-primary btn-block" href="#/signin">Sign in</a>
        <a class="btn btn-secondary btn-block" href="#/signup">Create an account</a>
      </div>
      <p class="fine">Got a link from your pool organizer? Open it — you can view the board without an account.</p>
    </section>`;
}

function signinTpl() {
  return html`
    <section class="auth">
      <h1 class="page-title">Sign in</h1>
      ${passkeysSupported() ? html`
        <button class="btn btn-primary btn-block" data-action="passkey-signin">Sign in with a passkey</button>
        <div class="divider"><span>or use your password</span></div>` : ''}
      <form data-form="signin" class="form" novalidate>
        <label class="field"><span>Email</span>
          <input name="email" type="email" autocomplete="username webauthn" inputmode="email" required></label>
        <label class="field"><span>Password</span>
          <input name="password" type="password" autocomplete="current-password" required minlength="1"></label>
        <button class="btn ${passkeysSupported() ? 'btn-secondary' : 'btn-primary'} btn-block" type="submit">Sign in</button>
      </form>
      <p class="fine">New here? <a href="#/signup">Create an account</a></p>
    </section>`;
}

function signupTpl() {
  const running = signupRole === 'run';
  return html`
    <section class="auth">
      <h1 class="page-title">Create an account</h1>
      <div class="segmented" role="radiogroup" aria-label="How will you use the app?">
        <button role="radio" aria-checked="${!running}" class="seg ${!running ? 'is-on' : ''}" data-action="role" data-role="join">I’m in a pool</button>
        <button role="radio" aria-checked="${running}" class="seg ${running ? 'is-on' : ''}" data-action="role" data-role="run">I’m running a pool</button>
      </div>
      <p class="fine">${running
        ? 'You’ll be the admin of your first board. You can add one co-admin and more boards later.'
        : 'Follow boards your organizer shares with you and see your squares and payouts.'}</p>
      <form data-form="signup" class="form" novalidate>
        <label class="field"><span>Your name</span>
          <input name="displayName" autocomplete="name" required maxlength="60"></label>
        <label class="field"><span>Email</span>
          <input name="email" type="email" autocomplete="username" inputmode="email" required></label>
        <label class="field"><span>Password</span>
          <input name="password" type="password" autocomplete="new-password" required minlength="10" aria-describedby="pw-hint">
          <small id="pw-hint" class="hint">At least 10 characters. A passphrase works well.</small></label>
        ${running ? html`
          <label class="field"><span>First board name</span>
            <input name="boardName" required maxlength="60" placeholder="e.g. Hornets 11U — Board 1">
            <small class="hint">Must be different from your other board names.</small></label>
          ${eventList().length ? html`<label class="field"><span>Event</span>${eventSelect({ id: 'signup-event' })}
            <small class="hint">Scores, rounds and payouts follow this event.</small></label>` : ''}` : ''}
        <div class="captcha" id="signup-captcha"></div>
        <button class="btn btn-primary btn-block" type="submit">Create account</button>
      </form>
      <p class="fine">Already have an account? <a href="#/signin">Sign in</a></p>
    </section>`;
}

export function mounted({ params }) {
  if (params.mode === 'signup') mountCaptcha(document.getElementById('signup-captcha'));
  else unmountCaptcha();
}

export function unmount() { unmountCaptcha(); }

export async function onAction(action, el, ctx) {
  if (action === 'role') { signupRole = el.dataset.role; ctx.rerender(); return; }
  if (action === 'passkey-signin') {
    const email = document.querySelector('input[name="email"]')?.value.trim() || undefined;
    const { options, flowId } = await api('/auth/passkey/login/options', { method: 'POST', body: email ? { email } : {} });
    let response;
    try { response = await getPasskey(options); }
    catch { toast('Passkey sign-in was cancelled.'); return; }
    const res = await api('/auth/passkey/login/verify', { method: 'POST', body: { flowId, response, client: client() } });
    await finishLogin(res, ctx, email);
    return;
  }
  if (action === 'faceid-yes') {
    const { email, token } = pendingBio || {};
    closeSheet();
    if (email && token && (await storeSession(email, token))) toast('Face ID is on for this device.');
    pendingBio = null;
    afterLogin(ctx);
    return;
  }
  if (action === 'faceid-no') { closeSheet(); pendingBio = null; afterLogin(ctx); }
}

export async function onSubmit(form, el, ctx) {
  const f = Object.fromEntries(new FormData(el));
  if (form === 'signin') {
    const res = await api('/auth/login', { method: 'POST', body: { email: f.email.trim(), password: f.password, client: client() } });
    await finishLogin(res, ctx, f.email.trim());
  }
  if (form === 'signup') {
    const body = { email: f.email.trim(), password: f.password, displayName: f.displayName.trim(), client: client() };
    if (signupRole === 'run') {
      body.firstBoard = { name: f.boardName.trim() };
      if (f.event) { body.firstBoard.event = f.event; rememberEvent(f.event); }
    }
    const captcha = await captchaToken();
    if (captcha !== undefined) body.captchaToken = captcha || undefined;
    let res;
    try { res = await api('/auth/signup', { method: 'POST', body }); }
    catch (err) { resetCaptcha(); throw err; }
    await finishLogin(res, ctx, body.email);
  }
}

let pendingBio = null;
async function finishLogin(res, ctx, email) {
  if (res.token) setBearer(res.token);
  ctx.setUser(res.user);
  if (isNative() && res.token && (await biometricAvailable())) {
    pendingBio = { email: email || res.user.email, token: res.token };
    openSheet('Use Face ID next time?', html`
      <p class="sheet-text">Your session is stored in this iPhone’s Keychain and only unlocks with Face ID. You can turn this off in Account.</p>
      <div class="btn-row">
        <button class="btn btn-secondary" data-action="faceid-no">Not now</button>
        <button class="btn btn-primary" data-action="faceid-yes">Use Face ID</button>
      </div>`);
    return;
  }
  afterLogin(ctx);
}

function afterLogin(ctx) {
  const next = sessionStorage.getItem('afterLogin');
  sessionStorage.removeItem('afterLogin');
  const user = ctx.state.user;
  ctx.go(next && next !== '/signin' && next !== '/signup' ? next : user.isAdmin ? '/admin' : '/boards');
}

