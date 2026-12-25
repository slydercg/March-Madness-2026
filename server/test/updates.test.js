// Email updates for participants and group standings (docs/API.md "Email updates", "Groups").
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createMailer } from '../src/services/mail.js';
import { hydrate } from '../src/services/boards.js';
import { mergeStandings } from '../src/services/groups.js';
import { fileURLToPath } from 'node:url';
import { eventDef } from '../src/services/events.js';

let tipoff = '2099-02-08T23:30:00.000Z';
const games = { A: { id: 'gA', round: 1, date: tipoff, status: 'pre', home: { short: 'KC', score: 0, linescores: [] }, away: { short: 'PHI', score: 0, linescores: [] } } };
const tournament = {
  async get(ev = 'superbowl') {
    return { event: ev, season: 2026, source: 'espn', tipoff, locked: Date.now() >= Date.parse(tipoff), games: [games.A], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() };
  },
  async forBoard(ev) { return this.get(ev); },
  async tipoff() { return tipoff; },
  async describe(ev, season) { return eventDef(ev, season); },
  async status(ev) { return { event: ev, status: 'ok', gamesFound: 1, tipoff }; },
};
const mail = createMailer();
let app, server, base;
before(async () => {
  app = createApp({ db: openDb(':memory:'), tournament, mail, webRoot: fileURLToPath(new URL('../../web', import.meta.url)) });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
let ipN = 0;
async function call(method, path, { token, body, headers = {}, ip } = {}) {
  const h = { 'X-Requested-With': 'fetch', 'X-Forwarded-For': ip || `10.1.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const grid = (names) => Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => names[r] || ''));
const lastMail = () => mail.outbox[mail.outbox.length - 1];
const tokenIn = (m) => /#\/updates\/(?:confirm|stop)\/([\w-]+)/.exec(m.text)[1];
let admin, boardId, share, danaToken;

test('setup: a board with names, numbers not yet drawn, and a share link', async () => {
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'org@example.com', password: 'correct horse battery', displayName: 'Org Anizer', client: 'native', firstBoard: { name: 'Updates Board', event: 'superbowl' } } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token: admin, body: { grid: grid(['Dana', 'Lee', 'Sam']) } })).status, 200);
  share = (await call('POST', `/api/admin/boards/${boardId}/share-links`, { token: admin, body: { label: 't' } })).json.token;
});

test('subscribe: a confirmation email, then confirmed; repeats are harmless', async () => {
  assert.equal((await call('POST', `/api/boards/${boardId}/updates`, { body: { email: 'dana@example.com' } })).status, 404, 'needs the link or a role');
  assert.equal((await call('POST', `/api/boards/${boardId}/updates`, { headers: { 'X-Share-Token': share }, body: { email: 'not-an-email' } })).status, 400);
  const n0 = mail.outbox.length;
  const r = await call('POST', `/api/boards/${boardId}/updates`, { headers: { 'X-Share-Token': share }, body: { email: 'Dana@Example.com', name: 'Dana' } });
  assert.equal(r.status, 202, JSON.stringify(r.json)); assert.deepEqual(r.json, { status: 'pending' });
  assert.equal(mail.outbox.length, n0 + 1);
  const m = lastMail();
  assert.equal(m.to, 'dana@example.com');
  assert.match(m.subject, /Confirm updates for Updates Board/);
  danaToken = tokenIn(m);
  // Asking again before confirming re-sends the same token.
  await call('POST', `/api/boards/${boardId}/updates`, { headers: { 'X-Share-Token': share }, body: { email: 'dana@example.com' } });
  assert.equal(tokenIn(lastMail()), danaToken);
  assert.equal((await call('POST', '/api/updates/confirm', { body: { token: 'x'.repeat(30) } })).status, 404);
  const c = await call('POST', '/api/updates/confirm', { body: { token: danaToken } });
  assert.equal(c.status, 200); assert.deepEqual(c.json, { board: { id: boardId, name: 'Updates Board' }, email: 'dana@example.com' });
  assert.deepEqual((await call('POST', `/api/boards/${boardId}/updates`, { headers: { 'X-Share-Token': share }, body: { email: 'dana@example.com' } })).json, { status: 'confirmed' });
  const ed = (await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json;
  assert.deepEqual(ed.subscribers.map(s => [s.email, s.confirmed]), [['dana@example.com', true]]);
});

test('run: the draw, the eve of kickoff, each decided payout and the final, each once', async () => {
  const updates = app.locals.updates;
  let n0 = mail.outbox.length;
  assert.equal(await updates.run(hydrate), 0, 'nothing has happened yet');
  // Draw → "numbers are drawn" (the route also runs updates after a draw).
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/randomize-digits`, { token: admin })).status, 200);
  await new Promise(r => setTimeout(r, 50));
  const drawnMails = mail.outbox.slice(n0).filter(m => /numbers are drawn/.test(m.subject));
  assert.equal(drawnMails.length, 1);
  assert.match(drawnMails[0].text, /#\/updates\/stop\//, 'every update carries an unsubscribe link');
  assert.equal(await updates.run(hydrate), 0, 'not sent twice');
  // Kickoff within 26 hours.
  n0 = mail.outbox.length;
  tipoff = new Date(Date.now() + 20 * 3600e3).toISOString(); games.A.date = tipoff;
  assert.equal(await updates.run(hydrate), 1);
  assert.match(lastMail().subject, /kickoff is/);
  assert.equal(await updates.run(hydrate), 0);
  // Kickoff passes; Q1 final.
  tipoff = '2020-02-02T23:30:00.000Z';
  Object.assign(games.A, { date: tipoff, status: 'in', period: 2, home: { short: 'KC', score: 7, linescores: [7] }, away: { short: 'PHI', score: 3, linescores: [3] } });
  assert.equal(await updates.run(hydrate), 1);
  assert.match(lastMail().subject, /End of 1st quarter is decided/);
  assert.match(lastMail().text, /KC 7, PHI 3/);
  assert.equal(await updates.run(hydrate), 0);
  // Game over: remaining quarters in one email, then the final results email.
  Object.assign(games.A, { status: 'post', period: 4, home: { short: 'KC', score: 24, linescores: [7, 7, 3, 7] }, away: { short: 'PHI', score: 20, linescores: [3, 10, 0, 7] } });
  n0 = mail.outbox.length;
  assert.equal(await updates.run(hydrate), 2);
  const subjects = mail.outbox.slice(n0).map(m => m.subject);
  assert.ok(subjects.some(s => /3 payouts decided/.test(s)), subjects.join(' | '));
  assert.ok(subjects.some(s => /final results/.test(s)));
  assert.match(mail.outbox[mail.outbox.length - 1].text, /\/recap/);
  assert.equal(await updates.run(hydrate), 0);
});

test('stop: no more email; broadcast needs confirmed subscribers and is capped per day', async () => {
  const updates = app.locals.updates;
  // A second subscriber, confirmed; the first unsubscribes.
  await call('POST', `/api/boards/${boardId}/updates`, { headers: { 'X-Share-Token': share }, body: { email: 'lee@example.com' } });
  const leeToken = tokenIn(lastMail());
  await call('POST', '/api/updates/confirm', { body: { token: leeToken } });
  const s = await call('POST', '/api/updates/stop', { body: { token: danaToken } });
  assert.equal(s.status, 200); assert.equal(s.json.email, 'dana@example.com');
  assert.equal((await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json.subscribers.length, 1);
  const n0 = mail.outbox.length;
  const b1 = await call('POST', `/api/admin/boards/${boardId}/updates/send`, { token: admin, body: { message: 'Payouts go out Monday by Venmo.' } });
  assert.equal(b1.status, 200, JSON.stringify(b1.json)); assert.deepEqual(b1.json, { sent: 1, left: 2 });
  assert.equal(mail.outbox.length, n0 + 1);
  assert.equal(lastMail().to, 'lee@example.com');
  assert.match(lastMail().subject, /a note from Org Anizer/);
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/updates/send`, { token: admin, body: { message: '   ' } })).status, 400);
  await call('POST', `/api/admin/boards/${boardId}/updates/send`, { token: admin, body: { message: 'two' } });
  await call('POST', `/api/admin/boards/${boardId}/updates/send`, { token: admin, body: { message: 'three' } });
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/updates/send`, { token: admin, body: { message: 'four' } })).status, 409);
  void updates;
});

test('seeding: a board whose numbers were drawn long ago does not email "drawn" to its first subscriber', async () => {
  const r = await call('POST', '/api/admin/boards', { token: admin, body: { name: 'Old Board', event: 'superbowl' } });
  // tipoff is in the past right now; move it back out so the board can be created and drawn
  tipoff = '2099-02-08T23:30:00.000Z'; games.A.date = tipoff; Object.assign(games.A, { status: 'pre', period: 0, home: { short: 'KC', score: 0, linescores: [] }, away: { short: 'PHI', score: 0, linescores: [] } });
  const r2 = r.status === 201 ? r : await call('POST', '/api/admin/boards', { token: admin, body: { name: 'Old Board', event: 'superbowl' } });
  const id = r2.json.board.id;
  await call('PATCH', `/api/admin/boards/${id}`, { token: admin, body: { grid: grid(Array(10).fill('Dana')) } });
  await call('POST', `/api/admin/boards/${id}/randomize-digits`, { token: admin });
  const sh = (await call('POST', `/api/admin/boards/${id}/share-links`, { token: admin, body: { label: 't' } })).json.token;
  await call('POST', `/api/boards/${id}/updates`, { headers: { 'X-Share-Token': sh }, body: { email: 'sam@example.com' } });
  await call('POST', '/api/updates/confirm', { body: { token: tokenIn(lastMail()) } });
  await new Promise(r => setTimeout(r, 50));
  const n0 = mail.outbox.length;
  assert.equal(await app.locals.updates.run(hydrate), 0);
  assert.equal(mail.outbox.length, n0);
});

test('groups: only your own boards, a public standings page that merges names across boards', async () => {
  const other = (await call('POST', '/api/auth/signup', { body: { email: 'other@example.com', password: 'correct horse battery', displayName: 'Other', client: 'native', firstBoard: { name: 'Not Yours', event: 'superbowl' } } })).json.token;
  const foreign = (await call('GET', '/api/admin/boards', { token: other })).json.boards[0].id;
  const mine = (await call('GET', '/api/admin/boards', { token: admin })).json.boards.map(b => b.id);
  assert.equal(mine.length, 2);
  assert.equal((await call('POST', '/api/admin/groups', { token: admin, body: { name: 'Family pools', boardIds: [mine[0], foreign] } })).status, 404);
  assert.equal((await call('POST', '/api/admin/groups', { token: admin, body: { name: 'F', boardIds: mine } })).status, 400);
  const g = await call('POST', '/api/admin/groups', { token: admin, body: { name: 'Family pools', boardIds: mine } });
  assert.equal(g.status, 201, JSON.stringify(g.json));
  assert.match(g.json.group.url, /#\/g\/[\w-]{20,}/);
  const token = g.json.group.token;
  assert.equal((await call('GET', '/api/admin/groups', { token: admin })).json.groups.length, 1);
  assert.equal((await call('GET', '/api/admin/groups', { token: other })).json.groups.length, 0);
  // Finish the game so there are winnings on both boards.
  tipoff = '2020-02-02T23:30:00.000Z'; Object.assign(games.A, { date: tipoff, status: 'post', period: 4, home: { short: 'KC', score: 24, linescores: [7, 7, 3, 7] }, away: { short: 'PHI', score: 20, linescores: [3, 10, 0, 7] } });
  const p = await call('GET', `/api/groups/${token}`);
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.equal(p.json.group.name, 'Family pools');
  assert.equal(p.json.boards.length, 2);
  assert.ok(p.json.boards.every(b => b.over));
  const old = p.json.boards.find(b => b.name === 'Old Board');
  assert.equal(old.winners, 1, 'Dana holds every square of Old Board');
  assert.equal(old.top.name, 'Dana');
  const dana = p.json.standings[0];
  assert.equal(dana.name, 'Dana');
  assert.ok(dana.boards[old.id] > 0 && dana.total >= dana.boards[old.id], 'her Old Board winnings count toward the merged total');
  assert.equal(p.json.totals.boards, 2);
  assert.equal((await call('GET', `/api/groups/${'x'.repeat(30)}`)).status, 404);
  // Update and delete.
  assert.equal((await call('PATCH', `/api/admin/groups/${g.json.group.id}`, { token: other, body: { name: 'Mine now' } })).status, 404);
  assert.equal((await call('PATCH', `/api/admin/groups/${g.json.group.id}`, { token: admin, body: { boardIds: [mine[0]] } })).json.group.boardIds.length, 1);
  assert.equal((await call('DELETE', `/api/admin/groups/${g.json.group.id}`, { token: admin })).status, 200);
  assert.equal((await call('GET', `/api/groups/${token}`)).status, 404);
  assert.deepEqual(mergeStandings([
    { board: { id: 'a' }, leaderboard: [{ name: 'Dana ', total: 100, wins: 1 }, { name: 'Lee', total: 50, wins: 1 }] },
    { board: { id: 'b' }, leaderboard: [{ name: 'dana', total: 25, wins: 1 }] },
  ]), [{ name: 'Dana', total: 125, wins: 2, boards: { a: 100, b: 25 } }, { name: 'Lee', total: 50, wins: 1, boards: { a: 50 } }]);
});
