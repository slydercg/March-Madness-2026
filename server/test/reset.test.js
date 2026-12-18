import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createMailer, passwordResetMessage, textToHtml } from '../src/services/mail.js';
import { createPushService } from '../src/services/push.js';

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

async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const EMAIL = 'reset@example.test';
const OLD = 'correct-horse-battery-9';
const NEW = 'brand-new-password-42';
let oldToken;

test('sign up, then ask for a reset: one email with a working link', async () => {
  const s = await call('POST', '/api/auth/signup', { body: { email: EMAIL, password: OLD, displayName: 'Res Etter', client: 'native' } });
  assert.equal(s.status, 201);
  oldToken = s.json.token;
  assert.equal(mail.outbox.length, 1, 'sign-up sends the address confirmation');
  mail.outbox.length = 0;

  const f = await call('POST', '/api/auth/forgot', { body: { email: EMAIL } });
  assert.equal(f.status, 200);
  assert.deepEqual(f.json, { ok: true });
  assert.equal(mail.outbox.length, 1);
  const m = mail.outbox[0];
  assert.equal(m.to, EMAIL);
  assert.match(m.subject, /Reset your Squares Pool password/);
  assert.match(m.from, /no-reply@playsquarespool\.com/);
  assert.ok(m.html.includes('<a href="http://localhost:8787/#/reset/'));
});

test('unknown address: same 200, no email, nothing stored', async () => {
  const f = await call('POST', '/api/auth/forgot', { body: { email: 'nobody@example.test' } });
  assert.equal(f.status, 200);
  assert.deepEqual(f.json, { ok: true });
  assert.equal(mail.outbox.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM password_resets').get().n, 1);
});

test('token is stored hashed and the link reports valid', async () => {
  const link = mail.outbox[0].text.match(/http:\/\/\S+\/#\/reset\/(\S+)/);
  const token = link[1];
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE token_hash = ?').get(token).n, 0, 'raw token must not be stored');
  const v = await call('GET', `/api/auth/reset/${token}`);
  assert.deepEqual(v.json, { valid: true });
  const bad = await call('GET', '/api/auth/reset/not-a-real-token-at-all-xx');
  assert.deepEqual(bad.json, { valid: false });
});

test('reset sets the new password, signs in, ends old sessions, and burns the token', async () => {
  const token = mail.outbox[0].text.match(/#\/reset\/(\S+)/)[1];
  const weak = await call('POST', '/api/auth/reset', { body: { token, password: 'short', client: 'native' } });
  assert.equal(weak.status, 400);

  const r = await call('POST', '/api/auth/reset', { body: { token, password: NEW, client: 'native' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.user.email, EMAIL);
  assert.ok(r.json.token);

  // Old session is gone, new one works.
  assert.equal((await call('GET', '/api/auth/me', { token: oldToken })).status, 401);
  assert.equal((await call('GET', '/api/auth/me', { token: r.json.token })).status, 200);

  // Old password fails, new password works.
  assert.equal((await call('POST', '/api/auth/login', { body: { email: EMAIL, password: OLD, client: 'native' } })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: EMAIL, password: NEW, client: 'native' } })).status, 200);

  // Single use.
  const again = await call('POST', '/api/auth/reset', { body: { token, password: 'another-long-password-7', client: 'native' } });
  assert.equal(again.status, 400);
  assert.equal(again.json.error, 'reset_invalid');
  assert.deepEqual((await call('GET', `/api/auth/reset/${token}`)).json, { valid: false });
});

test('a newer request replaces the older token; expired tokens are refused', async () => {
  await call('POST', '/api/auth/forgot', { body: { email: EMAIL } });
  await call('POST', '/api/auth/forgot', { body: { email: EMAIL } });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE used_at IS NULL').get().n, 1);
  const first = mail.outbox.at(-2).text.match(/#\/reset\/(\S+)/)[1];
  const second = mail.outbox.at(-1).text.match(/#\/reset\/(\S+)/)[1];
  assert.deepEqual((await call('GET', `/api/auth/reset/${first}`)).json, { valid: false });
  assert.deepEqual((await call('GET', `/api/auth/reset/${second}`)).json, { valid: true });
  db.prepare("UPDATE password_resets SET expires_at = '2000-01-01T00:00:00.000Z'").run();
  assert.deepEqual((await call('GET', `/api/auth/reset/${second}`)).json, { valid: false });
  const r = await call('POST', '/api/auth/reset', { body: { token: second, password: NEW, client: 'native' } });
  assert.equal(r.status, 400);
});

test('mail helpers: message wording and HTML rendering', () => {
  const m = passwordResetMessage({ to: 'a@b.test', link: 'https://x.test/#/reset/abc', minutes: 30 });
  assert.match(m.text, /within 30 minutes/);
  assert.match(m.text, /only works once/);
  const html = textToHtml('Hello <world>\n\nhttps://x.test/?a=1&b=2');
  assert.ok(html.includes('Hello &lt;world&gt;'));
  assert.ok(html.includes('<a href="https://x.test/?a=1&amp;b=2">'));
});
