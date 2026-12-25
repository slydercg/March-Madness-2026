import { api, client, setBearer, isNative, privacyUrl, sheetUrl, appStoreUrl, switchUrl } from '../api.js';
import { html } from '../html.js';
import { openSheet, closeSheet, toast } from '../ui.js';
import { eventList, eventSelect, rememberEvent } from '../events.js';
import { getPasskey, passkeysSupported } from '../passkeys.js';
import { biometricAvailable, storeSession, sessionLocked, lockedSessionPending } from '../native.js';
import { retryStoredSession } from '../app.js';
import { mountCaptcha, unmountCaptcha, resetCaptcha, captchaToken } from '../captcha.js';
import { shareRouteFrom } from '../status.js';

export const name = 'auth';
let signupRole = 'join';

let ctxRef = null;
export function render(ctx) {
  const { params } = ctx;
  ctxRef = ctx;
  if (params.role) signupRole = params.role;
  if (params.mode === 'signin') return signinTpl();
  if (params.mode === 'signup') return signupTpl();
  if (params.mode === 'forgot') return forgotTpl();
  if (params.mode === 'find') return findTpl();
  if (params.mode === 'reset') return resetTpl(params.token);
  if (params.mode === 'verify') return verifyTpl(params.token, ctxRef);
  return landingTpl();
}

// The front door: what it is, what it looks like, and one way in for each kind of visitor.
function landingTpl() {
  return html`
    <section class="landing">
      <div class="landing-hero">
        <h1 class="landing-title">Squares pools that keep score for you.</h1>
        <p class="landing-sub">Fill the board, draw the numbers and send one link. Scores update on their own, so everyone sees who’s winning without texting you.</p>
        <div class="landing-ctas">
          <a class="btn btn-primary" href="#/signup/run">Run a pool</a>
          <a class="btn btn-secondary" href="#/" data-action="have-link">I got a link</a>
        </div>
        <p class="fine">Free. No money changes hands in the app; payouts are between you and your group. Selling squares on paper? <a href="${sheetUrl()}" target="_blank" rel="noopener">Print a sheet</a> and import the photo later.${isNative() ? '' : html` · <a href="${appStoreUrl()}" target="_blank" rel="noopener">Get the iPhone app</a>`} · <a href="${switchUrl()}" target="_blank" rel="noopener">Switching from another pool site?</a> · <a href="${privacyUrl()}" target="_blank" rel="noopener">Privacy</a> · <a href="#/status">Status</a></p>
      </div>
      ${demoBoard()}
      <form class="card link-form" data-form="open-link" id="open-link" novalidate>
        <h2 class="card-title">Got a link from your organizer?</h2>
        <p class="hint">Just open it. You don’t need an account to see the board. Or paste it here. Lost it? <a href="#/find">Ask the organizer</a>.</p>
        <div class="inline-form">
          <label class="sr-only" for="board-link">Board link</label>
          <input id="board-link" name="link" type="url" inputmode="url" placeholder="Paste the board link" autocomplete="off">
          <button class="btn btn-secondary btn-sm" type="submit">Open</button>
        </div>
      </form>
      <ol class="how">
        <li><b>Set up the board.</b> Paste your list of names. The app spots duplicates and counts what’s sold.</li>
        <li><b>Draw and share.</b> One tap draws the numbers at random, with the time on record. Send the link or print a QR sign.</li>
        <li><b>Watch it play out.</b> Live scores pick the winning square every game or quarter, and everyone sees the payouts.</li>
      </ol>
      <p class="landing-events">For the men’s college basketball tournament, the College Football Playoff, the NFL playoffs and the Super Bowl.</p>
      <p class="fine">Already have an account? <a href="#/signin">Sign in</a></p>
    </section>`;
}

// A small, static example of a live board, built from markup so it stays sharp and themed.
function demoBoard() {
  const W = [3, 7, 0, 4, 1], L = [7, 2, 5, 9];
  const names = [['Jordan', 'Riley', 'Sam', 'Casey', 'Pat'], ['Alex', 'Jordan', 'Morgan', 'Drew', 'Sam'],
    ['Taylor', 'Casey', 'Riley', 'Jamie', 'Alex'], ['Pat', 'Sam', 'Drew', 'Morgan', 'Taylor']];
  return html`
    <figure class="demo" aria-label="Example: a live board where Bills 17, Chiefs 24 puts Morgan on the winning square">
      <div class="demo-strip" aria-hidden="true">
        <span class="demo-live"><span class="live-dot"></span>Live · Q3</span>
        <span class="demo-score">Bills <b class="num">17</b> · Chiefs <b class="num">24</b></span>
        <span class="demo-if">If it ends now: <b>Morgan</b> <b class="num prize">$25</b></span>
      </div>
      <table class="pool demo-grid" aria-hidden="true">
        <thead><tr><th class="corner"></th>${W.map((d) => html`<th class="num">${d}</th>`)}</tr></thead>
        <tbody>${names.map((row, r) => html`<tr><th class="num">${L[r]}</th>${row.map((n, c) => {
          const live = W[c] === 4 && L[r] === 7;
          const mine = n === 'Sam';
          return html`<td class="cell ${live ? 'is-live' : ''} ${mine ? 'is-hit' : ''}"><span class="cell-name">${live ? 'Morgan' : n}</span></td>`;
        })}</tr>`)}</tbody>
      </table>
      <figcaption class="fine">An example board mid-game. Your squares are outlined; the live winner glows.</figcaption>
    </figure>`;
}

function signinTpl() {
  return html`
    <section class="auth">
      <h1 class="page-title">Sign in</h1>
      ${lockedSessionPending() ? html`
        <button class="btn btn-primary btn-block" data-action="unlock-session">Unlock with Face ID or passcode</button>
        <div class="divider"><span>or sign in again</span></div>` : ''}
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
      <p class="fine"><a href="#/forgot">Forgot your password?</a> · <a href="#/find">Lost a board link?</a></p>
      <p class="fine">New here? <a href="#/signup">Create an account</a></p>
    </section>`;
}

// Lost the invite: ask the organizer for it. We never show whether an address runs a board, and
// the organizer gets a note to forward their own share link (docs/API.md "Find a board").
let findSentTo = null;
function findTpl() {
  if (findSentTo) {
    return html`
      <section class="auth">
        <h1 class="page-title">We’ve passed it on</h1>
        <p class="sheet-text">If <strong>${findSentTo}</strong> runs a Squares Pool board, they now have a note saying you’d like the link, and they can send it to you straight from their boards page.</p>
        <p class="hint">Board links only ever come from the organizer, so nobody can look up your pool by email. If nothing arrives, text them: they can copy the link in two taps.</p>
        <div class="btn-row">
          <button class="btn btn-secondary" data-action="find-again">Ask someone else</button>
          <a class="btn btn-primary" href="#/">Back</a>
        </div>
      </section>`;
  }
  return html`
    <section class="auth">
      <h1 class="page-title">Find my board</h1>
      <p class="sheet-text">Lost the link? Tell us who runs the pool and we’ll let them know you’d like it. You won’t get the link from us: the organizer sends it, so only they decide who’s in.</p>
      <form data-form="find" class="form" novalidate>
        <label class="field"><span>Organizer’s email</span>
          <input name="organizerEmail" type="email" inputmode="email" autocomplete="off" required autofocus></label>
        <label class="field"><span>Your name</span>
          <input name="name" maxlength="60" autocomplete="name" required placeholder="So they know who’s asking"></label>
        <label class="field"><span>How they can reach you <span class="muted">(optional)</span></span>
          <input name="contact" maxlength="120" autocomplete="email" placeholder="Email or phone"></label>
        <label class="field"><span>Note <span class="muted">(optional)</span></span>
          <input name="message" maxlength="300" placeholder="e.g. Dan’s office pool, I had squares 12 and 40"></label>
        <div id="find-captcha" class="captcha"></div>
        <button class="btn btn-primary btn-block" type="submit">Ask the organizer</button>
      </form>
      <p class="fine">Got the link already? <a href="#/">Open it</a> · <a href="#/signin">Sign in</a></p>
    </section>`;
}

let forgotSentTo = null;
function forgotTpl() {
  if (forgotSentTo) {
    return html`
      <section class="auth">
        <h1 class="page-title">Check your email</h1>
        <p class="sheet-text">If there’s a Squares Pool account for <strong>${forgotSentTo}</strong>, we just sent it a link to choose a new password. The link works once and expires in 30 minutes.</p>
        <p class="hint">Nothing there after a minute? Check spam, or make sure you typed the address you signed up with.</p>
        <div class="btn-row">
          <button class="btn btn-secondary" data-action="forgot-again">Use a different email</button>
          <a class="btn btn-primary" href="#/signin">Back to sign in</a>
        </div>
      </section>`;
  }
  return html`
    <section class="auth">
      <h1 class="page-title">Reset your password</h1>
      <p class="sheet-text">Enter the email you signed up with and we’ll send you a link to choose a new password.</p>
      <form data-form="forgot" class="form" novalidate>
        <label class="field"><span>Email</span>
          <input name="email" type="email" autocomplete="username" inputmode="email" required autofocus></label>
        <button class="btn btn-primary btn-block" type="submit">Email me a reset link</button>
      </form>
      <p class="fine">Remembered it? <a href="#/signin">Sign in</a> · Have a passkey? It still works.</p>
    </section>`;
}

// The confirmation link from the sign-up email. Confirms on open, then sends people on.
async function verifyTpl(token, ctx) {
  let ok = false, message = '';
  try { ok = (await api('/auth/verify', { method: 'POST', body: { token } })).ok; }
  catch (err) { message = err.message; }
  if (ok && ctx.state.user) ctx.setUser({ ...ctx.state.user, emailVerified: true });
  const signedIn = !!ctx.state.user;
  if (!ok) {
    return html`
      <section class="auth">
        <h1 class="page-title">This link didn’t work</h1>
        <p class="sheet-text">${message || 'That confirmation link has expired or was already used.'}</p>
        <div class="btn-row">
          ${signedIn ? html`<a class="btn btn-primary" href="#/account">Open Account</a>` : html`<a class="btn btn-primary" href="#/signin">Sign in</a>`}
        </div>
      </section>`;
  }
  return html`
    <section class="auth">
      <h1 class="page-title">Email confirmed</h1>
      <p class="sheet-text">Thanks. Your address is confirmed, so you can share boards and recover your account if you ever forget your password.</p>
      <div class="btn-row">
        ${signedIn ? html`<a class="btn btn-primary" href="#${ctx.state.user.isAdmin ? '/admin' : '/boards'}">Continue</a>`
                   : html`<a class="btn btn-primary" href="#/signin">Sign in</a>`}
      </div>
    </section>`;
}

// The reset page checks the link first so an expired one says so before anyone types a password.
async function resetTpl(token) {
  let valid = false;
  try { ({ valid } = await api(`/auth/reset/${encodeURIComponent(token)}`)); } catch { valid = false; }
  if (!valid) {
    return html`
      <section class="auth">
        <h1 class="page-title">This link has expired</h1>
        <p class="sheet-text">Reset links work once and expire after 30 minutes. Request a new one and use the newest email.</p>
        <div class="btn-row"><a class="btn btn-primary" href="#/forgot">Request a new link</a><a class="btn btn-secondary" href="#/signin">Sign in</a></div>
      </section>`;
  }
  return html`
    <section class="auth">
      <h1 class="page-title">Choose a new password</h1>
      <form data-form="reset" class="form" novalidate>
        <input type="hidden" name="token" value="${token}">
        <label class="field"><span>New password</span>
          <input name="password" type="password" autocomplete="new-password" required minlength="10" autofocus>
          <span class="hint">At least 10 characters. A short sentence works well.</span></label>
        <button class="btn btn-primary btn-block" type="submit">Save and sign in</button>
      </form>
      <p class="hint">Saving signs you out everywhere else. Your passkeys keep working.</p>
    </section>`;
}

function signupTpl() {
  const running = signupRole === 'run';
  return html`
    <section class="auth">
      <h1 class="page-title">${running ? 'Set up your pool' : 'Create an account'}</h1>
      <p class="page-sub">${running
        ? 'Your account and your first board, in one step. You can add a co-admin and more boards later.'
        : 'Keep the boards you’re in on one page. You don’t need an account to view a link.'}</p>
      <form data-form="signup" class="form" novalidate>
        <label class="field"><span>Your name</span>
          <input name="displayName" autocomplete="name" required maxlength="60"></label>
        <label class="field"><span>Email</span>
          <input name="email" type="email" autocomplete="username" inputmode="email" required></label>
        <label class="field"><span>Password <small class="hint">(10+ characters)</small></span>
          <input name="password" type="password" autocomplete="new-password" required minlength="10"></label>
        ${running ? html`
          <label class="field"><span>Board name</span>
            <input name="boardName" required maxlength="60" placeholder="e.g. Hornets Boosters Super Bowl"></label>
          ${eventList().length ? html`<label class="field"><span>Event</span>${eventSelect({ id: 'signup-event' })}</label>` : ''}` : ''}
        <div class="captcha" id="signup-captcha"></div>
        <button class="btn btn-primary btn-block" type="submit">${running ? 'Create my board' : 'Create account'}</button>
      </form>
      <p class="fine">${running
        ? html`Just playing in a pool? <a href="#/signup/join">Create a regular account</a>`
        : html`Running a pool? <a href="#/signup/run">Set one up</a>`} · <a href="#/signin">Sign in</a></p>
      <p class="fine">By creating an account you agree to our <a href="${privacyUrl()}" target="_blank" rel="noopener">Privacy Policy</a>.</p>
    </section>`;
}

export function mounted({ params }) {
  if (params.mode === 'signup') mountCaptcha(document.getElementById('signup-captcha'));
  else if (params.mode === 'find' && !findSentTo) mountCaptcha(document.getElementById('find-captcha'));
  else unmountCaptcha();
}

export function unmount() { unmountCaptcha(); }

export async function onAction(action, el, ctx) {
  if (action === 'have-link') { const i = document.getElementById('board-link'); i?.scrollIntoView({ behavior: 'smooth', block: 'center' }); i?.focus({ preventScroll: true }); return; }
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
  if (action === 'unlock-session') {
    if (await retryStoredSession()) afterLogin(ctx);
    else toast('Couldn’t unlock. Sign in with your password instead.');
    return;
  }
  if (action === 'faceid-yes') {
    const { email, token } = pendingBio || {};
    closeSheet();
    if (email && token && (await storeSession(email, token, { lock: true }))) toast('Face ID is required to open the app on this iPhone.');
    pendingBio = null;
    afterLogin(ctx);
    return;
  }
  if (action === 'faceid-no') { closeSheet(); pendingBio = null; afterLogin(ctx); }
  if (action === 'forgot-again') { forgotSentTo = null; ctx.rerender(); }

  if (action === 'find-again') { findSentTo = null; ctx.rerender(); }
}

export async function onSubmit(form, el, ctx) {
  const f = Object.fromEntries(new FormData(el));
  if (form === 'open-link') {
    const to = shareRouteFrom(f.link);
    if (!to) throw new Error('That doesn’t look like a board link. It should contain “#/s/” followed by a long code.');
    ctx.go(to);
    return;
  }
  if (form === 'signin') {
    const res = await api('/auth/login', { method: 'POST', body: { email: f.email.trim(), password: f.password, client: client() } });
    await finishLogin(res, ctx, f.email.trim());
  }
  if (form === 'find') {
    const body = { organizerEmail: f.organizerEmail.trim(), name: f.name.trim(), contact: f.contact.trim() || undefined, message: f.message.trim() || undefined };
    const captcha = await captchaToken();
    if (captcha !== undefined) body.captchaToken = captcha || undefined;
    try { await api('/auth/find-board', { method: 'POST', body }); }
    catch (err) { resetCaptcha(); throw err; }
    findSentTo = body.organizerEmail;
    ctx.rerender();
    return;
  }
  if (form === 'forgot') {
    const email = f.email.trim();
    await api('/auth/forgot', { method: 'POST', body: { email } });
    forgotSentTo = email;
    ctx.rerender();
  }
  if (form === 'reset') {
    const res = await api('/auth/reset', { method: 'POST', body: { token: f.token, password: f.password, client: client() } });
    toast('Your password was changed.', 'success');
    await finishLogin(res, ctx, res.user?.email);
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
  // In the app the session is kept in the Keychain so the next launch is already signed in.
  // Face ID is an optional lock on top of that, offered once here and switchable in Account.
  if (isNative() && res.token) {
    const who = email || res.user.email;
    const kept = await storeSession(who, res.token);
    if (kept && !sessionLocked() && (await biometricAvailable())) {
      pendingBio = { email: who, token: res.token };
      openSheet('Require Face ID to open?', html`
        <p class="sheet-text">You’ll stay signed in on this iPhone either way. Turn this on and the app asks for Face ID (or your passcode) when it opens after 15 minutes away. You can change it in Account.</p>
        <div class="btn-row">
          <button class="btn btn-secondary" data-action="faceid-no">Not now</button>
          <button class="btn btn-primary" data-action="faceid-yes">Require Face ID</button>
        </div>`);
      return;
    }
  }
  afterLogin(ctx);
}

function afterLogin(ctx) {
  const next = sessionStorage.getItem('afterLogin');
  sessionStorage.removeItem('afterLogin');
  const user = ctx.state.user;
  ctx.go(next && next !== '/signin' && next !== '/signup' ? next : user.isAdmin ? '/admin' : '/boards');
}

