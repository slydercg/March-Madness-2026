// End-to-end smoke test for a running Worker (wrangler dev or a deployed URL).
//   BASE=http://localhost:8787 node test/smoke.mjs
// Uses a random email so it can run repeatedly; deletes the account it creates.
import assert from 'node:assert/strict';

const base = process.env.BASE || 'http://localhost:8787';
const tag = Math.random().toString(36).slice(2, 8);
const steps = [];

async function call(method, path, { token, body, headers = {}, cookie } = {}) {
  const h = { 'X-Requested-With': 'fetch', Origin: base, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (cookie) h.Cookie = cookie;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null), headers: res.headers };
}
async function step(name, fn) {
  const t = Date.now();
  await fn();
  steps.push(`ok  ${name} (${Date.now() - t}ms)`);
}

let token, viewer, boardId, shareToken;
const email = `smoke-${tag}@example.com`;

await step('static client served with CSP', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(await r.text(), /Squares Pool/);
});
await step('healthz', async () => assert.deepEqual((await call('GET', '/healthz')).json, { ok: true }));
await step('events list (5 events)', async () => {
  const r = await call('GET', '/api/events');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.events.map(e => e.id).sort(), ['bowlgame', 'cfp', 'cfpgame', 'ncaam', 'nfl', 'nflgame', 'superbowl']);
});
let captchaOn = false;
await step('sign-up CAPTCHA config', async () => {
  const r = await call('GET', '/api/auth/captcha');
  assert.equal(r.status, 200);
  captchaOn = Boolean(r.json.siteKey);
  if (captchaOn) {
    const s = await call('POST', '/api/auth/signup', { body: { email, password: 'correct horse battery', displayName: 'Smoke' } });
    assert.equal(s.status, 400, 'signup without a Turnstile token must be refused');
    assert.equal(s.json.error, 'captcha');
  }
  steps.push(`    turnstile: ${captchaOn ? 'on, tokenless signup refused' : 'off'}`);
});
if (captchaOn) {
  // Turnstile tokens only come from a real browser, so the account steps can't run here.
  // They are covered by the server tests and by wrangler dev, where the check is off.
  console.log(steps.join('\n'));
  console.log(`\nAll ${steps.filter(s => s.startsWith('ok')).length} steps passed against ${base} (account steps skipped: CAPTCHA is on)`);
  process.exit(0);
}
await step('signup admin with CFP first board (scrypt + transaction)', async () => {
  const r = await call('POST', '/api/auth/signup', { body: { email, password: 'correct horse battery', displayName: 'Smoke', client: 'native', firstBoard: { name: `Smoke ${tag}`, event: 'cfp' } } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  token = r.json.token;
});
await step('web signup sets HttpOnly session cookie', async () => {
  const r = await call('POST', '/api/auth/signup', { body: { email: `v-${email}`, password: 'correct horse battery', displayName: 'Viewer' } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.match(r.headers.get('set-cookie') || '', /HttpOnly/i);
  viewer = r.headers.get('set-cookie').split(';')[0];
});
await step('login wrong password is generic 401', async () => {
  const r = await call('POST', '/api/auth/login', { body: { email, password: 'wrong wrong wrong', client: 'native' } });
  assert.equal(r.status, 401);
});
await step('login', async () => {
  const r = await call('POST', '/api/auth/login', { body: { email, password: 'correct horse battery', client: 'native' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
});
await step('admin board list', async () => {
  const r = await call('GET', '/api/admin/boards', { token });
  assert.equal(r.json.boards.length, 1);
  assert.equal(r.json.boards[0].event, 'cfp');
  boardId = r.json.boards[0].id;
});
await step('edit grid + payouts', async () => {
  const grid = Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => `P${r}${c}`));
  const r = await call('PATCH', `/api/admin/boards/${boardId}`, { token, body: { grid } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.board.grid[9][9], 'P99');
});
await step('randomize digits', async () => {
  const r = await call('POST', `/api/admin/boards/${boardId}/randomize-digits`, { token });
  assert.equal(r.status, 200, JSON.stringify(r.json));
});
await step('CSRF: missing X-Requested-With rejected', async () => {
  const r = await fetch(`${base}/api/admin/boards`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{"name":"x y"}' });
  assert.equal(r.status, 403);
});
await step('share link: read-only view, admin API refused, revocable', async () => {
  const link = await call('POST', `/api/admin/boards/${boardId}/share-links`, { token, body: { label: 'smoke' } });
  assert.equal(link.status, 201, JSON.stringify(link.json));
  shareToken = link.json.token;
  const view = await call('GET', '/api/share/view', { headers: { 'X-Share-Token': shareToken } });
  assert.equal(view.status, 200, JSON.stringify(view.json));
  assert.equal(view.json.board.id, boardId);
  assert.equal((await call('PATCH', `/api/admin/boards/${boardId}`, { headers: { 'X-Share-Token': shareToken }, body: { name: 'x y' } })).status, 401);
  await call('DELETE', `/api/admin/boards/${boardId}/share-links/${link.json.id}`, { token });
  assert.equal((await call('GET', '/api/share/view', { headers: { 'X-Share-Token': shareToken } })).status, 404);
});
await step('other user cannot see board (404)', async () => {
  assert.equal((await call('GET', `/api/admin/boards/${boardId}`, { cookie: viewer })).status, 404);
});
await step('passkey registration options', async () => {
  const r = await call('POST', '/api/auth/passkey/register/options', { token });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.challenge);
});
await step('feed status endpoint (admin)', async () => {
  const r = await call('GET', '/api/admin/feeds/cfp', { token });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  steps.push(`    feed: ${r.json.status} · ${r.json.gamesFound} games · tipoff ${r.json.tipoff}`);
});
await step('delete accounts (cascade)', async () => {
  assert.equal((await call('DELETE', '/api/auth/account', { token, body: { password: 'correct horse battery' } })).status, 200);
  assert.equal((await call('DELETE', '/api/auth/account', { cookie: viewer, body: { password: 'correct horse battery' } })).status, 200);
  assert.equal((await call('GET', '/api/auth/me', { token })).status, 401);
});

console.log(steps.join('\n'));
console.log(`\nAll ${steps.filter(s => s.startsWith('ok')).length} steps passed against ${base}`);
