import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createCaptcha } from '../src/security/captcha.js';

// Fake siteverify: "good" passes for the signup action, "wrong-action" passes for another action.
const calls = [];
const fakeFetch = async (url, { body }) => {
  calls.push({ url, body: Object.fromEntries(body) });
  const t = body.get('response');
  if (t === 'boom') throw new Error('network down');
  const ok = t === 'good' || t === 'wrong-action';
  return { json: async () => ({ success: ok, action: t === 'wrong-action' ? 'login' : 'signup' }) };
};

test('captcha is off without both keys and passes everything', async () => {
  const c = createCaptcha({ siteKey: 'k', secret: null, fetchImpl: fakeFetch });
  assert.equal(c.enabled, false);
  assert.equal(c.siteKey, null);
  assert.equal(await c.verify(undefined), true);
});

test('captcha verifies with Cloudflare and fails closed', async () => {
  const c = createCaptcha({ siteKey: 'site', secret: 'shh', fetchImpl: fakeFetch });
  assert.equal(await c.verify('good', '203.0.113.9'), true);
  assert.deepEqual(calls.at(-1).body, { secret: 'shh', response: 'good', remoteip: '203.0.113.9' });
  assert.match(calls.at(-1).url, /challenges\.cloudflare\.com\/turnstile\/v0\/siteverify$/);
  assert.equal(await c.verify('bad'), false);
  assert.equal(await c.verify('wrong-action'), false);
  assert.equal(await c.verify('boom'), false);
  assert.equal(await c.verify(''), false);
  assert.equal(await c.verify(undefined), false);
  assert.equal(await c.verify('x'.repeat(3000)), false);
});

let server, base;
before(async () => {
  const captcha = createCaptcha({ siteKey: 'site-key-123', secret: 'shh', fetchImpl: fakeFetch });
  server = createApp({ db: openDb(':memory:'), tournament: {}, captcha }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (path, body) => fetch(base + path, {
  method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then(async r => ({ status: r.status, json: await r.json() }));

test('signup requires a valid Turnstile token when the check is on', async () => {
  const cfg = await fetch(base + '/api/auth/captcha').then(r => r.json());
  assert.equal(cfg.siteKey, 'site-key-123');
  const user = { email: 'cap@example.com', password: 'correct horse battery', displayName: 'Cap', client: 'native' };
  let r = await post('/api/auth/signup', user);
  assert.equal(r.status, 400); assert.equal(r.json.error, 'captcha');
  r = await post('/api/auth/signup', { ...user, captchaToken: 'bad' });
  assert.equal(r.status, 400); assert.equal(r.json.error, 'captcha');
  r = await post('/api/auth/signup', { ...user, captchaToken: 'good' });
  assert.equal(r.status, 201); assert.ok(r.json.token);
});
