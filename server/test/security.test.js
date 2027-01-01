// security.txt and per-account rate limiting.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { limiters, limitKey, errorHandler } from '../src/security/middleware.js';

const servers = [];
after(() => servers.forEach(s => s.close()));
async function listen(app) {
  const s = app.listen(0); servers.push(s);
  await new Promise(r => s.once('listening', r));
  return `http://127.0.0.1:${s.address().port}`;
}

test('security.txt names the contacts, a future expiry and the policy page', async () => {
  const base = await listen(createApp({ db: openDb(':memory:'), webRoot: null }));
  const res = await fetch(base + '/.well-known/security.txt');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/plain/);
  const text = await res.text();
  assert.match(text, /^Contact: mailto:security@playsquarespool\.com$/m);
  assert.match(text, /^Policy: .*\/privacy#security$/m);
  const exp = Date.parse(text.match(/^Expires: (.+)$/m)[1]);
  assert.ok(exp > Date.now() + 180 * 86400e3 && exp < Date.now() + 400 * 86400e3, 'expires between 6 and 13 months out');
});

test('limit keys: accounts count on their own, anonymous traffic by address', () => {
  assert.equal(limitKey({ user: { id: 'u1' }, ip: '203.0.113.9' }), 'u:u1');
  assert.equal(limitKey({ ip: '203.0.113.9' }), '203.0.113.9');
  // IPv6 collapses to its /56, so one household with rotating addresses is one bucket.
  assert.equal(limitKey({ ip: '2001:db8:1:2:3:4:5:6' }), limitKey({ ip: '2001:db8:1:2:ffff::1' }));
});

test('two accounts on one address do not share a write bucket, and one account cannot dodge it', async () => {
  const app = express();
  app.use((req, _res, next) => { req.user = req.get('x-user') ? { id: req.get('x-user') } : null; next(); });
  app.post('/p', limiters.post, (_req, res) => res.sendStatus(201));
  app.use(errorHandler);
  const base = await listen(app);
  const hit = (user) => fetch(base + '/p', { method: 'POST', headers: user ? { 'x-user': user } : {} }).then(r => r.status);
  for (let i = 0; i < 20; i++) assert.equal(await hit('ann'), 201);
  assert.equal(await hit('ann'), 429, 'the 21st comment from the same account is refused');
  assert.equal(await hit('bob'), 201, 'a second account on the same address still posts');
  assert.equal(await hit(null), 201, 'anonymous traffic on the address has its own bucket');
});
