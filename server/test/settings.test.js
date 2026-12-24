// House rules, name hiding and the square-request cut-off (docs/API.md "Settings").
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { fileURLToPath } from 'node:url';
import { eventDef } from '../src/services/events.js';

let tipoff = '2099-03-16T22:40:00.000Z';
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'espn', tipoff, locked: Date.now() >= Date.parse(tipoff), games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); },
  async tipoff() { return tipoff; },
  async describe(ev, season) { return eventDef(ev, season); },
  async status(ev) { return { event: ev, status: 'ok', gamesFound: 0, tipoff }; },
};

let server, base;
before(async () => {
  server = createApp({ db: openDb(':memory:'), tournament, webRoot: fileURLToPath(new URL('../../web', import.meta.url)) }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, path, { token, body, headers = {} } = {}) {
  const h = { 'X-Requested-With': 'fetch', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

let admin, boardId, share;
const grid = () => Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => (r < 2 ? `Name ${r}${c}` : '')));

test('setup: a board with names and a share link', async () => {
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'org@example.com', password: 'correct horse battery', displayName: 'Org', client: 'native', firstBoard: { name: 'Rules Board' } } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token: admin, body: { grid: grid() } })).status, 200);
  share = (await call('POST', `/api/admin/boards/${boardId}/share-links`, { token: admin, body: { label: 't' } })).json.token;
});

test('settings validate; rules and claim settings reach the view and the activity log', async () => {
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: {} })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { hideNames: 'always' } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { claimsCloseMin: -5 } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { rulesUrl: 'not a url' } })).status, 400);
  const r = await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: {
    rulesText: 'Pay by Friday.\r\n\r\nUnpaid squares are released.  ', rulesUrl: 'example.com/rules', claimsCloseMin: 120, hideNames: 'drawn' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.board.rules.text, 'Pay by Friday.\n\nUnpaid squares are released.');
  assert.equal(r.json.board.rules.url, 'https://example.com/rules');
  assert.equal(r.json.board.claimsCloseMin, 120);
  assert.equal(r.json.board.hideNames, 'drawn');
  const v = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.equal(v.board.rules.text, 'Pay by Friday.\n\nUnpaid squares are released.');
  assert.equal(v.board.claimsCloseAt, new Date(Date.parse(tipoff) - 120 * 60e3).toISOString());
  assert.equal(v.board.claimsOpen, true);
  assert.ok(v.activity.some(a => a.text === 'The organizer updated the house rules'));
  assert.ok(v.activity.some(a => /names hidden until the draw; square requests close 2 hours before kickoff/.test(a.text)));
});

test('hide names: share links and followers see taken squares but no names until the draw; admins see all', async () => {
  const v = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.equal(v.board.namesHidden, true);
  assert.ok(v.board.grid.flat().every(n => n === ''));
  assert.equal(v.board.taken.flat().filter(Boolean).length, 20);
  assert.ok(!JSON.stringify(v).includes('Name 00'), 'no name leaks anywhere in the view');
  const a = (await call('GET', `/api/boards/${boardId}/view`, { token: admin })).json;
  assert.equal(a.board.namesHidden, false);
  assert.equal(a.board.grid[0][0], 'Name 00');
  // Drawing the numbers reveals them.
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/randomize-digits`, { token: admin })).status, 200);
  const after = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.equal(after.board.namesHidden, false);
  assert.equal(after.board.grid[0][0], 'Name 00');
  assert.equal(after.board.taken, undefined);
});

test('square requests stop at the cut-off, before the board locks', async () => {
  const ok = await call('POST', `/api/boards/${boardId}/requests`, { headers: { 'X-Share-Token': share }, body: { name: 'Pat', count: 1 } });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  tipoff = new Date(Date.now() + 60 * 60e3).toISOString(); // kickoff in an hour: inside the 2-hour cut-off
  const v = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.equal(v.board.locked, false);
  assert.equal(v.board.claimsOpen, false);
  const late = await call('POST', `/api/boards/${boardId}/requests`, { headers: { 'X-Share-Token': share }, body: { name: 'Pat', count: 1 } });
  assert.equal(late.status, 423);
  assert.match(late.json.error.message || late.json.message || JSON.stringify(late.json), /closed square requests/);
  // Admins can still edit until kickoff.
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token: admin, body: { name: 'Still Editable' } })).status, 200);
  tipoff = '2099-03-16T22:40:00.000Z';
});

test('hide until kickoff: names stay hidden after the draw until the board locks', async () => {
  await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { hideNames: 'lock' } });
  assert.equal((await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json.board.namesHidden, true);
  tipoff = new Date(Date.now() - 1000).toISOString();
  const v = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.equal(v.board.locked, true);
  assert.equal(v.board.namesHidden, false);
  tipoff = '2099-03-16T22:40:00.000Z';
});
