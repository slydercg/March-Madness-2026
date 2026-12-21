import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createPushService } from '../src/services/push.js';
import { HttpError } from '../src/security/middleware.js';

const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff: '2099-03-16T22:40:00.000Z', locked: false, games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); }, async tipoff() { return '2099-03-16T22:40:00.000Z'; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status() { throw new Error('feed exploded'); }, // an unexpected server error for the test
};

const reports = [];
let server, base, db;
before(async () => {
  db = openDb(':memory:');
  const app = createApp({ db, tournament, webRoot: null, push: createPushService({ db, senders: [], tournament }), report: (err, ctx) => reports.push({ err, ctx }) });
  server = app.listen(0);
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

test('client error reports are accepted, bounded and forwarded with context', async () => {
  const r = await call('POST', '/api/client-errors', { body: { message: 'TypeError: x is undefined', stack: 'at render (app.js:10:5)', route: '#/boards', platform: 'native', userAgent: 'SquaresPool iOS' } });
  assert.equal(r.status, 202);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].err.name, 'ClientError');
  assert.equal(reports[0].err.message, 'TypeError: x is undefined');
  assert.match(reports[0].err.stack, /at render/);
  assert.equal(reports[0].ctx.client, true);
  assert.equal(reports[0].ctx.platform, 'native');
  assert.equal(reports[0].ctx.userId, null);

  assert.equal((await call('POST', '/api/client-errors', { body: { message: '' } })).status, 400);
  assert.equal((await call('POST', '/api/client-errors', { body: { message: 'x'.repeat(501) } })).status, 400);
  assert.equal((await call('POST', '/api/client-errors', { body: { message: 'ok', platform: 'android' } })).status, 400);
  assert.equal(reports.length, 1, 'rejected reports are not forwarded');
});

test('info-level diagnostics are accepted and forwarded with their level and detail', async () => {
  const n = reports.length;
  const r = await call('POST', '/api/client-errors', { body: { message: 'iOS app boot: locked-cancelled', detail: 'web 2026.12.21-2; restore locked-cancelled', level: 'info', platform: 'native' } });
  assert.equal(r.status, 202);
  const { err, ctx } = reports[n];
  assert.equal(err.name, 'ClientError');
  assert.equal(err.level, 'info');
  assert.equal(ctx.level, 'info');
  assert.equal(ctx.platform, 'native');
  assert.match(ctx.detail, /locked-cancelled/);
  assert.equal((await call('POST', '/api/client-errors', { body: { message: 'x', level: 'debug' } })).status, 400);
});

test('client error reports are rate limited per IP', async () => {
  let last;
  for (let i = 0; i < 12; i++) last = await call('POST', '/api/client-errors', { body: { message: `flood ${i}` } });
  assert.equal(last.status, 429);
});

test('an unexpected server error answers 500 and reaches the report hook without bodies', async () => {
  const u = (await call('POST', '/api/auth/signup', { body: { email: 'rep@example.test', password: 'correct-horse-battery-9', displayName: 'Rep', client: 'native', firstBoard: { name: 'Pool' } } })).json;
  const before = reports.length;
  const r = await call('GET', '/api/admin/feeds/ncaam', { token: u.token });
  assert.equal(r.status, 500);
  assert.deepEqual(r.json, { error: 'server', message: 'Something went wrong.' });
  const rep = reports[before];
  assert.ok(rep, 'server error was reported');
  assert.equal(rep.err.message, 'feed exploded');
  assert.deepEqual(Object.keys(rep.ctx).sort(), ['method', 'path', 'userId']);
  assert.equal(rep.ctx.userId, u.user.id);
});

test('expected HTTP errors are not reported', async () => {
  const before = reports.length;
  assert.equal((await call('GET', '/api/nope')).status, 404);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'nobody@example.test', password: 'x', client: 'native' } })).status, 401);
  assert.equal(reports.length, before);
  assert.ok(new HttpError(404, 'not_found', 'x') instanceof Error);
});
