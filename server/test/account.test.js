import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createMailer, emailVerificationMessage } from '../src/services/mail.js';
import { createPushService } from '../src/services/push.js';
import { config } from '../src/config.js';
import { describeDevice } from '../src/security/sessions.js';

const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff: '2099-03-16T22:40:00.000Z', locked: false, games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); },
  async tipoff() { return '2099-03-16T22:40:00.000Z'; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status(ev) { return { event: ev, status: 'ok' }; },
};

let server, base, db, mail;
before(async () => {
  db = openDb(':memory:');
  mail = createMailer({ log: { info() {} } });
  const push = createPushService({ db, senders: [], tournament });
  server = createApp({ db, tournament, webRoot: null, mail, push }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, path, { token, body, headers = {} } = {}) {
  const h = { 'X-Requested-With': 'fetch', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null), headers: res.headers };
}

const EMAIL = 'verify@example.test';
const PASS = 'correct-horse-battery-9';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
let token, boardId;

const verifyToken = () => mail.outbox.at(-1).text.match(/#\/verify\/(\S+)/)[1];

test('sign-up sends a confirmation email; the account starts unverified', async () => {
  const s = await call('POST', '/api/auth/signup', { body: { email: EMAIL, password: PASS, displayName: 'Veri Fied', client: 'native', firstBoard: { name: 'Verify Board' } } });
  assert.equal(s.status, 201, JSON.stringify(s.json));
  token = s.json.token;
  assert.equal(s.json.user.emailVerified, false);
  assert.equal(mail.outbox.length, 1);
  const m = mail.outbox[0];
  assert.equal(m.to, EMAIL);
  assert.match(m.subject, /Confirm your email/);
  assert.match(m.text, /within 24 hours/);
  const raw = verifyToken();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_verifications WHERE token_hash = ?').get(raw).n, 0, 'raw token must not be stored');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_verifications').get().n, 1);
  boardId = (await call('GET', '/api/admin/boards', { token })).json.boards[0].id;
});

test('share links are gated on verification only when REQUIRE_VERIFIED_EMAIL is on', async () => {
  const open = await call('POST', `/api/admin/boards/${boardId}/share-links`, { token, body: {} });
  assert.equal(open.status, 201, 'gate is off by default');
  config.requireVerifiedEmail = true;
  try {
    const gated = await call('POST', `/api/admin/boards/${boardId}/share-links`, { token, body: {} });
    assert.equal(gated.status, 403);
    assert.equal(gated.json.error, 'email_unverified');
  } finally { config.requireVerifiedEmail = false; }
});

test('resend replaces the token; a bad or stale token is refused; the good one verifies', async () => {
  const first = verifyToken();
  const rs = await call('POST', '/api/auth/verify/resend', { token, body: {} });
  assert.deepEqual(rs.json, { ok: true });
  assert.equal(mail.outbox.length, 2);
  const second = verifyToken();
  assert.notEqual(first, second);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_verifications').get().n, 1);

  const stale = await call('POST', '/api/auth/verify', { body: { token: first } });
  assert.equal(stale.status, 400);
  assert.equal(stale.json.error, 'verify_invalid');
  assert.equal((await call('POST', '/api/auth/verify', { body: { token: 'short' } })).status, 400);

  // Works without being signed in: the link may open in another browser.
  const ok = await call('POST', '/api/auth/verify', { body: { token: second } });
  assert.deepEqual(ok.json, { ok: true });
  const me = await call('GET', '/api/auth/me', { token });
  assert.equal(me.json.user.emailVerified, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM email_verifications').get().n, 0, 'single use');
  assert.equal((await call('POST', '/api/auth/verify', { body: { token: second } })).status, 400);
  assert.equal((await call('POST', '/api/auth/verify/resend', { token, body: {} })).json.alreadyVerified, true);
  assert.equal(mail.outbox.length, 2, 'no email once verified');

  config.requireVerifiedEmail = true;
  try {
    assert.equal((await call('POST', `/api/admin/boards/${boardId}/share-links`, { token, body: {} })).status, 201);
  } finally { config.requireVerifiedEmail = false; }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account.email_verified' AND user_id = ?")
    .get(me.json.user.id).n, 1);
});

test('expired verification tokens are refused', async () => {
  const s = await call('POST', '/api/auth/signup', { body: { email: 'late@example.test', password: PASS, displayName: 'Late', client: 'native' } });
  assert.equal(s.status, 201);
  db.prepare("UPDATE email_verifications SET expires_at = '2000-01-01T00:00:00.000Z'").run();
  const r = await call('POST', '/api/auth/verify', { body: { token: verifyToken() } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'verify_invalid');
});

let web, phone;
test('sessions: listed with device, current flagged, one can be revoked', async () => {
  web = (await call('POST', '/api/auth/login', { body: { email: EMAIL, password: PASS, client: 'native' }, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36' } })).json.token;
  phone = (await call('POST', '/api/auth/login', { body: { email: EMAIL, password: PASS, client: 'native' }, headers: { 'User-Agent': IPHONE_UA } })).json.token;
  const list = await call('GET', '/api/auth/sessions', { token: phone });
  assert.equal(list.status, 200);
  const sessions = list.json.sessions;
  assert.equal(sessions.length, 3, 'sign-up session + two logins');
  assert.equal(sessions.filter(s => s.current).length, 1);
  const cur = sessions.find(s => s.current);
  assert.equal(cur.device, 'Squares Pool app', 'native sessions are the app whatever the UA says');
  assert.ok(sessions.every(s => s.id && s.createdAt && s.lastSeenAt && !('tokenHash' in s)));
  assert.ok(!JSON.stringify(sessions).includes(phone));

  // Revoke every other session from the phone: the web token stops working, the phone keeps going.
  assert.equal((await call('GET', '/api/auth/me', { token: web })).status, 200);
  const others = sessions.filter(s => !s.current);
  for (const o of others) assert.deepEqual((await call('DELETE', `/api/auth/sessions/${o.id}`, { token: phone })).json, { ok: true, current: false });
  assert.equal((await call('GET', '/api/auth/me', { token: web })).status, 401, 'revoked session is dead');
  assert.equal((await call('GET', '/api/auth/me', { token: phone })).status, 200);
  assert.equal((await call('DELETE', `/api/auth/sessions/${others[0].id}`, { token: phone })).status, 404, 'already gone');
  // Someone else's session id is 404 too.
  const stranger = (await call('POST', '/api/auth/signup', { body: { email: 'str@example.test', password: PASS, displayName: 'S', client: 'native' } })).json.token;
  const mine = (await call('GET', '/api/auth/sessions', { token: phone })).json.sessions.find(s => s.current);
  assert.equal((await call('DELETE', `/api/auth/sessions/${mine.id}`, { token: stranger })).status, 404);
  assert.equal((await call('GET', '/api/auth/me', { token: phone })).status, 200);
});

test('revoking the current session signs this device out', async () => {
  const mine = (await call('GET', '/api/auth/sessions', { token: phone })).json.sessions.find(s => s.current);
  const r = await call('DELETE', `/api/auth/sessions/${mine.id}`, { token: phone });
  assert.deepEqual(r.json, { ok: true, current: true });
  assert.equal((await call('GET', '/api/auth/me', { token: phone })).status, 401);
});

test('password change: needs the current password, rotates this session, ends the others', async () => {
  const a = (await call('POST', '/api/auth/login', { body: { email: EMAIL, password: PASS, client: 'native' } })).json.token;
  const b = (await call('POST', '/api/auth/login', { body: { email: EMAIL, password: PASS, client: 'native' } })).json.token;
  const NEW = 'a-much-better-passphrase-7';

  const wrong = await call('POST', '/api/auth/password', { token: a, body: { currentPassword: 'not-it-at-all', newPassword: NEW, client: 'native' } });
  assert.equal(wrong.status, 401);
  const weak = await call('POST', '/api/auth/password', { token: a, body: { currentPassword: PASS, newPassword: 'short', client: 'native' } });
  assert.equal(weak.status, 400);
  const same = await call('POST', '/api/auth/password', { token: a, body: { currentPassword: PASS, newPassword: PASS, client: 'native' } });
  assert.equal(same.status, 400);
  assert.ok(same.json.fields.newPassword);
  assert.equal((await call('GET', '/api/auth/me', { token: a })).status, 200, 'failed attempts leave the session alone');

  const ok = await call('POST', '/api/auth/password', { token: a, body: { currentPassword: PASS, newPassword: NEW, client: 'native' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.ok(ok.json.token && ok.json.token !== a, 'a fresh token comes back');
  assert.equal(ok.json.user.email, EMAIL);
  assert.equal((await call('GET', '/api/auth/me', { token: a })).status, 401, 'old token of this device is dead');
  assert.equal((await call('GET', '/api/auth/me', { token: b })).status, 401, 'other device is signed out');
  assert.equal((await call('GET', '/api/auth/me', { token: ok.json.token })).status, 200);
  assert.equal((await call('GET', '/api/auth/sessions', { token: ok.json.token })).json.sessions.length, 1);

  assert.equal((await call('POST', '/api/auth/login', { body: { email: EMAIL, password: PASS, client: 'native' } })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: EMAIL, password: NEW, client: 'native' } })).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account.password_change'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'account.%' AND detail IS NOT NULL").get().n, 0, 'no passwords in the audit log');
});

test('web client: password change sets a new cookie and the old cookie stops working', async () => {
  const email = 'cookie@example.test';
  const r1 = await fetch(base + '/api/auth/signup', { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASS, displayName: 'Cookie', client: 'web' }) });
  assert.equal(r1.status, 201);
  const cookie1 = r1.headers.get('set-cookie').split(';')[0];
  const r2 = await fetch(base + '/api/auth/password', { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({ currentPassword: PASS, newPassword: 'another-long-password-3', client: 'web' }) });
  assert.equal(r2.status, 200);
  const cookie2 = r2.headers.get('set-cookie').split(';')[0];
  assert.notEqual(cookie1, cookie2);
  assert.equal((await fetch(base + '/api/auth/me', { headers: { Cookie: cookie1 } })).status, 401);
  assert.equal((await fetch(base + '/api/auth/me', { headers: { Cookie: cookie2 } })).status, 200);
});

test('device labels', () => {
  assert.equal(describeDevice('native', IPHONE_UA), 'Squares Pool app');
  assert.equal(describeDevice('web', IPHONE_UA), 'Safari on iPhone');
  assert.equal(describeDevice('web', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0'), 'Edge on Windows');
  assert.equal(describeDevice('web', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15'), 'Safari on Mac');
  assert.equal(describeDevice('web', 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0'), 'Firefox on Linux');
  assert.equal(describeDevice('web', null), 'Web browser');
  const m = emailVerificationMessage({ to: 'a@b.test', link: 'https://x.test/#/verify/abc', hours: 24 });
  assert.match(m.text, /https:\/\/x\.test\/#\/verify\/abc/);
});
