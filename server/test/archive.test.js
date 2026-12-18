// Season archive: finished boards are flagged `past` and stay viewable through their share link.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

const tipoff = '2099-03-16T22:40:00.000Z';
let feed = { locked: false, games: [], partial: false, tipoff };
const tournament = {
  async get(ev = 'ncaam') {
    return { event: ev, season: 2027, source: 'test', rounds: {}, phases: [], stale: false, updatedAt: new Date().toISOString(), ...feed };
  },
  async forBoard(ev) { return this.get(ev); },
  async tipoff() { return feed.tipoff; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status() { return { status: 'ok' }; },
};

let db, server, base, admin, viewer, boardId, shareToken;
before(async () => {
  db = openDb(':memory:');
  const app = createApp({ db, tournament, webRoot: null });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'a@example.com', password: 'correct horse battery', displayName: 'Ann', client: 'native', firstBoard: { name: 'Boosters' } } })).json.token;
  viewer = (await call('POST', '/api/auth/signup', { body: { email: 'v@example.com', password: 'correct horse battery', displayName: 'Vic', client: 'native' } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
  shareToken = (await call('POST', `/api/admin/boards/${boardId}/share-links`, { token: admin, body: { label: 'Team' } })).json.token;
  assert.equal((await call('POST', `/api/boards/${boardId}/follow`, { token: viewer, headers: { 'X-Share-Token': shareToken } })).status, 200);
});
after(() => server.close());

async function call(method, path, { token, body, headers = {} } = {}) {
  const h = { 'X-Requested-With': 'fetch', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('a board in the current season, with games still to play, is not past', async () => {
  const mine = (await call('GET', '/api/boards', { token: admin })).json.boards;
  assert.equal(mine[0].past, false);
  const view = await call('GET', `/api/boards/${boardId}/view`, { token: admin });
  assert.equal(view.json.board.past, false);
});

test('a locked board whose games are all final is past; a partial feed never decides that', async () => {
  const post = { id: '1', round: 1, status: 'post', date: '2020-03-20T00:00:00.000Z', home: { name: 'A', score: 70 }, away: { name: 'B', score: 60 }, winScore: 70, loseScore: 60 };
  feed = { locked: true, games: [post], partial: true, tipoff: '2020-03-19T00:00:00.000Z' };
  assert.equal((await call('GET', '/api/boards', { token: admin })).json.boards[0].past, false, 'partial feed');
  feed = { ...feed, partial: false };
  const mine = (await call('GET', '/api/boards', { token: admin })).json.boards;
  assert.equal(mine[0].past, true);
  assert.equal((await call('GET', `/api/boards/${boardId}/view`, { token: admin })).json.board.past, true);
  feed = { locked: false, games: [], partial: false, tipoff };
});

test('a board from an earlier season is past for everyone, and its share link still opens it', async () => {
  db.prepare('UPDATE boards SET season = 2020 WHERE id = ?').run(boardId);
  for (const token of [admin, viewer]) {
    const mine = (await call('GET', '/api/boards', { token })).json.boards;
    assert.equal(mine.length, 1);
    assert.equal(mine[0].past, true);
    assert.equal(mine[0].season, 2020);
  }
  const shared = await call('GET', '/api/share/view', { headers: { 'X-Share-Token': shareToken } });
  assert.equal(shared.status, 200);
  assert.equal(shared.json.role, 'link');
  assert.equal(shared.json.board.past, true);
  assert.equal(shared.json.board.id, boardId);
  // Admin console lists it too, so it can still serve as a template.
  const adminList = (await call('GET', '/api/admin/boards', { token: admin })).json.boards;
  assert.equal(adminList[0].past, true);
  const copy = await call('POST', '/api/admin/boards', { token: admin, body: { name: 'Boosters 2027', templateId: boardId } });
  assert.equal(copy.status, 201, JSON.stringify(copy.json));
  assert.equal(copy.json.board.past, false);
});
