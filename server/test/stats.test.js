// First-party product stats (services/stats.js): counted where things happen, read by the owner.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';

let app, server, base, owner, other;
before(async () => {
  config.ownerEmails.push('owner@example.com');
  app = createApp({ db: openDb(':memory:'), webRoot: null });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); config.ownerEmails.splice(config.ownerEmails.indexOf('owner@example.com'), 1); });
async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('sign-ups, boards, draws and page views are counted; only the owner can read them', async () => {
  owner = (await call('POST', '/api/auth/signup', { body: { email: 'owner@example.com', password: 'correct horse battery', displayName: 'Owner', client: 'native', firstBoard: { name: 'Owner board' } } })).json;
  other = (await call('POST', '/api/auth/signup', { body: { email: 'other@example.com', password: 'correct horse battery', displayName: 'Other', client: 'native', firstBoard: { name: 'Other board' } } })).json;
  assert.equal(owner.user.owner, true);
  assert.equal(other.user.owner, false);
  const b = (await call('GET', '/api/admin/boards', { token: owner.token })).json.boards[0].id;
  assert.equal((await call('POST', `/api/admin/boards/${b}/randomize-digits`, { token: owner.token, body: {} })).status, 200);
  assert.equal((await call('POST', '/api/stats/views', { body: { views: [{ route: 'home', client: 'web', n: 3 }, { route: 'board', client: 'native', n: 1 }] } })).status, 202);
  assert.equal((await call('POST', '/api/stats/views', { body: { views: [{ route: 'nope', client: 'web', n: 1 }] } })).status, 400);

  assert.equal((await call('GET', '/api/stats/funnel')).status, 401);
  assert.equal((await call('GET', '/api/stats/funnel', { token: other.token })).status, 404);
  const r = await call('GET', '/api/stats/funnel?days=7', { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.totals['signup'], 2);
  assert.equal(r.json.totals['signup:native'], 2);
  assert.equal(r.json.totals['board.create'], 2, 'the first boards count');
  assert.equal(r.json.totals['board.digits_drawn'], 1);
  assert.equal(r.json.totals['view:home'], 3);
  assert.equal(r.json.totals['client:native'], 1);
  assert.deepEqual(r.json.funnel.map(f => f.name), ['view:home', 'signup', 'board.create', 'board.shared', 'request', 'board.digits_drawn', 'subscribe']);
  assert.equal(r.json.funnel[0].n, 3);
  assert.equal(Object.keys(r.json.byDay).length, 1);
});
