// Comments, the side pot and practice boards (docs/API.md "Comments", "Side pot", "Practice board").
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { fileURLToPath } from 'node:url';
import { eventDef } from '../src/services/events.js';
import { sidePotGame, sidePotStanding, practiceGrid } from '../src/services/community.js';

let tipoff = '2099-02-08T23:30:00.000Z';
const PAST = '2020-02-02T23:30:00.000Z';
// One game, scoreless until the test flips it; last season's Super Bowl (practice boards) is final.
let game = { id: 'g1', round: 1, date: tipoff, status: 'pre', home: { short: 'KC', score: 0 }, away: { short: 'PHI', score: 0 } };
const finished = { id: 'sb-old', round: 1, date: PAST, status: 'post', period: 4, home: { short: 'SEA', score: 29, linescores: [0, 10, 9, 10] }, away: { short: 'NE', score: 13, linescores: [0, 3, 0, 10] } };
const tournament = {
  async get(ev = 'superbowl', season) {
    const practice = season !== undefined && season <= 2025; // last season's game: over
    return { event: ev, season, source: 'espn', tipoff: practice ? PAST : tipoff, locked: practice || Date.now() >= Date.parse(tipoff),
      games: practice ? [finished] : [game], rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() };
  },
  async forBoard(ev, season) { return this.get(ev, season); },
  async tipoff(ev, season) { return season <= 2025 ? PAST : tipoff; },
  async describe(ev, season) { return eventDef(ev, season); },
  async status(ev) { return { event: ev, status: 'ok', gamesFound: 1, tipoff }; },
};
let server, base;
before(async () => {
  server = createApp({ db: openDb(':memory:'), tournament, webRoot: fileURLToPath(new URL('../../web', import.meta.url)) }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
let ipN = 0;
async function call(method, path, { token, body, headers = {}, ip } = {}) {
  const h = { 'X-Requested-With': 'fetch', 'X-Forwarded-For': ip || `10.0.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
let admin, boardId, share;
const grid = () => Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => (r < 3 ? ['Dana', 'Lee', 'Sam'][r] : '')));

test('setup: a Super Bowl board with three names and a share link', async () => {
  admin = (await call('POST', '/api/auth/signup', { body: { email: 'org@example.com', password: 'correct horse battery', displayName: 'Org Anizer', client: 'native', firstBoard: { name: 'Side Pot Board', event: 'superbowl' } } })).json.token;
  boardId = (await call('GET', '/api/admin/boards', { token: admin })).json.boards[0].id;
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { token: admin, body: { grid: grid() } })).status, 200);
  share = (await call('POST', `/api/admin/boards/${boardId}/share-links`, { token: admin, body: { label: 't' } })).json.token;
});

test('comments: anyone with the link posts; the organizer hides posts or turns the thread off', async () => {
  const v0 = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.equal(v0.board.comments, true);
  assert.deepEqual(v0.posts, { items: [], total: 0 });
  assert.equal((await call('POST', `/api/boards/${boardId}/posts`, { headers: { 'X-Share-Token': share }, body: { name: 'D', body: 'hi' } })).status, 400);
  assert.equal((await call('POST', `/api/boards/${boardId}/posts`, { headers: { 'X-Share-Token': share }, body: { name: 'Dana', body: '   ' } })).status, 400);
  assert.equal((await call('POST', `/api/boards/${boardId}/posts`, { body: { name: 'Dana', body: 'no link, no post' } })).status, 404, 'no link, no role');
  const p1 = await call('POST', `/api/boards/${boardId}/posts`, { headers: { 'X-Share-Token': share }, body: { name: ' dana ', body: 'Go birds!\r\n\r\n\r\n\r\nSee you Sunday <b>' } });
  assert.equal(p1.status, 201, JSON.stringify(p1.json));
  assert.equal(p1.json.post.author, 'dana');
  assert.equal(p1.json.post.body, 'Go birds!\n\nSee you Sunday <b>');
  assert.equal(p1.json.post.organizer, false);
  const p2 = await call('POST', `/api/boards/${boardId}/posts`, { token: admin, body: { name: 'Org', body: 'Payouts go out Monday.' } });
  assert.equal(p2.status, 201);
  assert.equal(p2.json.post.organizer, true);
  const v = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.equal(v.posts.total, 2);
  assert.deepEqual(v.posts.items.map(p => p.author), ['Org', 'dana'], 'newest first');
  assert.ok(!('hidden' in v.posts.items[0]) || v.posts.items[0].hidden === false);
  // Hide one: gone from the link view, flagged for the admin.
  assert.equal((await call('DELETE', `/api/admin/boards/${boardId}/posts/${p1.json.post.id}`, { token: admin })).json.post.hidden, true);
  assert.equal((await call('DELETE', `/api/admin/boards/${boardId}/posts/${p1.json.post.id}`, { token: admin })).status, 404, 'already hidden');
  const v2 = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.deepEqual(v2.posts.items.map(p => p.author), ['Org']);
  assert.equal(v2.posts.total, 1);
  const a = (await call('GET', `/api/boards/${boardId}/view`, { token: admin })).json;
  assert.deepEqual(a.posts.items.map(p => [p.author, p.hidden]), [['Org', false], ['dana', true]]);
  // Off switch.
  const off = await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { comments: false } });
  assert.equal(off.status, 200); assert.equal(off.json.board.comments, false);
  assert.equal((await call('POST', `/api/boards/${boardId}/posts`, { headers: { 'X-Share-Token': share }, body: { name: 'Dana', body: 'still here?' } })).status, 400);
  const v3 = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.equal(v3.board.comments, false);
  assert.deepEqual(v3.posts, { items: [], total: 0 });
  assert.ok(v3.activity.some(x => /comments off/.test(x.text)));
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { comments: true } })).json.board.comments, true);
});

test('comments are rate limited per IP', async () => {
  const ip = '203.0.113.9';
  let last;
  for (let i = 0; i < 21; i++) last = await call('POST', `/api/boards/${boardId}/posts`, { ip, headers: { 'X-Share-Token': share }, body: { name: 'Dana', body: `post ${i}` } });
  assert.equal(last.status, 429);
});

test('side pot: unique numbers under names on the board, hidden until the lock, closest wins', async () => {
  assert.equal((await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'Dana', guess: 47 } })).status, 400, 'no side pot yet');
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { sidePot: { enabled: true, amount: -1 } } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { sidePot: { enabled: true } } })).status, 400);
  const on = await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { sidePot: { enabled: true, amount: 60 } } });
  assert.equal(on.status, 200, JSON.stringify(on.json));
  assert.deepEqual(on.json.board.sidePot, { enabled: true, amount: 60 });
  const v0 = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.deepEqual(v0.sidePot, { amount: 60, open: true, count: 0, taken: [], game: { id: 'g1', title: 'PHI at KC', status: 'pre', total: null }, leader: null, final: false });
  assert.ok(v0.activity.some(x => /side pot on \(\$60\)/.test(x.text)));
  // Validation.
  assert.equal((await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'Nobody', guess: 47 } })).status, 400, 'name must be on the board');
  assert.equal((await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'Dana', guess: 301 } })).status, 400);
  assert.equal((await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'Dana', guess: 47.5 } })).status, 400);
  // Guesses: one per name, numbers unique, changeable.
  const g1 = await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'DANA', guess: 47 } });
  assert.equal(g1.status, 201, JSON.stringify(g1.json));
  assert.deepEqual(g1.json, { guess: { name: 'DANA', guess: 47 }, taken: [47] });
  const dup = await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'Lee', guess: 47 } });
  assert.equal(dup.status, 409);
  assert.equal((await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'Lee', guess: 52 } })).status, 201);
  assert.equal((await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'dana', guess: 44 } })).status, 201, 'Dana changes her mind');
  assert.equal((await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'Sam', guess: 47 } })).status, 201, '47 is free again');
  // Participants see which numbers are taken, not who has them; the admin sees everything.
  const v1 = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.deepEqual(v1.sidePot.taken, [44, 47, 52]);
  assert.equal(v1.sidePot.count, 3);
  assert.equal(v1.sidePot.guesses, undefined);
  assert.ok(!JSON.stringify(v1.sidePot).includes('Lee'));
  const a1 = (await call('GET', `/api/boards/${boardId}/view`, { token: admin })).json;
  assert.deepEqual(a1.sidePot.guesses, [{ name: 'dana', guess: 44 }, { name: 'Sam', guess: 47 }, { name: 'Lee', guess: 52 }]);
  const ed = (await call('GET', `/api/admin/boards/${boardId}`, { token: admin })).json;
  assert.equal(ed.sidePotGuesses.length, 3);
  // The organizer drops a guess.
  assert.equal((await call('DELETE', `/api/admin/boards/${boardId}/side-pot/${encodeURIComponent('SAM')}`, { token: admin })).status, 200);
  assert.equal((await call('DELETE', `/api/admin/boards/${boardId}/side-pot/SAM`, { token: admin })).status, 404);
  // Kickoff: guesses close, everyone sees them, and the live total picks a leader.
  tipoff = PAST; game = { ...game, status: 'in', date: PAST, home: { short: 'KC', score: 21 }, away: { short: 'PHI', score: 27 } };
  assert.equal((await call('POST', `/api/boards/${boardId}/side-pot`, { headers: { 'X-Share-Token': share }, body: { name: 'Sam', guess: 50 } })).status, 423);
  const v2 = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.equal(v2.sidePot.open, false);
  assert.deepEqual(v2.sidePot.guesses, [{ name: 'dana', guess: 44 }, { name: 'Lee', guess: 52 }]);
  assert.deepEqual(v2.sidePot.game, { id: 'g1', title: 'PHI at KC', status: 'in', total: 48 });
  assert.deepEqual(v2.sidePot.leader, { name: 'dana', guess: 44, diff: 4 }, 'tie at 4 goes to the lower number');
  assert.equal(v2.sidePot.final, false);
  game = { ...game, status: 'post', home: { short: 'KC', score: 24 }, away: { short: 'PHI', score: 27 } };
  const v3 = (await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json;
  assert.deepEqual(v3.sidePot.leader, { name: 'Lee', guess: 52, diff: 1 });
  assert.equal(v3.sidePot.final, true);
  // Off again: nothing in the view, guesses kept.
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}/settings`, { token: admin, body: { sidePot: null } })).json.board.sidePot, null);
  assert.equal((await call('GET', '/api/share/view', { headers: { 'X-Share-Token': share } })).json.sidePot, null);
});

test('side pot helpers: the final game and the closest guess', () => {
  assert.equal(sidePotGame([]), null);
  const games = [{ id: 'a', round: 5, date: '2026-04-04' }, { id: 'b', round: 6, date: '2026-04-06' }, { id: 'c', round: 5, date: '2026-04-04' }];
  assert.equal(sidePotGame(games).id, 'b');
  assert.equal(sidePotGame([games[0]]).id, 'a');
  assert.equal(sidePotStanding([], 40), null);
  assert.deepEqual(sidePotStanding([{ name: 'a', guess: 38 }, { name: 'b', guess: 42 }], 40), { name: 'a', guess: 38, diff: 2 });
  assert.deepEqual(sidePotStanding([{ name: 'a', guess: 30 }, { name: 'b', guess: 41 }], 40), { name: 'b', guess: 41, diff: 1 });
  const g = practiceGrid('Me', a => a);
  assert.equal(g.length, 10); assert.ok(g.every(r => r.length === 10 && r.every(Boolean)));
  assert.equal(g.flat().filter(n => n === 'Me').length, 4);
});

test('practice board: last season, every square named, numbers drawn, one per admin, deletable as an only board', async () => {
  const tok = (await call('POST', '/api/auth/signup', { body: { email: 'new@example.com', password: 'correct horse battery', displayName: 'Riley Q', client: 'native' } })).json.token;
  assert.deepEqual((await call('GET', '/api/admin/boards', { token: tok })).json.boards, []);
  const r = await call('POST', '/api/admin/boards/practice', { token: tok });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const b = r.json.board;
  assert.equal(b.name, 'Practice board');
  assert.equal(b.event, 'superbowl');
  assert.equal(b.practice, true);
  assert.equal(b.locked, true);
  assert.equal(b.past, true);
  const again = await call('POST', '/api/admin/boards/practice', { token: tok });
  assert.equal(again.status, 200); assert.equal(again.json.board.id, b.id); assert.equal(again.json.existing, true);
  const v = (await call('GET', `/api/boards/${b.id}/view`, { token: tok })).json;
  assert.equal(v.board.practice, true);
  assert.ok(v.board.grid.flat().every(Boolean), 'all 100 squares filled');
  assert.equal(v.board.grid.flat().filter(n => n === 'Riley Q').length, 4, 'the organizer is on four squares');
  assert.equal(v.board.winDigits.length, 10);
  assert.equal(v.board.squarePrice, 20);
  assert.ok(v.board.paid.flat().filter(Boolean).length > 50);
  assert.ok(v.results.length >= 4, 'last season’s final pays every quarter');
  assert.ok(v.leaderboard.length > 0);
  assert.ok(v.board.rules.text.startsWith('This is a practice board'));
  assert.ok(v.activity.some(a => a.type === 'draw'));
  // Still listed as a board; and the practice board can go even though it is the only one.
  const list = (await call('GET', '/api/boards', { token: tok })).json.boards;
  assert.equal(list.length, 1); assert.equal(list[0].practice, true);
  assert.equal((await call('DELETE', `/api/admin/boards/${b.id}`, { token: tok })).status, 200);
  assert.deepEqual((await call('GET', '/api/admin/boards', { token: tok })).json.boards, []);
  // A real only-board still cannot be deleted.
  assert.equal((await call('DELETE', `/api/admin/boards/${boardId}`, { token: admin })).status, 409);
});
