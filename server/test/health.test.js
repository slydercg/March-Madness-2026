import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';

const feed = { ncaam: 'ok', nfl: 'degraded' };
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'test', tipoff: '2099-03-16T22:40:00.000Z', locked: false, games: [], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); },
  async tipoff() { return '2099-03-16T22:40:00.000Z'; },
  async describe(ev) { return { id: ev, startWord: 'tipoff' }; },
  async status(ev) {
    if (ev === 'cfp') throw new Error('boom');
    return { event: ev, status: feed[ev] || 'projected', message: `${ev} fine`, updatedAt: new Date().toISOString(), locked: false };
  },
};

let server, base, extras;
before(async () => {
  server = createApp({ db: openDb(':memory:'), tournament, webRoot: null, statusExtras: async () => extras }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = async () => { const r = await fetch(base + '/api/status'); return { status: r.status, cache: r.headers.get('cache-control'), json: await r.json() }; };

test('status is public, cached a minute, and rolls components up', async () => {
  extras = [{ id: 'backups', name: 'Nightly backup', status: 'ok', updatedAt: new Date().toISOString() }];
  const r = await get();
  assert.equal(r.status, 200);
  assert.equal(r.cache, 'public, max-age=60');
  assert.equal(r.json.status, 'degraded', 'nfl is degraded and cfp threw');
  assert.equal(r.json.notice, null);
  const ids = r.json.components.map(c => c.id);
  assert.deepEqual(ids.slice(0, 2), ['api', 'database']);
  assert.ok(ids.includes('scores:ncaam') && ids.includes('scores:nfl') && ids.includes('backups'));
  assert.ok(!ids.includes('scores:cfpgame'), 'events sharing a feed are listed once');
  const by = Object.fromEntries(r.json.components.map(c => [c.id, c]));
  assert.equal(by['scores:ncaam'].status, 'ok');
  assert.equal(by['scores:nfl'].status, 'degraded');
  assert.equal(by['scores:cfp'].status, 'down');
  assert.equal(by['scores:superbowl'].detail, 'Schedule not published yet');
  assert.equal(by.email.status, 'off', 'no mailer in tests');
  assert.equal(by.push.status, 'off');
  assert.equal(by.backups.status, 'ok');
  // Nothing but health: no counts, names, emails or keys.
  const text = JSON.stringify(r.json);
  assert.ok(!/@|token|key|boards":\s*\d/.test(text));
});

test('an incident notice and a missing backup show up', async () => {
  config.statusNotice = 'ESPN is slow tonight; scores may lag.';
  extras = [{ id: 'backups', name: 'Nightly backup', status: 'degraded', detail: 'No backup recorded yet', updatedAt: null }];
  try {
    const r = await get();
    assert.equal(r.json.notice, 'ESPN is slow tonight; scores may lag.');
    assert.equal(r.json.components.find(c => c.id === 'backups').status, 'degraded');
  } finally { config.statusNotice = null; }
});

test('a failing extras hook degrades the page instead of breaking it', async () => {
  extras = null;
  const bad = createApp({ db: openDb(':memory:'), tournament, webRoot: null, statusExtras: async () => { throw new Error('r2 down'); } }).listen(0);
  await new Promise(r => bad.once('listening', r));
  try {
    const r = await fetch(`http://127.0.0.1:${bad.address().port}/api/status`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.components.find(c => c.id === 'extras').status, 'degraded');
  } finally { bad.close(); }
});

test('/app sends iPhones to the App Store and everyone else to sign-in', async () => {
  const phone = await fetch(`${base}/app`, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/605.1' } });
  assert.equal(phone.status, 302);
  assert.match(phone.headers.get('location'), /^https:\/\/apps\.apple\.com\/app\/squares-pool-live-scores\/id6848790424$/);
  const laptop = await fetch(`${base}/app`, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/131' } });
  assert.equal(laptop.status, 302);
  assert.equal(laptop.headers.get('location'), '/#/signin');
});
