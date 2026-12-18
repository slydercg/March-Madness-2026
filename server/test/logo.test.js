import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createDiskMedia } from '../src/services/media.js';

const tipoff = '2099-03-16T22:40:00.000Z';
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff, locked: false, games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); }, async tipoff() { return tipoff; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status() { return { status: 'ok' }; },
};
// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

let server, base, admin, boardId, dir;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'media-'));
  const app = createApp({ db: openDb(':memory:'), tournament, webRoot: null, media: createDiskMedia(dir) });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'l@example.com', password: 'correct horse battery', displayName: 'Lee', client: 'native', firstBoard: { name: 'Logo board' } } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
});
after(() => server.close());

async function call(method, path, { token, body } = {}) {
  const h = { 'X-Requested-With': 'fetch' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function uploadLogo(bytes, name = 'logo.png', type = 'image/png') {
  const form = new FormData();
  form.append('image', new Blob([bytes], { type }), name);
  const res = await fetch(`${base}/api/admin/boards/${boardId}/sponsor-logo`, { method: 'POST', headers: { 'X-Requested-With': 'fetch', Authorization: `Bearer ${admin}` }, body: form });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('a logo needs a sponsor name first, must be a real image, and then serves from /media', async () => {
  assert.equal((await uploadLogo(PNG)).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/look`, { token: admin, body: { sponsor: { name: 'Tony’s Pizza', url: null } } })).status, 200);
  assert.equal((await uploadLogo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'x.svg', 'image/svg+xml')).status, 400);
  const up = await uploadLogo(PNG);
  assert.equal(up.status, 200);
  const logo = up.json.board.sponsor.logo;
  assert.match(logo, new RegExp(`^/media/sponsor/${boardId}/[\\w-]+\\.png$`));
  const served = await fetch(base + logo);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.match(served.headers.get('cache-control'), /immutable/);
  assert.equal(Buffer.from(await served.arrayBuffer()).equals(PNG), true);
  // Participants see it too.
  const view = await call('GET', `/api/boards/${boardId}/view`, { token: admin });
  assert.equal(view.json.board.sponsor.logo, logo);
  // Path tricks and unknown keys are 404.
  assert.equal((await fetch(base + '/media/sponsor/../../etc/passwd')).status, 404);
  assert.equal((await fetch(base + '/media/sponsor/x/y.png')).status, 404);
});

test('replacing deletes the old file; removing the logo or clearing the sponsor drops it', async () => {
  const first = (await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json.board.sponsor.logo;
  const second = (await uploadLogo(PNG)).json.board.sponsor.logo;
  assert.notEqual(first, second);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(existsSync(join(dir, first.slice(7))), false);
  assert.equal(existsSync(join(dir, second.slice(7))), true);
  const removed = await call('DELETE', `/api/admin/boards/${boardId}/sponsor-logo`, { token: admin });
  assert.equal(removed.json.board.sponsor.logo, null);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(existsSync(join(dir, second.slice(7))), false);
  const third = (await uploadLogo(PNG)).json.board.sponsor.logo;
  const cleared = await call('PATCH', `/api/admin/boards/${boardId}/look`, { token: admin, body: { sponsor: null } });
  assert.equal(cleared.json.board.sponsor, null);
  assert.equal('droppedLogo' in cleared.json.board, false);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(existsSync(join(dir, third.slice(7))), false);
});
