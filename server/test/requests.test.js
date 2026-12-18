// Square requests: people on the share link ask for squares; the admin places or declines them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createPushService } from '../src/services/push.js';

const tipoff = '2099-03-16T22:40:00.000Z';
let feed = { locked: false, tipoff };
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString(), ...feed }; },
  async forBoard(ev) { return this.get(ev); }, async tipoff() { return feed.tipoff; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status() { return { status: 'ok' }; },
};

let db, server, base, admin, viewer, boardId, shareToken, push;
before(async () => {
  db = openDb(':memory:');
  push = createPushService({ db, senders: [{ enabled: true, platform: 'ios', async send() { return { ok: true }; } }], tournament, log: { warn() {} } });
  server = createApp({ db, tournament, webRoot: null, push }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'a@example.com', password: 'correct horse battery', displayName: 'Ann', client: 'native', firstBoard: { name: 'Boosters' } } })).json.token;
  viewer = (await call('POST', '/api/auth/signup', { body: { email: 'v@example.com', password: 'correct horse battery', displayName: 'Vic', client: 'native' } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
  shareToken = (await call('POST', `/api/admin/boards/${boardId}/share-links`, { token: admin, body: { label: 'Team' } })).json.token;
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { squarePrice: 10, payHandles: { venmo: 'ann' } } })).status, 200);
  // Register a device for the admin so a request queues a push.
  assert.equal((await call('POST', '/api/push/devices', { token: admin, body: { token: 'a'.repeat(64), platform: 'ios' } })).status, 201);
});
after(() => server.close());

async function call(method, path, { token, body, headers = {} } = {}) {
  const h = { 'X-Requested-With': 'fetch', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const share = { 'X-Share-Token': () => shareToken };
const viaLink = (body) => call('POST', `/api/boards/${boardId}/requests`, { headers: { 'X-Share-Token': shareToken }, body });

test('a share-link visitor can ask for squares without signing in; the reply says what to pay and where', async () => {
  const r = await viaLink({ name: '  Pat   R. ', count: 3, contact: '555-0100', note: 'Go team' });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.request.name, 'Pat R.');
  assert.equal(r.json.request.count, 3);
  assert.equal(r.json.amount, 30);
  assert.deepEqual(r.json.pay, { squarePrice: 10, payHandles: { venmo: 'ann' } });
  assert.equal(r.json.open, 97);
  // The admin was told.
  const queued = db.prepare("SELECT title, body FROM push_outbox WHERE kind = 'request'").all();
  assert.equal(queued.length, 1);
  assert.match(queued[0].body, /Pat R\. wants 3 squares on Boosters/);
});

test('bad requests: no token, too many squares, junk fields', async () => {
  assert.equal((await call('POST', `/api/boards/${boardId}/requests`, { body: { name: 'Nobody', count: 1 } })).status, 404);
  assert.equal((await call('POST', `/api/boards/${boardId}/requests`, { headers: { 'X-Share-Token': 'x'.repeat(40) }, body: { name: 'Nobody', count: 1 } })).status, 404);
  const tooMany = await viaLink({ name: 'Greedy', count: 25 });
  assert.equal(tooMany.status, 201); // 25 is the per-request cap and 97 are open
  assert.equal((await viaLink({ name: 'Greedier', count: 26 })).status, 400);
  assert.equal((await viaLink({ name: 'X', count: 1 })).status, 400);
  assert.equal((await viaLink({ name: 'Fine', count: 1, extra: true })).status, 400);
});

test('a signed-in follower can ask too, and the admin sees every pending request on the board', async () => {
  assert.equal((await call('POST', `/api/boards/${boardId}/follow`, { token: viewer, headers: { 'X-Share-Token': shareToken } })).status, 200);
  assert.equal((await call('POST', `/api/boards/${boardId}/requests`, { token: viewer, body: { name: 'Vic', count: 2 } })).status, 201);
  const b = (await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json;
  assert.deepEqual(b.requests.pending.map(x => [x.name, x.count, x.status]), [['Pat R.', 3, 'pending'], ['Greedy', 25, 'pending'], ['Vic', 2, 'pending']]);
  assert.equal(b.requests.pending[0].contact, '555-0100');
  assert.equal(b.requests.pending[0].note, 'Go team');
  // Viewers never see requests.
  const view = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': shareToken } })).json;
  assert.equal(view.requests, undefined);
});

test('placing a request writes the name onto the next open squares, optionally paid; declining just closes it', async () => {
  const pending = (await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json.requests.pending;
  const pat = pending.find(x => x.name === 'Pat R.');
  const placed = await call('POST', `/api/admin/boards/${boardId}/requests/${pat.id}/place`, { token: admin, body: { paid: true } });
  assert.equal(placed.status, 200, JSON.stringify(placed.json));
  assert.deepEqual(placed.json.request.cells, [{ r: 0, c: 0 }, { r: 0, c: 1 }, { r: 0, c: 2 }]);
  assert.deepEqual(placed.json.board.grid[0].slice(0, 4), ['Pat R.', 'Pat R.', 'Pat R.', '']);
  assert.deepEqual(placed.json.board.paid[0].slice(0, 4), [true, true, true, false]);
  assert.equal(placed.json.payments.collected, 30);
  assert.equal(placed.json.requests.pending.length, 2);
  assert.equal(placed.json.requests.recent[0].status, 'placed');
  // Placing again is refused; the next request lands after Pat's squares, unpaid.
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/requests/${pat.id}/place`, { token: admin, body: {} })).status, 400);
  const vic = pending.find(x => x.name === 'Vic');
  const placed2 = await call('POST', `/api/admin/boards/${boardId}/requests/${vic.id}/place`, { token: admin, body: { name: 'Vic T.' } });
  assert.deepEqual(placed2.json.board.grid[0].slice(3, 5), ['Vic T.', 'Vic T.']);
  assert.equal(placed2.json.board.paid[0][3], false);
  const greedy = pending.find(x => x.name === 'Greedy');
  const declined = await call('POST', `/api/admin/boards/${boardId}/requests/${greedy.id}/decline`, { token: admin });
  assert.equal(declined.status, 200);
  assert.equal(declined.json.request.status, 'declined');
  assert.equal(declined.json.requests.pending.length, 0);
  // Someone who isn't an admin gets the same 404 as a missing board (no existence oracle).
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/requests/${greedy.id}/decline`, { token: viewer })).status, 404);
  const audit = (await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json.audit.map(a => a.action);
  assert.ok(audit.includes('request.placed') && audit.includes('request.declined') && audit.includes('request.create'));
});

test('a locked board takes no more requests, and a full board says so', async () => {
  feed = { locked: true, tipoff: '2000-01-01T00:00:00.000Z' };
  assert.equal((await viaLink({ name: 'Late', count: 1 })).status, 423);
  feed = { locked: false, tipoff };
  const full = Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => `P${r}${c}`));
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token: admin, body: { grid: full } })).status, 200);
  const r = await viaLink({ name: 'Late', count: 1 });
  assert.equal(r.status, 400);
  assert.match(r.json.error?.message || JSON.stringify(r.json), /full/i);
});
