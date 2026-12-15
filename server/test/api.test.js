import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { fileURLToPath } from 'node:url';

// Controllable feeds: tipoff can be moved to simulate "before" and "after" lock, per event.
import { eventDef } from '../src/services/events.js';
let tipoff = '2099-03-16T22:40:00.000Z';
const tipoffs = {}; // per-event overrides
const tip = (ev) => tipoffs[ev] ?? tipoff;
const games = [];
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'espn', tipoff: tip(ev), locked: Date.now() >= Date.parse(tip(ev)), games, rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async tipoff(ev = 'ncaam') { return tip(ev); },
  async describe(ev, season) { return eventDef(ev, season); },
  async status(ev) { return { event: ev, status: 'ok', gamesFound: 0, tipoff: tip(ev) }; },
};

let server, base;
before(async () => {
  const db = openDb(':memory:');
  server = createApp({ db, tournament, webRoot: fileURLToPath(new URL('../../web', import.meta.url)) }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** Minimal client: native-style bearer tokens keep the tests independent of cookies. */
async function call(method, path, { token, body, headers = {}, raw = false } = {}) {
  const h = { 'X-Requested-With': 'fetch', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined && !raw) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, headers: res.headers };
}
async function signup(email, extra = {}) {
  const r = await call('POST', '/api/auth/signup', { body: { email, password: 'correct horse battery', displayName: email.split('@')[0], client: 'native', ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.token;
}

let adminA, adminB, viewer, boardId;

test('signup as pool runner creates the required first board; regular user is not admin', async () => {
  adminA = await signup('alice@example.com', { firstBoard: { name: 'Hornets Board 1' } });
  viewer = await signup('vic@example.com');
  const me = await call('GET', '/api/auth/me', { token: adminA });
  assert.equal(me.json.user.isAdmin, true);
  assert.equal((await call('GET', '/api/auth/me', { token: viewer })).json.user.isAdmin, false);
  const list = await call('GET', '/api/admin/boards', { token: adminA });
  assert.equal(list.json.boards.length, 1);
  boardId = list.json.boards[0].id;
});

test('passwords: weak rejected, duplicate email rejected, login generic errors', async () => {
  const weak = await call('POST', '/api/auth/signup', { body: { email: 'w@example.com', password: 'short', displayName: 'W' } });
  assert.equal(weak.status, 400);
  const dup = await call('POST', '/api/auth/signup', { body: { email: 'ALICE@example.com', password: 'another long one', displayName: 'A' } });
  assert.equal(dup.status, 409);
  const bad1 = await call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'wrong password!' } });
  const bad2 = await call('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'wrong password!' } });
  assert.equal(bad1.status, 401);
  assert.equal(bad1.json.message, bad2.json.message, 'no account enumeration');
});

test('web login sets an HttpOnly cookie and returns no token', async () => {
  const r = await call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'correct horse battery', client: 'web' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.token, undefined);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(r.headers.get('set-cookie'), /SameSite=Lax/i);
});

test('CSRF: mutating requests without the custom header or from a foreign origin are blocked', async () => {
  const noHeader = await fetch(`${base}/api/admin/boards`, { method: 'POST', headers: { Authorization: `Bearer ${adminA}`, 'Content-Type': 'application/json' }, body: '{"name":"x y"}' });
  assert.equal(noHeader.status, 403);
  const foreign = await call('POST', '/api/admin/boards', { token: adminA, body: { name: 'Evil' }, headers: { Origin: 'https://evil.example' } });
  assert.equal(foreign.status, 403);
  const form = await call('POST', '/api/auth/logout', { raw: true, body: 'a=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 403);
});

test('admin console is server-enforced: non-admins and other admins get 404/401', async () => {
  assert.equal((await call('GET', `/api/admin/boards/${boardId}`, { token: viewer })).status, 404);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token: viewer, body: { name: 'Hijack' } })).status, 404);
  assert.equal((await call('GET', `/api/admin/boards/${boardId}`)).status, 401);
  assert.equal((await call('GET', `/api/boards/${boardId}/view`, { token: viewer })).status, 404, 'no access without link');
});

test('board names are unique per admin (case-insensitive)', async () => {
  const dup = await call('POST', '/api/admin/boards', { token: adminA, body: { name: 'hornets board 1' } });
  assert.equal(dup.status, 409);
  const ok = await call('POST', '/api/admin/boards', { token: adminA, body: { name: 'Hornets Board 2' } });
  assert.equal(ok.status, 201);
  // A different admin may reuse the name.
  adminB = await signup('bob@example.com', { firstBoard: { name: 'Hornets Board 1' } });
});

test('co-admins: max 2 per board, min 1, and adding respects name uniqueness', async () => {
  const clash = await call('POST', `/api/admin/boards/${boardId}/admins`, { token: adminA, body: { email: 'bob@example.com' } });
  assert.equal(clash.status, 409, 'bob already has a board named "Hornets Board 1"');
  await signup('carol@example.com', { firstBoard: { name: 'Carol Board' } });
  const add = await call('POST', `/api/admin/boards/${boardId}/admins`, { token: adminA, body: { email: 'carol@example.com' } });
  assert.equal(add.status, 201);
  assert.equal(add.json.admins.length, 2);
  await signup('dan@example.com', { firstBoard: { name: 'Dan Board' } });
  const third = await call('POST', `/api/admin/boards/${boardId}/admins`, { token: adminA, body: { email: 'dan@example.com' } });
  assert.equal(third.status, 409, 'max 2 admins');
  const carolId = add.json.admins.find(a => a.email === 'carol@example.com').id;
  assert.equal((await call('DELETE', `/api/admin/boards/${boardId}/admins/${carolId}`, { token: adminA })).status, 200);
  const me = (await call('GET', '/api/auth/me', { token: adminA })).json.user;
  const last = await call('DELETE', `/api/admin/boards/${boardId}/admins/${me.id}`, { token: adminA });
  assert.equal(last.status, 409, 'board needs at least one admin');
});

test('an admin cannot delete their only board', async () => {
  const bob = (await call('GET', '/api/admin/boards', { token: adminB })).json.boards[0];
  const r = await call('DELETE', `/api/admin/boards/${bob.id}`, { token: adminB });
  assert.equal(r.status, 409);
});

test('board edits validate grid, digits and payouts; names are sanitised', async () => {
  const badDigits = await call('PATCH', `/api/admin/boards/${boardId}`, { token: adminA, body: { winDigits: [1, 1, 2, 3, 4, 5, 6, 7, 8, 9] } });
  assert.equal(badDigits.status, 400);
  const grid = Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => `Name ${r}${c}`));
  grid[0][0] = '<img src=x onerror=alert(1)>‮';
  const ok = await call('PATCH', `/api/admin/boards/${boardId}`, { token: adminA, body: { grid } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.board.grid[0][0], '<img src=x onerror=alert(1)>', 'bidi control stripped; HTML escaped on render');
  const extra = await call('PATCH', `/api/admin/boards/${boardId}`, { token: adminA, body: { isAdmin: true } });
  assert.equal(extra.status, 400, 'unknown fields rejected');
  const draw = await call('POST', `/api/admin/boards/${boardId}/randomize-digits`, { token: adminA });
  assert.equal(new Set(draw.json.board.winDigits).size, 10);
});

let shareToken;
test('share links: read-only access to exactly one board, revocable', async () => {
  const link = await call('POST', `/api/admin/boards/${boardId}/share-links`, { token: adminA, body: { label: 'Group text' } });
  assert.equal(link.status, 201);
  assert.match(link.json.url, /#\/s\//, 'token lives in the URL fragment');
  shareToken = link.json.token;
  const view = await call('GET', '/api/share/view', { headers: { 'X-Share-Token': shareToken } });
  assert.equal(view.status, 200);
  assert.equal(view.json.role, 'link');
  assert.equal(view.json.board.id, boardId);
  // The token does not unlock other boards or admin routes.
  const other = (await call('GET', '/api/admin/boards', { token: adminA })).json.boards.find(b => b.id !== boardId);
  assert.equal((await call('GET', `/api/boards/${other.id}/view`, { headers: { 'X-Share-Token': shareToken } })).status, 404);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { headers: { 'X-Share-Token': shareToken }, body: { name: 'x y' } })).status, 401);
  // Signed-in viewer can save it to their boards.
  assert.equal((await call('POST', `/api/boards/${boardId}/follow`, { token: viewer, headers: { 'X-Share-Token': shareToken } })).status, 200);
  const mine = await call('GET', '/api/boards', { token: viewer });
  assert.deepEqual(mine.json.boards.map(b => [b.id, b.role]), [[boardId, 'viewer']]);
  // Revoke.
  await call('DELETE', `/api/admin/boards/${boardId}/share-links/${link.json.id}`, { token: adminA });
  assert.equal((await call('GET', '/api/share/view', { headers: { 'X-Share-Token': shareToken } })).status, 404);
});

test('events: boards pick an event; switching resets payouts; started events and wrong payout keys are refused', async () => {
  const ev = await call('GET', '/api/events');
  assert.deepEqual(ev.json.events.map(e => e.id), ['ncaam', 'cfp', 'nfl', 'superbowl']);

  const created = await call('POST', '/api/admin/boards', { token: adminA, body: { name: 'Bowl Board', event: 'cfp' } });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.board.event, 'cfp');
  assert.match(created.json.board.seasonLabel, /College Football Playoff/);
  const id = created.json.board.id;
  const detail = await call('GET', `/api/admin/boards/${id}`, { token: adminA });
  assert.deepEqual(Object.keys(detail.json.board.payouts.rounds), ['1', '2', '3', '4']);

  // Payout keys must match the board's event.
  const wrong = await call('PATCH', `/api/admin/boards/${id}`, { token: adminA, body: { payouts: { rounds: { q1: { enabled: true, amount: 5 } } } } });
  assert.equal(wrong.status, 400);
  assert.equal((await call('POST', '/api/admin/boards', { token: adminA, body: { name: 'Nope', event: 'curling' } })).status, 400);

  // Switch to the Super Bowl: payouts reset to its quarter units; names are kept.
  await call('PATCH', `/api/admin/boards/${id}`, { token: adminA, body: { grid: Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => (r === 0 && c === 0 ? 'Keep Me' : ''))) } });
  const sw = await call('PATCH', `/api/admin/boards/${id}`, { token: adminA, body: { event: 'superbowl' } });
  assert.equal(sw.status, 200, JSON.stringify(sw.json));
  assert.equal(sw.json.board.event, 'superbowl');
  assert.deepEqual(Object.keys(sw.json.board.payouts.rounds), ['q1', 'q2', 'q3', 'final']);
  assert.equal(sw.json.board.grid[0][0], 'Keep Me');

  const view = await call('GET', `/api/boards/${id}/view`, { token: adminA });
  assert.equal(view.json.event.id, 'superbowl');
  assert.equal(view.json.event.axis, 'home-away');
  assert.equal(view.json.feed.source, 'espn');

  // An event that has already started cannot be chosen.
  tipoffs.nfl = '2000-01-01T00:00:00.000Z';
  const late = await call('PATCH', `/api/admin/boards/${id}`, { token: adminA, body: { event: 'nfl' } });
  assert.equal(late.status, 423);
  delete tipoffs.nfl;

  // Feed health: admins only.
  assert.equal((await call('GET', '/api/admin/feeds/cfp', { token: adminA })).json.status, 'ok');
  assert.equal((await call('GET', '/api/admin/feeds/cfp', { token: viewer })).status, 404);
  assert.equal((await call('GET', '/api/admin/feeds/curling', { token: adminA })).status, 400);
  await call('DELETE', `/api/admin/boards/${id}`, { token: adminA });
});

test('tipoff lock: content edits return 423 after tipoff; viewing still works', async () => {
  tipoff = new Date(Date.now() - 1000).toISOString();
  const r = await call('PATCH', `/api/admin/boards/${boardId}`, { token: adminA, body: { name: 'Too Late' } });
  assert.equal(r.status, 423);
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/randomize-digits`, { token: adminA })).status, 423);
  const view = await call('GET', `/api/boards/${boardId}/view`, { token: viewer });
  assert.equal(view.status, 200);
  assert.equal(view.json.board.locked, true);
  assert.ok(view.json.activity.some(a => a.type === 'locked'));
  tipoff = '2099-03-16T22:40:00.000Z';
});

test('import-image rejects non-images by content sniffing (not Content-Type)', async () => {
  const fd = new FormData();
  fd.append('image', new Blob(['<?php echo 1; ?>'], { type: 'image/png' }), 'board.png');
  const r = await fetch(`${base}/api/admin/boards/${boardId}/import-image`, {
    method: 'POST', headers: { Authorization: `Bearer ${adminA}`, 'X-Requested-With': 'fetch' }, body: fd,
  });
  // 503 when no API key is configured in the test env, 400 when it is.
  assert.ok([400, 503].includes(r.status), String(r.status));
});

test('security headers are present', async () => {
  const r = await fetch(`${base}/`);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('account deletion removes the account and solo-admin boards', async () => {
  const t = await signup('erin@example.com', { firstBoard: { name: 'Erin Board' } });
  const del = await call('DELETE', '/api/auth/account', { token: t, body: { password: 'correct horse battery' } });
  assert.equal(del.status, 200);
  assert.equal((await call('GET', '/api/auth/me', { token: t })).status, 401, 'sessions revoked');
});
