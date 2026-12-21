// Public service status: GET /api/status. Component health only, never data. The web app's
// #/status page reads it; an outside uptime monitor watches /healthz (docs/MONITORING.md).
import express from 'express';
import { config, now } from '../config.js';
import { EVENT_IDS, getEvent } from '../services/events.js';

const STALE_FEED_MS = 30 * 60e3;   // a feed last refreshed longer ago than this is "stale"
const SEVERITY = { ok: 0, off: 0, degraded: 1, down: 2 };

// Push health in one line: how many devices are registered and whether the last delivery
// failed. Counts only; never a token or a person. 'degraded' while messages are stuck.
function pushComponent(push) {
  if (!push?.enabled) return { id: 'push', name: 'Push notifications', status: 'off', detail: 'Not configured on this server' };
  let st;
  try { st = push.stats?.(); } catch { st = null; }
  if (!st) return { id: 'push', name: 'Push notifications', status: 'ok', detail: null };
  const parts = [`${st.devices} device${st.devices === 1 ? '' : 's'} registered`];
  if (st.failedDevices) parts.push(`${st.failedDevices} dropped`);
  if (st.pending) parts.push(`${st.pending} waiting`);
  if (st.lastSentAt) parts.push(`last sent ${st.lastSentAt.slice(0, 16).replace('T', ' ')} UTC`);
  const stuck = (st.pending > 0 || st.givenUp > 0) && st.lastError;
  if (stuck) parts.push(`last error ${st.lastError}`);
  return { id: 'push', name: 'Push notifications', status: stuck ? 'degraded' : 'ok', detail: parts.join(' · ') };
}

export function statusRoutes({ db, tournament, mail, push, extras = null }) {
  const r = express.Router();

  r.get('/status', async (_req, res) => {
    const t = now();
    const components = [];

    let database = 'ok';
    try { db.prepare('SELECT COUNT(*) AS n FROM boards').get(); } catch { database = 'down'; }
    components.push({ id: 'api', name: 'App and API', status: 'ok' });
    components.push({ id: 'database', name: 'Boards and accounts', status: database });

    // Live scores, one row per event in season. status() reads the cached feed; it never
    // forces a refresh, so this endpoint cannot be used to hammer ESPN.
    const seen = new Set();
    const feedIds = EVENT_IDS.filter(id => { const k = getEvent(id).endpoint || id; if (seen.has(k)) return false; seen.add(k); return true; });
    const feeds = await Promise.all(feedIds.map(async id => {
      const ev = getEvent(id);
      try {
        const s = await tournament.status(id);
        const freshAt = s.freshAt || s.updatedAt;
        const ageMs = freshAt ? t.getTime() - Date.parse(freshAt) : null;
        const stale = s.status === 'ok' && s.locked && ageMs != null && ageMs > STALE_FEED_MS;
        return {
          id: `scores:${id}`, name: `${ev.short} scores`, event: id,
          status: s.status === 'error' ? 'down' : s.status === 'degraded' || stale ? 'degraded' : 'ok',
          detail: s.status === 'projected' ? 'Schedule not published yet' : s.message,
          source: s.source || null, delayed: !!s.delayed,
          updatedAt: freshAt || null,
        };
      } catch {
        return { id: `scores:${id}`, name: `${ev.short} scores`, event: id, status: 'down', detail: 'Feed check failed', updatedAt: null };
      }
    }));
    components.push(...feeds);

    components.push({ id: 'email', name: 'Email (password reset, confirmations)', status: mail?.enabled ? 'ok' : 'off',
      detail: mail?.enabled ? null : 'Not configured on this server' });
    components.push(pushComponent(push));

    if (extras) {
      try { components.push(...(await extras(t))); }
      catch { components.push({ id: 'extras', name: 'Backups', status: 'degraded', detail: 'Status check failed' }); }
    }

    const worst = components.reduce((m, c) => Math.max(m, SEVERITY[c.status] ?? 1), 0);
    const overall = database === 'down' ? 'down' : worst >= 2 ? 'degraded' : worst === 1 ? 'degraded' : 'ok';
    res.set('Cache-Control', 'public, max-age=60');
    res.json({
      status: overall,
      checkedAt: t.toISOString(),
      notice: config.statusNotice || null,
      components,
    });
  });

  return r;
}
