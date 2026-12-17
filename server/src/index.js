import { config } from './config.js';
import { openDb } from './db.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web');

const db = openDb();
const app = createApp({ db, webRoot: WEB_ROOT });

const server = app.listen(config.port, () => {
  console.log(`Squares Pool server on :${config.port} (${config.isProd ? 'production' : 'development'})`);
});

// Housekeeping: purge expired sessions and stale WebAuthn flows hourly.
setInterval(() => {
  const t = new Date().toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at < ? OR absolute_expires_at < ?').run(t, t);
  db.prepare('DELETE FROM webauthn_flows WHERE expires_at < ?').run(t);
}, 3600e3).unref();

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => { db.close(); process.exit(0); }));
}
