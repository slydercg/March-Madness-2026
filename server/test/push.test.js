import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createPushService } from '../src/services/push.js';
import { createApnsSender } from '../src/services/push-apns.js';
import { hydrate } from '../src/services/boards.js';
import { getEvent } from '../src/services/events.js';

// A finished first-round game: winner 71, loser 64 → win digit 1, lose digit 4.
const unitKey = getEvent('ncaam').payoutUnits[0].key;
const team = (name, score, winner) => ({ name, short: name, abbr: '', seed: null, logo: null, score, winner, linescores: [] });
const finished = { id: 'g1', date: '2000-03-16T22:40:00.000Z', timeValid: true, round: Number(unitKey), name: 'First Round', status: 'post', statusText: 'Final', period: 2, periodComplete: false, home: team('Duke', 71, true), away: team('Vermont', 64, false) };
let games = [];
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff: '2099-03-16T22:40:00.000Z', locked: false, games, rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); },
  async tipoff() { return '2099-03-16T22:40:00.000Z'; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status(ev) { return { event: ev, status: 'ok' }; },
};

// Fake iOS sender: records every delivery; one token is "uninstalled".
const delivered = [];
const sender = {
  platform: 'ios', enabled: true,
  async send(device, msg) {
    if (device.token.startsWith('dead')) return { ok: false, invalidToken: true, error: '410:Unregistered' };
    delivered.push({ token: device.token, ...msg });
    return { ok: true };
  },
};

let server, base, db, push, admin, follower, boardId;
const TOKEN_A = 'a'.repeat(64), TOKEN_B = 'b'.repeat(64), DEAD = 'dead' + 'c'.repeat(60);

before(async () => {
  db = openDb(':memory:');
  push = createPushService({ db, senders: [sender], tournament, log: { warn() {} } });
  server = createApp({ db, tournament, webRoot: null, push }).listen(0);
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

test('register devices: upsert per token, count per user, bad tokens refused', async () => {
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'org@example.test', password: 'correct-horse-battery-9', displayName: 'Pat Organizer', client: 'native', firstBoard: { name: 'Office Pool' } } })).json;
  follower = (await call('POST', '/api/auth/signup', { body: { email: 'fan@example.test', password: 'correct-horse-battery-9', displayName: 'Sam Fan', client: 'native' } })).json;
  assert.equal((await call('GET', '/api/push/devices', { token: admin.token })).json.devices, 0);
  assert.equal((await call('POST', '/api/push/devices', { token: admin.token, body: { token: TOKEN_A, platform: 'ios' } })).status, 201);
  assert.equal((await call('POST', '/api/push/devices', { token: admin.token, body: { token: TOKEN_A, platform: 'ios' } })).status, 201);
  assert.equal((await call('POST', '/api/push/devices', { token: follower.token, body: { token: TOKEN_B } })).status, 201);
  assert.equal((await call('POST', '/api/push/devices', { token: follower.token, body: { token: DEAD } })).status, 201);
  assert.equal((await call('POST', '/api/push/devices', { token: follower.token, body: { token: 'short' } })).status, 400);
  assert.equal((await call('POST', '/api/push/devices', { body: { token: TOKEN_A } })).status, 401);
  assert.equal((await call('GET', '/api/push/devices', { token: admin.token })).json.devices, 1);
  assert.equal((await call('GET', '/api/push/devices', { token: follower.token })).json.devices, 2);
});

test('drawing the numbers notifies admins and followers once, and drops dead devices', async () => {
  boardId = (await call('GET', '/api/boards', { token: admin.token })).json.boards[0].id;
  // The follower joins through the share link.
  const share = await call('POST', `/api/admin/boards/${boardId}/share-links`, { token: admin.token, body: {} });
  assert.equal(share.status, 201, JSON.stringify(share.json));
  const fres = await fetch(base + `/api/boards/${boardId}/follow`, { method: 'POST', headers: { 'X-Requested-With': 'fetch', Authorization: `Bearer ${follower.token}`, 'X-Share-Token': share.json.token } });
  assert.equal(fres.status, 200);

  const d = await call('POST', `/api/admin/boards/${boardId}/randomize-digits`, { token: admin.token });
  assert.equal(d.status, 200, JSON.stringify(d.json));
  await new Promise(r => setTimeout(r, 50)); // flush runs after the response
  const toAdmin = delivered.filter(x => x.token === TOKEN_A);
  const toFan = delivered.filter(x => x.token === TOKEN_B);
  assert.equal(toAdmin.length, 1);
  assert.equal(toFan.length, 1);
  assert.equal(toFan[0].title, 'Numbers are in');
  assert.match(toFan[0].body, /Office Pool/);
  assert.equal(toFan[0].url, `/#/b/${boardId}`);
  assert.ok(db.prepare('SELECT failed_at FROM push_devices WHERE token = ?').get(DEAD).failed_at, 'dead token marked failed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM push_outbox WHERE sent_at IS NULL').get().n, 0);
});

test('a finished game queues "You won" for the square holder, exactly once', async () => {
  // Put the follower's name on the square that 71–64 lands on.
  const row = db.prepare('SELECT * FROM boards WHERE id = ?').get(boardId);
  const board = hydrate(row);
  const col = board.winDigits.indexOf(1), r = board.loseDigits.indexOf(4);
  board.grid[r][col] = 'Sam Fan';
  db.prepare('UPDATE boards SET grid = ? WHERE id = ?').run(JSON.stringify(board.grid), boardId);
  const fresh = hydrate(db.prepare('SELECT * FROM boards WHERE id = ?').get(boardId));

  assert.equal(push.detectWins(fresh, []), 0);
  assert.equal(push.detectWins(fresh, [finished]), 1);
  assert.equal(push.detectWins(fresh, [finished]), 0, 'same win is not queued twice');
  const before = delivered.length;
  const out = await push.flush();
  assert.equal(out.sent, 1);
  const won = delivered.slice(before).find(x => x.token === TOKEN_B);
  assert.ok(won);
  assert.match(won.title, /You won \$\d/);
  assert.match(won.body, /71–64/);

  // The housekeeping pass finds it through the feed as well and sends nothing new.
  games = [finished];
  assert.equal(await push.detectAllWins(hydrate), 0);
  assert.equal(await push.anyLive(hydrate), false);
  games = [{ ...finished, id: 'g2', status: 'in' }];
  assert.equal(await push.anyLive(hydrate), true);
});

test('a test send reports the APNs verdict, and the status page counts devices', async () => {
  // The admin has a live device: the test alert goes out and says so.
  const ok = (await call('POST', '/api/push/test', { token: admin.token, body: {} })).json;
  assert.deepEqual(ok, { devices: 1, sent: true, error: null });
  assert.ok(delivered.some(d => d.token === TOKEN_A && d.title === 'Test notification'));
  // Nobody signed in: refused.
  assert.equal((await call('POST', '/api/push/test', { body: {} })).status, 401);
  // A user whose only device is dead gets told nothing is registered.
  const loner = (await call('POST', '/api/auth/signup', { body: { email: 'solo@example.test', password: 'correct-horse-battery-9', displayName: 'Solo', client: 'native' } })).json;
  assert.deepEqual((await call('POST', '/api/push/test', { token: loner.token, body: {} })).json, { devices: 0, sent: false, error: 'no_devices' });
  // Aggregate health on the public status page: counts and last error, never a token.
  const st = push.stats();
  assert.ok(st.devices >= 2 && st.failedDevices >= 1 && st.lastSentAt);
  const comp = (await call('GET', '/api/status')).json.components.find(c => c.id === 'push');
  assert.equal(comp.status, 'ok');
  assert.match(comp.detail, /devices registered/);
  assert.doesNotMatch(comp.detail, /aaaa|dead/);
});

test('unregister removes the device; APNs sender is off without keys', async () => {
  assert.equal((await call('DELETE', '/api/push/devices', { token: admin.token, body: { token: TOKEN_A } })).status, 200);
  assert.equal((await call('GET', '/api/push/devices', { token: admin.token })).json.devices, 0);
  const apns = createApnsSender({ apns: { teamId: null, keyId: null, privateKey: null, bundleId: 'x', sandbox: false } });
  assert.equal(apns.enabled, false);
  assert.deepEqual(await apns.send({ token: TOKEN_A }, { title: 't', body: 'b' }), { ok: false, error: 'apns_not_configured' });
});

test('APNs sender signs an ES256 provider token and reads Apple\'s answer', async () => {
  const { privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  const pem = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----`;
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    if (url.includes('/3/device/bad')) return new Response(JSON.stringify({ reason: 'BadDeviceToken' }), { status: 400 });
    return new Response(null, { status: 200 });
  };
  const apns = createApnsSender({ apns: { teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: pem, bundleId: 'com.playsquarespool.app', sandbox: true }, fetchImpl });
  assert.equal(apns.enabled, true);
  assert.deepEqual(await apns.send({ token: 'good' }, { title: 'You won $50!', body: 'b', url: '/#/b/1', collapseId: 'won:1' }), { ok: true });
  const r = await apns.send({ token: 'bad' }, { title: 't', body: 'b' });
  assert.equal(r.ok, false);
  assert.equal(r.invalidToken, true);
  assert.equal(seen[0].url, 'https://api.sandbox.push.apple.com/3/device/good');
  const h = seen[0].init.headers;
  assert.equal(h['apns-topic'], 'com.playsquarespool.app');
  assert.equal(h['apns-push-type'], 'alert');
  assert.equal(h['apns-collapse-id'], 'won:1');
  const [hdr, claims, sig] = h.authorization.replace(/^bearer /, '').split('.');
  assert.deepEqual(JSON.parse(Buffer.from(hdr, 'base64url')), { alg: 'ES256', kid: 'KEY1234567' });
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).iss, 'TEAM123456');
  assert.equal(Buffer.from(sig, 'base64url').length, 64, 'raw r||s signature');
  assert.equal(seen[1].init.headers.authorization, h.authorization, 'provider token is reused');
  const payload = JSON.parse(seen[0].init.body);
  assert.equal(payload.aps.alert.title, 'You won $50!');
  assert.equal(payload.url, '/#/b/1');
});
