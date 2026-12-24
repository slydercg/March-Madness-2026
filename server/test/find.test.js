// "Find my board" (docs/API.md): the asker never learns whether an address runs a board; a verified
// organizer with a board gets a note to forward their own link; each organizer gets a few a day.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createMailer, linkRequestMessage } from '../src/services/mail.js';

const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'stub', tipoff: '2099-03-18T00:00:00.000Z', locked: false, games: [], rounds: {}, phases: [], updatedAt: new Date().toISOString() }; },
  async forBoard(ev) { return this.get(ev); },
  async tipoff() { return '2099-03-18T00:00:00.000Z'; },
  async describe(ev) { const { eventDef } = await import('../src/services/events.js'); return eventDef(ev, 2027); },
  async status(ev) { return { event: ev, status: 'ok' }; },
};

let server, base, db, mail;
before(async () => {
  db = openDb(':memory:');
  mail = createMailer({ log: { info() {} } });
  server = createApp({ db, tournament, webRoot: null, mail }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, path, { token, body, headers } = {}) {
  const h = { 'X-Requested-With': 'fetch', ...(headers || {}) };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const ORG = 'org@example.com';
// Each ask comes from a different address (the per-IP limit is 5 an hour); the per-organizer cap is what's under test.
let ipN = 0;
const ask = (over = {}) => call('POST', '/api/auth/find-board', { headers: { 'X-Forwarded-For': `10.1.${++ipN >> 8}.${ipN & 255}` }, body: { organizerEmail: ORG, name: 'Pat Rivers', ...over } });

test('setup: an organizer with a board, verified by the sign-up link', async () => {
  const s = await call('POST', '/api/auth/signup', { body: { email: ORG, password: 'correct horse battery', displayName: 'Org', client: 'native', firstBoard: { name: 'Office Pool' } } });
  assert.equal(s.status, 201, JSON.stringify(s.json));
  const token = mail.outbox.at(-1).text.match(/#\/verify\/(\S+)/)[1];
  mail.outbox.length = 0;
  // Unverified: an ask is accepted but nothing is sent.
  assert.equal((await ask()).status, 200);
  assert.equal(mail.outbox.length, 0, 'no note to an unverified address');
  assert.equal((await call('POST', '/api/auth/verify', { body: { token } })).json.ok, true);
});

test('the answer is the same for a stranger and for an organizer; only the organizer gets a note', async () => {
  const nobody = await ask({ organizerEmail: 'nobody@example.com' });
  assert.deepEqual([nobody.status, nobody.json], [200, { ok: true }]);
  assert.equal(mail.outbox.length, 0);

  const r = await ask({ contact: '555-0100', message: 'Dan’s pool, squares 12 and 40. Also see https://evil.example/phish' });
  assert.deepEqual([r.status, r.json], [200, { ok: true }]);
  assert.equal(mail.outbox.length, 1);
  const m = mail.outbox[0];
  assert.equal(m.to, ORG);
  assert.match(m.subject, /Pat Rivers is asking for your board link/);
  assert.match(m.text, /How to reach them: 555-0100/);
  assert.match(m.text, /\[link removed\]/, 'links in the note are stripped');
  assert.doesNotMatch(m.text, /evil\.example/);
  assert.match(m.text, /#\/boards/, 'points the organizer at their own boards page');
  assert.doesNotMatch(m.text, /#\/s\//, 'never contains a share link');
  assert.match(m.html, /Their note: &quot;Dan/, 'HTML body is escaped');

  // Validation: a name is required; the organizer's address must be an email.
  assert.equal((await ask({ name: '' })).status, 400);
  assert.equal((await ask({ organizerEmail: 'not-an-email' })).status, 400);
});

test('an organizer gets at most three notes a day; later asks are accepted and dropped', async () => {
  // Today so far for this organizer: the unverified ask, the sent one, and two 400s that never got written.
  const before = mail.outbox.length;
  for (let i = 0; i < 4; i++) assert.equal((await ask({ name: `Asker ${i}` })).status, 200);
  assert.equal(mail.outbox.length - before, 1, 'one more note (the third today), the rest dropped');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM link_requests').get().n, 7);
});

test('linkRequestMessage reads well with and without the optional fields', () => {
  const bare = linkRequestMessage({ to: ORG, name: 'Sam', boardsLink: 'https://x/#/boards' });
  assert.doesNotMatch(bare.text, /reach them|Their note/);
  const full = linkRequestMessage({ to: ORG, name: 'Sam', contact: 'sam@example.com', message: 'hi', boardsLink: 'https://x/#/boards' });
  assert.match(full.text, /How to reach them: sam@example.com/);
  assert.match(full.text, /Their note: "hi"/);
});
