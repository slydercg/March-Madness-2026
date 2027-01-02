// Cloudflare entry point. The Worker serves the static client (web/, embedded at build
// time by scripts/embed-web.mjs) and sends API traffic to one SQLite-backed Durable Object, which runs the same Express
// app as the Node server against Durable Object storage.
import { DurableObject } from 'cloudflare:workers';
import * as Sentry from '@sentry/cloudflare';
import { handleAsNodeRequest } from 'cloudflare:node';
import { createServer } from 'node:http';
import { createApp, appLink } from '../../server/src/app.js';
import { createFeedService } from '../../server/src/services/feeds.js';
import { createMailer } from '../../server/src/services/mail.js';
import { createPushService } from '../../server/src/services/push.js';
import { hydrate } from '../../server/src/services/boards.js';
import { runBackup } from './backup.js';
import { staticHeaders, FRAMEABLE_PAGES } from '../../server/src/security/headers.js';
import { createBucketMedia, mediaHeaders, KEY_RE } from '../../server/src/services/media.js';
import { DoDatabase, migrate } from './do-sqlite.js';
import WEB_FILES from './web-files.js';

const APP_PORT = 8787;
const HOUSEKEEPING_MS = 3600e3;
// While games are live, wins should reach phones within minutes, not at the next hour.
const LIVE_PUSH_MS = 5 * 60e3;
const NUDGE_MS = 30e3; // housekeeping delay after a device registers for push
const DYNAMIC = /^\/(api(\/|$)|healthz$|ads\.txt$|\.well-known\/)/;
// A deploy replaces the Worker at once, but a Durable Object that is never idle (hourly alarm,
// steady polling) can keep running the previous version for a long time. The Worker stamps every
// request to the object with the version it was built from; an object built from another version
// restarts itself (once per version, so a restart that lands in the same old isolate cannot loop)
// and the Worker retries the request on the fresh instance. Responses carry the object's version.
const VERSION_HEADER = 'x-sp-version';
let abortedFor = null;

// The Node-compat HTTP server binds a virtual port once per isolate. A Durable Object
// can be evicted and rebuilt in the same isolate, so the server outlives any one
// instance and forwards to the app of the instance that is live now. The score-feed
// cache lives here too, so it survives that rebuild.
let currentApp = null;
let server = null;
let feeds = null;

// Error monitoring (Sentry). Off until SENTRY_DSN is set; errors only, no request bodies, no
// user identity. Express swallows its own errors into 500 responses, so the app's `report`
// hook forwards those (and client reports) to Sentry explicitly; the wrappers below catch
// everything outside Express (static serving, alarms, startup).
const sentryOptions = (env) => ({
  dsn: env.SENTRY_DSN || undefined,
  enabled: Boolean(env.SENTRY_DSN),
  environment: env.NODE_ENV || 'production',
  release: env.RELEASE || undefined,
  tracesSampleRate: 0,
  dataCollection: { userInfo: false, httpBodies: [], urlQueryParams: false },
});

function reportToSentry(err, context = {}) {
  const { client, stack, message, detail, level, ...rest } = context;
  // App diagnostics ("iOS app boot: …", "iOS app diagnostics") are information, not failures:
  // info-level messages, grouped by their text, so they never raise a high-priority alert.
  // The message prefix covers builds that predate the `level` field.
  const diagnostic = client && (level === 'info' || /^iOS app /.test(err?.message || ''));
  Sentry.withScope((scope) => {
    scope.setTag('source', client ? 'client' : 'server');
    if (client) scope.setTag('platform', rest.platform || 'web');
    if (rest.userId) scope.setTag('signed_in', 'yes');
    scope.setContext('request', Object.fromEntries(Object.entries(rest).filter(([k, v]) => v != null && k !== 'userId' && k !== 'userAgent')));
    if (rest.userAgent) scope.setContext('browser', { userAgent: rest.userAgent });
    if (diagnostic) {
      scope.setContext('diagnostic', { detail: detail || stack || null });
      scope.setFingerprint(['client-diagnostic', err.message]);
      // captureEvent, not captureMessage: the SDK attaches a synthetic stack trace to messages
      // and Sentry then titles the issue after the top frame ("Object.withScope") instead of the line.
      Sentry.captureEvent({ message: detail ? `${err.message} — ${detail}` : err.message, level: 'info' });
      return;
    }
    Sentry.captureException(err);
  });
}

class PoolDBBase extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = new DoDatabase(ctx.storage);
    ctx.blockConcurrencyWhile(async () => {
      migrate(this.db);
      if (!(await ctx.storage.getAlarm())) await ctx.storage.setAlarm(Date.now() + HOUSEKEEPING_MS);
    });
    feeds ??= createFeedService({ store: { get: (k) => ctx.storage.get(k), put: (k, v) => ctx.storage.put(k, v) } });
    // Email Service binding (wrangler.jsonc "send_email"). Absent locally: the mailer then logs.
    const mail = createMailer({ send: env.EMAIL ? (m) => env.EMAIL.send(m) : null });
    this.push = createPushService({ db: this.db, tournament: feeds });
    currentApp = createApp({ db: this.db, tournament: feeds, webRoot: null, mail, push: this.push, report: env.SENTRY_DSN ? reportToSentry : null,
      media: env.MEDIA ? createBucketMedia(env.MEDIA) : null,
      // Nightly backup health for /api/status: when it last ran, never what it holds.
      statusExtras: async (t) => {
        if (!env.BACKUPS) return [{ id: 'backups', name: 'Nightly backup', status: 'off', detail: 'Not configured on this server' }];
        const last = await ctx.storage.get('backup:last');
        const ageH = last ? (t.getTime() - Date.parse(last.at)) / 3600e3 : null;
        return [{ id: 'backups', name: 'Nightly backup', status: ageH == null || ageH > 36 ? 'degraded' : 'ok',
          detail: last ? null : 'No backup recorded yet', updatedAt: last ? last.at : null }];
      } });
    server ??= createServer((req, res) => currentApp(req, res)).listen(APP_PORT);
  }

  async fetch(request) {
    const mine = this.env.CF_VERSION_METADATA?.id || null;
    const want = request.headers.get(VERSION_HEADER);
    if (mine && want && want !== mine && abortedFor !== want) {
      abortedFor = want;
      console.warn(`[deploy] object runs ${mine}, Worker is ${want}: restarting`);
      this.ctx.abort(`restart for version ${want}`);
    }
    const res = await this.handle(request);
    const out = new Response(res.body, res);
    out.headers.set(VERSION_HEADER, mine || 'dev');
    return out;
  }

  async handle(request) {
    // Backup status, so the nightly job can be checked without R2 access (docs/BACKUPS.md).
    // Row counts only, never data.
    if (new URL(request.url).pathname === '/api/backups' && request.method === 'GET') {
      const last = (await this.ctx.storage.get('backup:last')) || null;
      return Response.json({ enabled: Boolean(this.env.BACKUPS), last }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const res = await handleAsNodeRequest(APP_PORT, request);
    // A device just turned notifications on: run housekeeping soon instead of at the next hourly
    // alarm, so a game already in progress is picked up (and the 5-minute live cadence starts)
    // within a minute rather than up to an hour later.
    if (request.method === 'POST' && new URL(request.url).pathname === '/api/push/devices' && res.ok) {
      try {
        const at = await this.ctx.storage.getAlarm();
        if (!at || at - Date.now() > NUDGE_MS) await this.ctx.storage.setAlarm(Date.now() + NUDGE_MS);
      } catch (e) { console.error('[push] alarm nudge', e?.message || e); }
    }
    return res;
  }

  // Housekeeping (setInterval on Node): purge expired sessions, WebAuthn flows and reset
  // tokens, then detect wins and deliver push notifications. Runs every 5 minutes while any
  // push-registered board has a game in progress, hourly otherwise.
  async alarm() {
    const t = new Date().toISOString();
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ? OR absolute_expires_at < ?').run(t, t);
    this.db.prepare('DELETE FROM webauthn_flows WHERE expires_at < ?').run(t);
    this.db.prepare('DELETE FROM password_resets WHERE expires_at < ?').run(t);
    this.db.prepare('DELETE FROM email_verifications WHERE expires_at < ?').run(t);
    this.db.prepare('DELETE FROM import_attempts WHERE at < ?').run(new Date(Date.now() - 7 * 86400e3).toISOString());
    this.db.prepare("DELETE FROM square_requests WHERE status <> 'pending' AND resolved_at < ?").run(new Date(Date.now() - 90 * 86400e3).toISOString());
    let next = HOUSEKEEPING_MS;
    try {
      await this.push.run(hydrate);
      if (await this.push.anyLive(hydrate)) next = LIVE_PUSH_MS;
    } catch (e) { console.error('[push]', e?.message || e); }
    // Email updates for participants (services/updates.js): same cadence as push.
    try {
      await currentApp.locals.updates.run(hydrate);
      if (next !== LIVE_PUSH_MS && await currentApp.locals.updates.anyLive(hydrate)) next = LIVE_PUSH_MS;
    } catch (e) { console.error('[updates]', e?.message || e); }
    // Pick'em reminder emails (services/pickem.js remind): hourly is enough, every window is a day.
    try { await currentApp.locals.pickem.remind(); }
    catch (e) { console.error('[pickem]', e?.message || e); }
    // Organizer onboarding notes (services/onboarding.js): a few in the first days after sign-up.
    try { await currentApp.locals.onboarding.run(hydrate); }
    catch (e) { console.error('[tips]', e?.message || e); }
    try {
      await this.backupIfDue();
    } catch (e) {
      console.error('[backup]', e?.message || e);
      if (this.env.SENTRY_DSN) reportToSentry(e, { path: 'alarm/backup' });
    }
    await this.ctx.storage.setAlarm(Date.now() + next);
  }

  // One backup per UTC day: the day is recorded in Durable Object storage once the upload
  // succeeds, so a failed night is retried by the next hourly alarm.
  async backupIfDue(force = false) {
    if (!this.env.BACKUPS) return null;
    const day = new Date().toISOString().slice(0, 10);
    if (!force && (await this.ctx.storage.get('backup:last_day')) === day) return null;
    const result = await this.backup();
    await this.ctx.storage.put('backup:last_day', day);
    return result;
  }

  async backup() {
    const result = await runBackup({ db: this.db, bucket: this.env.BACKUPS });
    await this.ctx.storage.put('backup:last', { at: result.created_at, key: result.key, bytes: result.bytes, tables: result.tables });
    console.log('[backup]', result.key, `${result.bytes} bytes`, JSON.stringify(result.tables), result.pruned ? `pruned ${result.pruned}` : '');
    return result;
  }
}

export const PoolDB = Sentry.instrumentDurableObjectWithSentry(sentryOptions, PoolDBBase);

export default Sentry.withSentry(sentryOptions, {
  async fetch(request, env) {
    const url = new URL(request.url);
    // www.playsquarespool.com → playsquarespool.com, same path and query, permanently.
    if (url.hostname.startsWith('www.')) {
      url.hostname = url.hostname.slice(4);
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    // Printed on the squares sheet's QR code: iPhones go to the App Store, the rest to sign-in.
    if (url.pathname === '/app') {
      const to = appLink(request.headers.get('user-agent'));
      return Response.redirect(to.startsWith('/') ? url.origin + to : to, 302);
    }
    // Uploaded files (sponsor logos) straight from R2, without a trip through the Durable Object.
    if (url.pathname.startsWith('/media/')) return serveMedia(request, url.pathname.slice(7), env);
    if (DYNAMIC.test(url.pathname)) {
      // One database for the whole app. Boards are isolated by id inside it, exactly as on Node.
      const stub = env.POOL_DB.get(env.POOL_DB.idFromName('main'));
      const want = env.CF_VERSION_METADATA?.id || '';
      const stamped = (r) => { const h = new Headers(r.headers); if (want) h.set(VERSION_HEADER, want); return new Request(r, { headers: h }); };
      let res = null;
      try { res = await stub.fetch(stamped(request.clone())); } catch (e) { console.warn('[deploy] first try failed, retrying once:', e?.message || e); }
      const got = res?.headers.get(VERSION_HEADER);
      // No answer (the object restarted mid-request) or an answer from another version: one retry
      // reaches the instance built from this deploy.
      if (!res || (want && got && got !== want && got !== 'dev')) res = await stub.fetch(stamped(request));
      return res;
    }
    return serveStatic(request, url.pathname, env);
  },
});

async function serveMedia(request, key, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  const f = env.MEDIA && KEY_RE.test(key) ? await createBucketMedia(env.MEDIA).get(key) : null;
  if (!f) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  return new Response(request.method === 'HEAD' ? null : f.body, { headers: mediaHeaders(f.type) });
}

const decoded = new Map();

function newNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

// Serves the embedded client with the same security headers the Node server sends.
function serveStatic(request, path, env = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  // Clean URLs for standalone pages: /privacy serves privacy.html.
  const key = path === '/' ? '/index.html' : (!WEB_FILES[path] && WEB_FILES[path + '.html'] ? path + '.html' : path);
  const file = WEB_FILES[key];
  const isHtml = key.endsWith('.html');
  // HTML gets a fresh CSP nonce on every response (see headers.js), so it is never cached
  // or revalidated: a 304 would pair a new nonce with an old body and block the scripts.
  const headers = new Headers(staticHeaders(isHtml ? { nonce: newNonce(), frameable: FRAMEABLE_PAGES.has(key) } : {}));
  if (!file) {
    headers.set('Content-Type', 'text/plain; charset=utf-8');
    return new Response('Not found', { status: 404, headers });
  }
  headers.set('Content-Type', file.type);
  if (isHtml) {
    headers.set('Cache-Control', 'no-store');
  } else {
    headers.set('ETag', file.etag);
    headers.set('Cache-Control', 'public, max-age=300');
    if (request.headers.get('If-None-Match') === file.etag) return new Response(null, { status: 304, headers });
  }
  if (!decoded.has(key)) decoded.set(key, Uint8Array.from(atob(file.b64), c => c.charCodeAt(0)));
  if (request.method === 'HEAD') return new Response(null, { headers });
  if (key === '/index.html' && env.ADSENSE_CLIENT) return new Response(withAdsenseTag(decoded.get(key), env.ADSENSE_CLIENT), { headers });
  return new Response(decoded.get(key), { headers });
}

// Google's AdSense snippet goes in the <head> of the website's pages, where Google looks for it
// to verify the site. Only the Worker adds it, so the copy of index.html bundled into the iOS app
// never carries it (Google's policy keeps AdSense out of app web views). docs/ADS.md.
const htmlText = new Map();
function withAdsenseTag(bytes, clientId) {
  if (!htmlText.has(clientId)) {
    const tag = `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(clientId)}" crossorigin="anonymous"></script>`;
    htmlText.set(clientId, new TextDecoder().decode(bytes).replace('<title>', tag + '\n  <title>'));
  }
  return htmlText.get(clientId);
}
