// Live Activity push tokens (docs/LIVE_ACTIVITY.md): anyone who can see the board may hand one in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

let app, server, base, db;
before(async () => {
  db = openDb(':memory:');
  app = createApp({ db, webRoot: null });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
async function call(method, path, { token, share, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (share) h['X-Share-Token'] = share;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const TOKEN = 'a'.repeat(64);

test('a board viewer registers and removes a Live Activity token; strangers see no board', async () => {
  const me = (await call('POST', '/api/auth/signup', { body: { email: 'live@example.com', password: 'correct horse battery', displayName: 'Live', client: 'native', firstBoard: { name: 'Live board' } } })).json;
  const board = (await call('GET', '/api/admin/boards', { token: me.token })).json.boards[0];
  const share = (await call('POST', `/api/admin/boards/${board.id}/share-links`, { token: me.token, body: { label: 'Team' } })).json.token;

  // Nobody: 404, never an existence oracle.
  assert.equal((await call('POST', `/api/boards/${board.id}/live-activities`, { body: { token: TOKEN } })).status, 404);
  // Admin by session.
  assert.equal((await call('POST', `/api/boards/${board.id}/live-activities`, { token: me.token, body: { token: TOKEN, name: 'Pat R.' } })).status, 201);
  // Share link holder.
  assert.equal((await call('POST', `/api/boards/${board.id}/live-activities`, { share, body: { token: 'B'.repeat(64) } })).status, 201);
  // Bad token shape.
  assert.equal((await call('POST', `/api/boards/${board.id}/live-activities`, { token: me.token, body: { token: 'short' } })).status, 400);
  assert.equal((await call('POST', `/api/boards/${board.id}/live-activities`, { token: me.token, body: { token: 'z'.repeat(64) } })).status, 400);

  const rows = app.locals.push.liveActivitiesOf(board.id);
  assert.equal(rows.length, 2);
  assert.ok(rows.some(r => r.token === 'b'.repeat(64)), 'hex tokens are stored lower-case');
  assert.equal(rows.find(r => r.token === TOKEN).name, 'Pat R.');

  assert.equal((await call('DELETE', `/api/boards/${board.id}/live-activities`, { body: { token: TOKEN } })).status, 200);
  assert.equal(app.locals.push.liveActivitiesOf(board.id).length, 1);

  // Housekeeping drops activities not seen for a day (the system ends them long before that).
  db.prepare("UPDATE live_activities SET last_seen_at = datetime('now', '-2 days')").run();
  assert.equal(app.locals.push.purgeLiveActivities(), 1);
});
