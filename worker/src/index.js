// Cloudflare entry point. The Worker serves the static client from Workers Assets and
// sends API traffic to one SQLite-backed Durable Object, which runs the same Express
// app as the Node server against Durable Object storage.
import { DurableObject } from 'cloudflare:workers';
import { handleAsNodeRequest } from 'cloudflare:node';
import { createServer } from 'node:http';
import { createApp } from '../../server/src/app.js';
import { createFeedService } from '../../server/src/services/feeds.js';
import { staticHeaders } from '../../server/src/security/headers.js';
import { DoDatabase, migrate } from './do-sqlite.js';

const APP_PORT = 8787;
const HOUSEKEEPING_MS = 3600e3;
const DYNAMIC = /^\/(api(\/|$)|healthz$|\.well-known\/)/;

// The Node-compat HTTP server binds a virtual port once per isolate. A Durable Object
// can be evicted and rebuilt in the same isolate, so the server outlives any one
// instance and forwards to the app of the instance that is live now. The score-feed
// cache lives here too, so it survives that rebuild.
let currentApp = null;
let server = null;
let feeds = null;

export class PoolDB extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = new DoDatabase(ctx.storage);
    ctx.blockConcurrencyWhile(async () => {
      migrate(this.db);
      if (!(await ctx.storage.getAlarm())) await ctx.storage.setAlarm(Date.now() + HOUSEKEEPING_MS);
    });
    feeds ??= createFeedService();
    currentApp = createApp({ db: this.db, tournament: feeds, webRoot: null });
    server ??= createServer((req, res) => currentApp(req, res)).listen(APP_PORT);
  }

  fetch(request) {
    return handleAsNodeRequest(APP_PORT, request);
  }

  // Hourly: purge expired sessions and stale WebAuthn flows (setInterval on Node).
  async alarm() {
    const t = new Date().toISOString();
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ? OR absolute_expires_at < ?').run(t, t);
    this.db.prepare('DELETE FROM webauthn_flows WHERE expires_at < ?').run(t);
    await this.ctx.storage.setAlarm(Date.now() + HOUSEKEEPING_MS);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (DYNAMIC.test(url.pathname)) {
      // One database for the whole app. Boards are isolated by id inside it, exactly as on Node.
      return env.POOL_DB.get(env.POOL_DB.idFromName('main')).fetch(request);
    }
    const asset = await env.ASSETS.fetch(request);
    const res = new Response(asset.body, asset);
    for (const [k, v] of Object.entries(staticHeaders())) res.headers.set(k, v);
    const path = url.pathname;
    res.headers.set('Cache-Control', path === '/' || path.endsWith('.html') ? 'no-cache' : 'public, max-age=300');
    return res;
  },
};
