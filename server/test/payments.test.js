import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { paymentSummary, paymentFor } from '../src/services/payments.js';

let tipoff = '2099-03-16T22:40:00.000Z';
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff, locked: Date.now() >= Date.parse(tipoff), games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); }, async tipoff() { return tipoff; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status() { return { status: 'ok' }; },
};

let server, base, admin, viewer, boardId;
before(async () => {
  const app = createApp({ db: openDb(':memory:'), tournament, webRoot: null });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const a = await call('POST', '/api/auth/signup', { body: { email: 'pay@example.com', password: 'correct horse battery', displayName: 'Pat', client: 'native', firstBoard: { name: 'Pay board' } } });
  admin = a.json.token;
  const v = await call('POST', '/api/auth/signup', { body: { email: 'v@example.com', password: 'correct horse battery', displayName: 'Vic', client: 'native' } });
  viewer = v.json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
  const grid = Array.from({ length: 10 }, () => Array(10).fill(''));
  grid[0][0] = 'Sam'; grid[0][1] = 'Sam'; grid[0][2] = 'Sam'; grid[1][0] = 'Alex';
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token: admin, body: { grid } })).status, 200);
});
after(() => server.close());

async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('price and handles are saved; handles lose their @ and empty ones drop out', async () => {
  const r = await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { squarePrice: 20, payHandles: { venmo: '@pat-pays', cashapp: '', zelle: null } } });
  assert.equal(r.status, 200);
  assert.equal(r.json.board.squarePrice, 20);
  assert.deepEqual(r.json.board.payHandles, { venmo: 'pat-pays' });
  assert.equal(r.json.payments.sold, 4);
  assert.equal(r.json.payments.outstanding, 80);
  assert.deepEqual(r.json.payments.people.map(p => [p.name, p.squares, p.owed]), [['Sam', 3, 60], ['Alex', 1, 20]]);
});

test('squares can be ticked off one at a time or as a whole grid; the summary follows', async () => {
  const one = await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { squares: [{ r: 0, c: 0, paid: true }, { r: 1, c: 0, paid: true }] } });
  assert.equal(one.status, 200);
  assert.equal(one.json.board.paid[0][0], true);
  assert.equal(one.json.board.paid[0][1], false);
  assert.equal(one.json.payments.paid, 2);
  assert.equal(one.json.payments.collected, 40);
  const sam = one.json.payments.people.find(p => p.name === 'Sam');
  assert.deepEqual([sam.paid, sam.owed], [1, 40]);
  // Alex is settled and sorts after Sam, who still owes.
  assert.equal(one.json.payments.people[1].name, 'Alex');
  assert.equal(one.json.payments.people[1].owed, 0);

  const all = Array.from({ length: 10 }, () => Array(10).fill(true));
  const grid = await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { paid: all } });
  assert.equal(grid.json.payments.unpaid, 0);
  assert.equal(grid.json.payments.outstanding, 0);
  // Paid flags on empty squares are stored but never counted.
  assert.equal(grid.json.payments.paid, 4);
});

test('the price locks once a sold square is marked paid; handles still save', async () => {
  const r = await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { squarePrice: 25 } });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'price_locked');
  const same = await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { squarePrice: 20, payHandles: { zelle: '555-0100' } } });
  assert.equal(same.status, 200, 'sending the unchanged price alongside handles is fine');
  assert.equal(same.json.priceLocked, true);
  assert.equal(same.json.board.payHandles.zelle, '555-0100');
  const back = await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { payHandles: { venmo: 'pat-pays' } } });
  assert.equal(back.status, 200);
});

test('reminders: names on the board get a timestamp, others are ignored, and the summary carries it', async () => {
  const r = await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { remind: ['Sam', 'Nobody Here'] } });
  assert.equal(r.status, 200);
  const sam = r.json.payments.people.find(p => p.name === 'Sam');
  assert.ok(sam.remindedAt && !Number.isNaN(Date.parse(sam.remindedAt)));
  assert.equal(r.json.payments.people.find(p => p.name === 'Alex').remindedAt, null);
  assert.deepEqual(Object.keys(r.json.board.reminders), ['Sam']);
  // Participants never see who was reminded.
  const link = await call('POST', `/api/admin/boards/${boardId}/share-links`, { token: admin, body: {} });
  const view = await (await fetch(`${base}/api/share/view`, { headers: { 'X-Share-Token': link.json.token } })).json();
  assert.equal(view.board.reminders, undefined);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { remind: [] } })).status, 400);
});

test('participants see price, handles and paid flags; viewer and nobody can edit', async () => {
  const link = await call('POST', `/api/admin/boards/${boardId}/share-links`, { token: admin, body: {} });
  const res = await fetch(`${base}/api/share/view`, { headers: { 'X-Share-Token': link.json.token } });
  const view = await res.json();
  assert.equal(view.board.squarePrice, 20);
  assert.deepEqual(view.board.payHandles, { venmo: 'pat-pays' });
  assert.equal(view.board.paid[0][0], true);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: viewer, body: { squarePrice: 1 } })).status, 404);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/payments`, { body: { squarePrice: 1 } })).status, 401);
});

test('validation: price range, unknown keys, bad coordinates', async () => {
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { squarePrice: -5 } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { squarePrice: 10001 } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { payHandles: { stripe: 'x' } } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { squares: [{ r: 10, c: 0, paid: true }] } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: {} })).status, 400);
});

test('payments stay editable after the board locks, and the admin view carries the summary', async () => {
  tipoff = '2000-01-01T00:00:00.000Z';
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token: admin, body: { name: 'Renamed' } })).status, 423);
  const r = await call('PATCH', `/api/admin/boards/${boardId}/payments`, { token: admin, body: { squares: [{ r: 0, c: 1, paid: false }] } });
  assert.equal(r.status, 200);
  assert.equal(r.json.payments.unpaid, 1);
  const full = await call('GET', `/api/admin/boards/${boardId}`, { token: admin });
  assert.equal(full.json.payments.outstanding, 20);
  assert.ok(full.json.audit.some(a => a.action === 'board.payments'));
  tipoff = '2099-03-16T22:40:00.000Z';
});

test('summary helpers: per-person view never leaks other balances', () => {
  const board = { squarePrice: 5, payHandles: null, grid: [['Ann', 'Bo', ''], ['Ann', '', '']], paid: [[true, false, false], [false, false, false]] };
  const s = paymentSummary(board);
  assert.deepEqual([s.sold, s.paid, s.collected, s.outstanding], [3, 1, 5, 10]);
  assert.deepEqual(paymentFor(board, 'ann'), { squares: 2, paid: 1, owed: 5 });
  assert.equal(paymentFor(board, 'Nobody'), null);
});
