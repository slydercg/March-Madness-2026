import { config } from './config.js';
import { openDb } from './db.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { hydrate } from './services/boards.js';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web');

const db = openDb();
const app = createApp({ db, webRoot: WEB_ROOT });

const server = app.listen(config.port, () => {
  console.log(`Squares Pool server on :${config.port} (${config.isProd ? 'production' : 'development'})`);
});

// Housekeeping: purge expired sessions, stale WebAuthn flows and reset tokens hourly,
// then look for new wins and deliver pending push notifications.
setInterval(() => {
  const t = new Date().toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at < ? OR absolute_expires_at < ?').run(t, t);
  db.prepare('DELETE FROM webauthn_flows WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM password_resets WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM email_verifications WHERE expires_at < ?').run(t);
  app.locals.push.run(hydrate).catch(e => console.error('[push]', e?.message || e));
  app.locals.updates.run(hydrate).catch(e => console.error('[updates]', e?.message || e));
  app.locals.pickem.remind().catch(e => console.error('[pickem]', e?.message || e));
  app.locals.onboarding.run(hydrate).catch(e => console.error('[tips]', e?.message || e));
}, 3600e3).unref();

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => { db.close(); process.exit(0); }));
}
