import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

const tipoff = '2099-03-16T22:40:00.000Z';
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff, locked: false, games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); }, async tipoff() { return tipoff; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status() { return { status: 'ok' }; },
};

let server, base, admin, other, srcId, src;
before(async () => {
  const app = createApp({ db: openDb(':memory:'), tournament, webRoot: null });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await call('POST', '/api/auth/signup', { body: { email: 't@example.com', password: 'correct horse battery', displayName: 'Tam', client: 'native', firstBoard: { name: 'Last year' } } })).json.token;
  other = (await call('POST', '/api/auth/signup', { body: { email: 'o@example.com', password: 'correct horse battery', displayName: 'Odd', client: 'native' } })).json.token;
  srcId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
  const grid = Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => `P${r}${c}`));
  const payouts = (await call('GET', `/api/admin/boards/${srcId}`, { token: admin })).json.board.payouts;
  payouts.rounds = Object.fromEntries(Object.entries(payouts.rounds).map(([k, v]) => [k, { ...v, amount: 7 }]));
  assert.equal((await call('PATCH', `/api/admin/boards/${srcId}`, { token: admin, body: { grid, payouts } })).status, 200);
  assert.equal((await call('POST', `/api/admin/boards/${srcId}/randomize-digits`, { token: admin, body: {} })).status, 200);
  assert.equal((await call('PATCH', `/api/admin/boards/${srcId}/look`, { token: admin, body: { teamColor: '#123456', sponsor: { name: 'Tony’s Pizza', url: 'https://tonys.example' } } })).status, 200);
  assert.equal((await call('PATCH', `/api/admin/boards/${srcId}/payments`, { token: admin, body: { squarePrice: 10, payHandles: { venmo: 'tam' }, squares: [{ r: 0, c: 0, paid: true }] } })).status, 200);
  assert.equal((await call('PATCH', `/api/admin/boards/${srcId}/settings`, { token: admin, body: { rulesText: 'Reverse pays 10%.', rulesUrl: 'https://rules.example/x', hideNames: 'drawn', claimsCloseMin: 60 } })).status, 200);
  src = (await call('GET', `/api/admin/boards/${srcId}`, { token: admin })).json.board;
});
after(() => server.close());

async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('a board made from a template copies names, payouts, look and payment setup, but not numbers or paid marks', async () => {
  const r = await call('POST', '/api/admin/boards', { token: admin, body: { name: 'This year', templateId: srcId } });
  assert.equal(r.status, 201);
  const b = (await call('GET', `/api/admin/boards/${r.json.board.id}`, { token: admin })).json.board;
  assert.equal(b.event, src.event);
  assert.deepEqual(b.grid, src.grid);
  assert.deepEqual(b.payouts, src.payouts);
  assert.equal(b.teamColor, '#123456');
  assert.deepEqual(b.sponsor, { name: 'Tony’s Pizza', url: 'https://tonys.example', logo: null }); // the logo file is not shared between boards
  assert.equal(b.squarePrice, 10);
  assert.deepEqual(b.payHandles, { venmo: 'tam' });
  assert.equal(b.winDigits, null);
  assert.equal(b.loseDigits, null);
  assert.equal(b.paid.flat().some(Boolean), false);
  // House rules and claim settings come along; the rules photo does not.
  assert.deepEqual(b.rules, { text: 'Reverse pays 10%.', url: 'https://rules.example/x', image: null });
  assert.equal(b.hideNames, 'drawn');
  assert.equal(b.claimsCloseMin, 60);
  const audit = (await call('GET', `/api/admin/boards/${b.id}`, { token: admin })).json.audit;
  assert.equal(audit.find(a => a.action === 'board.create').detail.fromName, 'Last year');
});

test('a different event keeps the names but starts from that event’s default payouts', async () => {
  const r = await call('POST', '/api/admin/boards', { token: admin, body: { name: 'Big game', event: 'superbowl', templateId: srcId } });
  assert.equal(r.status, 201);
  const b = (await call('GET', `/api/admin/boards/${r.json.board.id}`, { token: admin })).json.board;
  assert.equal(b.event, 'superbowl');
  assert.deepEqual(b.grid, src.grid);
  assert.notDeepEqual(Object.keys(b.payouts.rounds), Object.keys(src.payouts.rounds));
});

test('only your own boards can be templates, and the new name must still be free', async () => {
  const stranger = await call('POST', '/api/admin/boards', { token: other, body: { name: 'Mine', templateId: srcId } });
  assert.equal(stranger.status, 404);
  const dup = await call('POST', '/api/admin/boards', { token: admin, body: { name: 'Last year', templateId: srcId } });
  assert.equal(dup.status, 409);
});
