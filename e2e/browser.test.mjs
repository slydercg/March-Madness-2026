// Browser tests: the real web bundle in headless Chromium against the Node server on a throwaway
// database. Each test signs in through the UI and drives it the way a person does. Run with
// `npm test` in this folder (Chromium from `npx playwright install chromium`); CI runs it on
// every pull request (.github/workflows/ci.yml "Browser tests").
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8700 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'correct-horse-battery';

let dir, server, browser, page, email, boardId;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sp-e2e-'));
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.js'], {
    cwd: join(ROOT, 'server'),
    env: { ...process.env, PORT: String(PORT), PUBLIC_ORIGIN: BASE, DB_PATH: join(dir, 'pool.db'), MEDIA_DIR: join(dir, 'media'), NODE_ENV: 'development', SCORES_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  page = await ctx.newPage();
  page.on('pageerror', (e) => { throw new Error(`page error: ${e.message}`); });

  // An account with one board, made through the API so the tests start signed out.
  email = `e2e-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const r = await fetch(`${BASE}/api/auth/signup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email, password: PASSWORD, displayName: 'E2E Organizer', client: 'native', firstBoard: { name: 'E2E board' } }),
  });
  assert.equal(r.status, 201, 'signup');
  const { token } = await r.json();
  const boards = await (await fetch(`${BASE}/api/admin/boards`, { headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'fetch' } })).json();
  boardId = boards.boards[0].id;
});

after(async () => {
  await browser?.close();
  server?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// The server's idea of when this browser's session last proved itself. Pushing it back an hour
// is what a person experiences when they come back to the app after lunch.
function ageSessions() {
  const db = new DatabaseSync(join(dir, 'pool.db'));
  db.exec(`UPDATE sessions SET reauth_at = datetime('now', '-1 hour')`);
  db.close();
}

async function signIn() {
  await page.goto(`${BASE}/#/signin`);
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', PASSWORD);
  await page.click('form[data-form="signin"] button[type="submit"]');
  await page.waitForURL(/#\/(boards|admin)/, { timeout: 15000 });
}

test('sign in, see the board, open its editor', async () => {
  await signIn();
  await page.waitForSelector('.page-title');
  assert.match(await page.textContent('body'), /E2E board/);
  await page.goto(`${BASE}/#/admin/b/${boardId}`);
  await page.waitForSelector('[data-action="delete-board"]');
});

test('a destructive action asks for the password after an hour, refuses a wrong one, then goes through', async () => {
  await page.goto(`${BASE}/#/account`);
  await page.waitForSelector('[data-action="logout"]', { state: 'attached' });
  // Fresh sign-in: nothing extra is asked. We check that by aging the session first and
  // watching the step-up sheet appear, then doing the same action right after confirming.
  ageSessions();
  // A second session so "Sign out everywhere" is offered.
  await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email, password: PASSWORD, client: 'native' }) });
  await page.reload();
  await page.waitForSelector('[data-action="logout-all"]', { state: 'attached' });
  await page.click('details.card-fold > summary'); // "Where you're signed in" starts collapsed
  await page.click('[data-action="logout-all"]');
  await page.click('[data-action="confirm-yes"]');
  await page.waitForSelector('form[data-form="reauth"]');
  assert.match(await page.textContent('#sheet-title'), /Confirm it’s you/);

  await page.fill('form[data-form="reauth"] input[name="password"]', 'not-the-password');
  await page.click('form[data-form="reauth"] button[type="submit"]');
  await page.waitForSelector('[data-reauth-error]:not([hidden])');
  assert.match(await page.textContent('[data-reauth-error]'), /incorrect/);

  await page.fill('form[data-form="reauth"] input[name="password"]', PASSWORD);
  await page.click('form[data-form="reauth"] button[type="submit"]');
  // Sign out everywhere ends this session too: back on the landing page, signed out.
  await page.waitForSelector('form[data-form="reauth"]', { state: 'detached' });
  await page.waitForFunction(() => !location.hash || location.hash === '#/' , null, { timeout: 10000 });
  const me = await page.evaluate(async () => (await fetch('/api/auth/me', { headers: { 'X-Requested-With': 'fetch' } })).status);
  assert.equal(me, 401, 'the browser session is gone');
});

test('deleting a board needs the same confirmation and then deletes it', async () => {
  await signIn();
  // A second board, so the first may go (an admin keeps at least one).
  await page.goto(`${BASE}/#/admin/b/${boardId}`);
  await page.waitForSelector('[data-action="delete-board"]');
  const cookieToken = await page.evaluate(async () => (await fetch('/api/admin/boards', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ name: 'Second board' }) })).status);
  assert.equal(cookieToken, 201);
  ageSessions();
  await page.click('[data-action="delete-board"]');
  await page.click('[data-action="confirm-yes"]');
  await page.waitForSelector('form[data-form="reauth"]');
  await page.fill('form[data-form="reauth"] input[name="password"]', PASSWORD);
  await page.click('form[data-form="reauth"] button[type="submit"]');
  await page.waitForURL(/#\/admin$/, { timeout: 10000 });
  await page.waitForSelector('.page-title');
  assert.doesNotMatch(await page.textContent('body'), /E2E board/);
});
