import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { fileURLToPath } from 'node:url';

// Controllable feeds: tipoff can be moved to simulate "before" and "after" lock, per event.
import { eventDef, getEvent, pickGame, gameOption } from '../src/services/events.js';
let tipoff = '2099-03-16T22:40:00.000Z';
const tipoffs = {}; // per-event overrides
const tip = (ev) => tipoffs[ev] ?? tipoff;
const games = [];
const team = (name, score, linescores = []) => ({ name, short: name, abbr: '', seed: null, logo: null, score, winner: false, linescores });
// CFP games for single-game boards: a finished semifinal, a semifinal mid-game, the title game.
const cfpGames = [
  { id: '401', date: '2000-01-09T00:30:00.000Z', timeValid: true, round: 3, name: 'Semifinal', status: 'post', statusText: 'Final', period: 4, periodComplete: false,
    home: team('Texas', 27, [7, 10, 3, 7]), away: team('Ohio State', 24, [3, 7, 7, 7]) },
  { id: '402', date: '2000-01-10T00:30:00.000Z', timeValid: true, round: 3, name: 'Semifinal', status: 'in', statusText: 'Halftime', period: 2, periodComplete: true,
    home: team('Oregon', 14, [7, 7]), away: team('Georgia', 10, [3, 7]) },
  { id: '403', date: '2099-01-20T00:30:00.000Z', timeValid: true, round: 4, name: 'National Championship', status: 'pre', statusText: '', period: 0, periodComplete: false,
    home: team('TBD', null), away: team('TBD', null) },
];
const tournament = {
  async get(ev = 'ncaam') { return { event: ev, season: 2027, source: 'espn', tipoff: tip(ev), locked: Date.now() >= Date.parse(tip(ev)), games, rounds: {}, phases: [], partial: false, stale: false, updatedAt: new Date().toISOString() }; },
  // Single-game events narrow to one game, as the real feed service does.
  async forBoard(ev = 'ncaam', season, gameId) {
    const t = await this.get(ev);
    if (!getEvent(ev).singleGame) return t;
    const g = pickGame(cfpGames, gameId);
    return { ...t, games: [g], game: g, tipoff: g.date, locked: Date.now() >= Date.parse(g.date) };
  },
  async tipoff(ev = 'ncaam', season, gameId) { return (await this.forBoard(ev, season, gameId)).tipoff; },
  async describe(ev, season, gameId) {
    const def = eventDef(ev, season);
    if (getEvent(ev).singleGame) {
      def.gameOptions = cfpGames.map(g => gameOption(getEvent(ev), g));
      def.game = gameOption(getEvent(ev), pickGame(cfpGames, gameId));
    }
    return def;
  },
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
  assert.deepEqual(ev.json.events.map(e => e.id), ['ncaam', 'cfp', 'cfpgame', 'bowlgame', 'nfl', 'superbowl', 'nflgame']);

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

test('single CFP game: defaults to the title game, picks any listed game, scores by quarter', async () => {
  const ev = (await call('GET', '/api/events')).json.events.find(e => e.id === 'cfpgame');
  assert.equal(ev.singleGame, true);
  assert.equal(ev.scoring, 'quarters');
  assert.deepEqual(ev.gameOptions.map(g => g.id), ['401', '402', '403']);
  assert.equal(ev.game.id, '403', 'National Championship by default');

  const c = await call('POST', '/api/admin/boards', { token: adminA, body: { name: 'Title Game', event: 'cfpgame' } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const id = c.json.board.id;
  let v = await call('GET', `/api/boards/${id}/view`, { token: adminA });
  assert.equal(v.json.board.locked, false);
  assert.equal(v.json.event.game.roundLabel, 'National Championship');
  assert.deepEqual(Object.keys(v.json.board.payouts.rounds), ['q1', 'q2', 'q3', 'final']);

  // Unknown or already-started games are refused; the title game can be re-picked.
  assert.equal((await call('PATCH', `/api/admin/boards/${id}`, { token: adminA, body: { gameId: '999' } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${id}`, { token: adminA, body: { gameId: 'abc' } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/boards/${id}`, { token: adminA, body: { gameId: '401' } })).status, 423);
  const ok = await call('PATCH', `/api/admin/boards/${id}`, { token: adminA, body: { gameId: '403' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));

  // A board on a finished game: quarters paid from that game's line scores only.
  const done = await call('POST', '/api/admin/boards', { token: adminA, body: { name: 'Semi Board', event: 'cfpgame', gameId: '403' } });
  assert.equal(done.status, 201, JSON.stringify(done.json));
  const db2 = done.json.board.id;
  await call('PATCH', `/api/admin/boards/${db2}`, { token: adminA, body: { winDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], loseDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] } });
  // Simulate the board pointing at game 401 (it is locked, so set it directly through the stub).
  const real = tournament.forBoard;
  tournament.forBoard = (ev, s) => real.call(tournament, ev, s, '401');
  v = await call('GET', `/api/boards/${db2}/view`, { token: adminA });
  tournament.forBoard = real;
  assert.equal(v.json.board.locked, true);
  const paid = v.json.results.filter(r => r.prize != null).map(r => [r.payoutKey, r.winScore, r.loseScore]);
  // Texas (home) 7-3 after Q1, 17-10 at half, 20-17 after Q3, 27-24 final.
  assert.deepEqual(paid, [['q1', 7, 3], ['q2', 17, 10], ['q3', 20, 17], ['final', 27, 24]]);
  assert.equal(v.json.games.length, 1);

  await call('DELETE', `/api/admin/boards/${id}`, { token: adminA });
  await call('DELETE', `/api/admin/boards/${db2}`, { token: adminA });
});

test('tipoff lock: content edits return 423 after tipoff; viewing still works', async () => {
  tipoff = new Date(Date.now() - 1000).toISOString();
  const r = await call('PATCH', `/api/admin/boards/${boardId}`, { token: adminA, body: { name: 'Too Late' } });
  assert.equal(r.status, 423);
  assert.equal((await call('POST', `/api/admin/boards/${boardId}/randomize-digits`, { token: adminA })).status, 423);
  const view = await call('GET', `/api/boards/${boardId}/view`, { token: viewer });
  assert.equal(view.status, 200);
  assert.equal(view.json.board.locked, true);
  // The activity log is public: participants see the draw, name changes and the lock, with the
  // organizer named only for admins.
  assert.ok(view.json.activity.some(a => a.type === 'locked'));
  assert.ok(view.json.activity.some(a => a.type === 'draw' && /drawn at random/.test(a.text)));
  assert.ok(view.json.activity.some(a => /^The organizer .*squares/.test(a.text)), JSON.stringify(view.json.activity));
  assert.ok(!view.json.activity.some(a => /share link|co-admin/i.test(a.text)));
  const adminView = await call('GET', `/api/boards/${boardId}/view`, { token: adminA });
  assert.ok(adminView.json.activity.some(a => a.type === 'locked'));
  assert.ok(adminView.json.activity.some(a => /^alice /.test(a.text)), 'admins see who made each change');
  tipoff = '2099-03-16T22:40:00.000Z';
});

test('board look: team color and sponsor validate, survive the lock, and reach the view with the draw time', async () => {
  const look = (body, token = adminA) => call('PATCH', `/api/admin/boards/${boardId}/look`, { token, body });
  assert.equal((await look({ teamColor: 'gold' })).status, 400);
  assert.equal((await look({ theme: 'neon' })).status, 400);
  assert.equal((await look({ theme: 'court' })).status, 200);
  assert.equal((await call('GET', `/api/boards/${boardId}/view`, { token: adminA })).json.board.theme, 'court');
  assert.equal((await look({ theme: 'diamond' })).status, 200);
  assert.equal((await look({ theme: 'pitch' })).status, 200);
  assert.equal((await look({ theme: 'auto' })).status, 200);
  assert.equal((await call('GET', `/api/boards/${boardId}/view`, { token: adminA })).json.board.theme, 'auto');
  assert.equal((await look({ sponsor: { name: 'Pizza Co', url: 'javascript:alert(1)' } })).status, 400);
  // Bare domains and http get https added; a non-address is still refused.
  assert.equal((await look({ sponsor: { name: 'Pizza Co', url: 'pizza.example/deals' } })).status, 200);
  assert.equal((await call('GET', `/api/boards/${boardId}/view`, { token: adminA })).json.board.sponsor.url, 'https://pizza.example/deals');
  assert.equal((await look({ sponsor: { name: 'Pizza Co', url: 'http://pizza.example' } })).status, 200);
  assert.equal((await call('GET', `/api/boards/${boardId}/view`, { token: adminA })).json.board.sponsor.url, 'https://pizza.example');
  assert.equal((await look({ sponsor: { name: 'Pizza Co', url: 'not a site' } })).status, 400);
  assert.equal((await look({ teamColor: '#123456' }, viewer)).status, 404);
  const ok = await look({ teamColor: '#FFC72C', sponsor: { name: '  Tony’s <b>Pizza</b> ', url: 'https://pizza.example/' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.board.teamColor, '#ffc72c');
  assert.equal(ok.json.board.sponsor.url, 'https://pizza.example/');
  assert.equal(ok.json.board.sponsor.name, 'Tony’s <b>Pizza</b>'); // stored as text; the client escapes on output

  assert.equal((await call('POST', `/api/admin/boards/${boardId}/randomize-digits`, { token: adminA })).status, 200);
  tipoff = new Date(Date.now() - 1000).toISOString();
  assert.equal((await look({ sponsor: null })).status, 200, 'look can change after lock');
  const v = await call('GET', `/api/boards/${boardId}/view`, { token: viewer });
  assert.equal(v.json.board.teamColor, '#ffc72c');
  assert.equal(v.json.board.sponsor, null);
  assert.ok(Date.parse(v.json.board.drawnAt) > 0, 'drawnAt is the draw time');
  tipoff = '2099-03-16T22:40:00.000Z';
  // Typing digits in by hand clears the "drawn" record.
  const d = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  await call('PATCH', `/api/admin/boards/${boardId}`, { token: adminA, body: { winDigits: d, loseDigits: d } });
  assert.equal((await call('GET', `/api/boards/${boardId}/view`, { token: viewer })).json.board.drawnAt, null);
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

test('started events: flagged in the catalog, hidden from Coming up, refused for new boards', async () => {
  const t = await signup('started@example.com');
  // Open: the catalog says so and a board can be made.
  let ev = (await call('GET', '/api/events')).json.events.find(e => e.id === 'cfp');
  assert.equal(ev.started, false);
  assert.equal(ev.tipoff, tip('cfp'));
  const ok = await call('POST', '/api/admin/boards', { token: t, body: { name: 'Before kickoff', event: 'cfp' } });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));

  tipoffs.cfp = new Date(Date.now() - 60e3).toISOString();
  try {
    ev = (await call('GET', '/api/events')).json.events.find(e => e.id === 'cfp');
    assert.equal(ev.started, true);
    assert.equal(ev.tipoff, tipoffs.cfp);
    // Single-game events stay open while a listed game hasn't kicked off (the mock's are in 2099).
    assert.equal((await call('GET', '/api/events')).json.events.find(e => e.id === 'cfpgame').started, false);

    const late = await call('POST', '/api/admin/boards', { token: t, body: { name: 'After kickoff', event: 'cfp' } });
    assert.equal(late.status, 423, JSON.stringify(late.json));
    assert.match(late.json.message, /already started/);
    // Via a template of a started event too.
    const viaTpl = await call('POST', '/api/admin/boards', { token: t, body: { name: 'Copy', templateId: ok.json.board.id } });
    assert.equal(viaTpl.status, 423);
    // And as a first board at sign-up: no account is created.
    const su = await call('POST', '/api/auth/signup', { body: { email: 'late@example.com', password: 'correct horse battery', displayName: 'Late', firstBoard: { name: 'Late', event: 'cfp' }, client: 'native' } });
    assert.equal(su.status, 423, JSON.stringify(su.json));
    const retry = await call('POST', '/api/auth/signup', { body: { email: 'late@example.com', password: 'correct horse battery', displayName: 'Late', firstBoard: { name: 'Late', event: 'ncaam' }, client: 'native' } });
    assert.equal(retry.status, 201, 'the address was not taken by the refused attempt');
    // Coming up never lists an event that has begun.
    const up = await call('GET', '/api/events/upcoming');
    assert.ok(!up.json.events.some(e => e.event === 'cfp' && e.season === ev.season), 'started cfp not in Coming up');
  } finally { delete tipoffs.cfp; }
  await call('DELETE', `/api/admin/boards/${ok.json.board.id}`, { token: t });
});

test('upcoming events: 180-day window, soonest first, projected when the feed has no schedule', async () => {
  const saved = tournament.tipoff;
  tournament.tipoff = async () => { throw new Error('feed down'); };
  try {
    const res = await call('GET', '/api/events/upcoming');
    assert.equal(res.status, 200);
    assert.equal(res.json.days, 180);
    const list = res.json.events;
    assert.ok(Array.isArray(list));
    const now = Date.now();
    for (const e of list) {
      assert.ok(['basketball', 'football'].includes(e.sport), e.event);
      assert.ok(typeof e.name === 'string' && e.name);
      assert.ok(typeof e.seasonLabel === 'string' && e.seasonLabel);
      const ms = Date.parse(e.startsAt);
      assert.ok(ms > now && ms <= now + 180 * 86400e3, `${e.event} ${e.startsAt}`);
      assert.equal(e.daysOut, Math.max(0, Math.round((ms - now) / 86400e3)));
      assert.equal(e.projected, true);
    }
    for (let i = 1; i < list.length; i++) assert.ok(Date.parse(list[i - 1].startsAt) <= Date.parse(list[i].startsAt));
    assert.equal(new Set(list.map(e => e.event)).size, list.length);
  } finally { tournament.tipoff = saved; }
  // With the feed up, a real schedule beats the projection (the mock's dates are in 2099, so they fall outside the window).
  const live = await call('GET', '/api/events/upcoming');
  assert.equal(live.status, 200);
  assert.ok(Array.isArray(live.json.events));
});
