// Step-up confirmation: destructive actions need a recent sign-in, password or passkey.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { REAUTH_MS } from '../src/security/sessions.js';

let db, server, base, token, boardId;
before(async () => {
  db = openDb(':memory:');
  server = createApp({ db, webRoot: null }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await call('POST', '/api/auth/signup', { body: { email: 'a@example.com', password: 'correct horse battery', displayName: 'Ann', client: 'native', firstBoard: { name: 'Boosters' } } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token })).json.boards[0].id;
});
after(() => server.close());
async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
// Age every session past the window, as if the organizer signed in an hour ago.
const age = () => db.prepare('UPDATE sessions SET reauth_at = ?').run(new Date(Date.now() - REAUTH_MS - 60e3).toISOString());

test('a fresh sign-in counts; an hour later the action asks for the password, then goes through', async () => {
  // Payout edits are free before the draw, step-up after it. Payouts must list every round of
  // the event, so start from what the board has and change one amount.
  const current = (await call('GET', `/api/admin/boards/${boardId}`, { token })).json.board.payouts;
  const bump = (n) => ({ ...current, rounds: Object.fromEntries(Object.entries(current.rounds).map(([k, v], i) => [k, i === 0 ? { ...v, enabled: true, amount: n } : v])) });
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token, body: { payouts: bump(10) } })).status, 200);
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/randomize-digits`, { token, body: {} })).status, 200);
  age();
  let r = await call('PATCH', `/api/admin/boards/${boardId}`, { token, body: { payouts: bump(25) } });
  assert.equal(r.status, 401); assert.equal(r.json.error, 'reauth');
  // Name changes never need it.
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token, body: { name: 'Boosters 2027' } })).status, 200);
  // Wrong password: still locked out of the action.
  r = await call('POST', '/api/auth/reauth', { token, body: { password: 'nope nope nope' } });
  assert.equal(r.status, 401); assert.equal(r.json.error, 'unauthenticated');
  r = await call('POST', '/api/auth/reauth', { token, body: { password: 'correct horse battery' } });
  assert.equal(r.status, 200); assert.ok(Date.parse(r.json.until) > Date.now());
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token, body: { payouts: bump(25) } })).status, 200);
});

test('sign out everywhere and delete board are gated the same way', async () => {
  // An admin keeps at least one board, so give Ann a second one to delete the first.
  assert.equal((await call('POST', '/api/admin/boards', { token, body: { name: 'Second board' } })).status, 201);
  age();
  let r = await call('DELETE', `/api/admin/boards/${boardId}`, { token });
  assert.equal(r.status, 401); assert.equal(r.json.error, 'reauth');
  r = await call('POST', '/api/auth/logout-all', { token, body: {} });
  assert.equal(r.status, 401); assert.equal(r.json.error, 'reauth');
  assert.equal((await call('POST', '/api/auth/reauth', { token, body: { password: 'correct horse battery' } })).status, 200);
  assert.equal((await call('DELETE', `/api/admin/boards/${boardId}`, { token })).status, 200);
  assert.equal((await call('POST', '/api/auth/logout-all', { token, body: {} })).status, 200);
  assert.equal((await call('GET', '/api/auth/me', { token })).status, 401, 'the session is gone afterwards');
});

test('reauth only helps the session that did it', async () => {
  const t1 = (await call('POST', '/api/auth/login', { body: { email: 'a@example.com', password: 'correct horse battery', client: 'native' } })).json.token;
  const t2 = (await call('POST', '/api/auth/login', { body: { email: 'a@example.com', password: 'correct horse battery', client: 'web' } })).json.token;
  age();
  assert.equal((await call('POST', '/api/auth/reauth', { token: t1, body: { password: 'correct horse battery' } })).status, 200);
  assert.equal((await call('POST', '/api/auth/logout-all', { token: t2, body: {} })).status, 401, 'the other session still has to confirm');
  assert.equal((await call('POST', '/api/auth/logout-all', { token: t1, body: {} })).status, 200);
});
