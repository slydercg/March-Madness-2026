import { config, now } from '../config.js';
import { randomToken, sha256 } from './crypto.js';

const DAY = 86400e3;
export const COOKIE = config.isProd ? '__Host-sid' : 'sid';

export function createSession(db, userId, kind, userAgent = null) {
  const token = randomToken(32);
  const t = now().getTime();
  db.prepare(`INSERT INTO sessions (id, token_hash, user_id, kind, user_agent, created_at, expires_at, absolute_expires_at, last_seen_at, reauth_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    randomToken(8), sha256(token), userId, kind, userAgent ? String(userAgent).slice(0, 200) : null,
    new Date(t).toISOString(),
    new Date(t + config.sessionDays * DAY).toISOString(),
    new Date(t + config.sessionAbsoluteDays * DAY).toISOString(),
    new Date(t).toISOString(),
    new Date(t).toISOString(),
  );
  return token;
}

/** Look up a session; slide the idle expiry at most once an hour. */
export function resolveSession(db, token) {
  if (!token || token.length > 100) return null;
  const hash = sha256(token);
  const row = db.prepare(`SELECT s.*, u.email, u.display_name FROM sessions s JOIN users u ON u.id = s.user_id
                          WHERE s.token_hash = ?`).get(hash);
  if (!row) return null;
  const t = now().getTime();
  if (t > Date.parse(row.expires_at) || t > Date.parse(row.absolute_expires_at)) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    return null;
  }
  if (t - Date.parse(row.last_seen_at) > 3600e3) {
    const exp = Math.min(t + config.sessionDays * DAY, Date.parse(row.absolute_expires_at));
    db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?')
      .run(new Date(t).toISOString(), new Date(exp).toISOString(), hash);
  }
  return { id: row.id, tokenHash: hash, userId: row.user_id, kind: row.kind, reauthAt: row.reauth_at || row.created_at };
}

// Step-up confirmation: destructive actions need the session to have proved its owner (sign-in,
// password or passkey) within this window. Sign-in counts, so the first minutes after logging
// in never prompt again.
export const REAUTH_MS = 5 * 60e3;
export function recentlyAuthenticated(session, at = now()) {
  return !!session && at.getTime() - Date.parse(session.reauthAt) <= REAUTH_MS;
}
export function markReauthenticated(db, tokenHash) {
  db.prepare('UPDATE sessions SET reauth_at = ? WHERE token_hash = ?').run(now().toISOString(), tokenHash);
}

/** Every live session of a user, newest activity first, without token hashes. */
export function listSessions(db, userId, currentId = null) {
  const t = now().toISOString();
  return db.prepare(`SELECT id, kind, user_agent, created_at, last_seen_at FROM sessions
                     WHERE user_id = ? AND expires_at > ? AND absolute_expires_at > ?
                     ORDER BY last_seen_at DESC`).all(userId, t, t)
    .map(s => ({
      id: s.id, kind: s.kind, device: describeDevice(s.kind, s.user_agent),
      createdAt: s.created_at, lastSeenAt: s.last_seen_at, current: s.id === currentId,
    }));
}

/** Revoke one of the user's sessions by public id; true when something was deleted. */
export function destroySessionById(db, userId, id) {
  return db.prepare('DELETE FROM sessions WHERE user_id = ? AND id = ?').run(userId, String(id)).changes > 0;
}

/** Keep the user's current session, end every other one. */
export function destroyOtherSessions(db, userId, keepTokenHash) {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, keepTokenHash);
}

/** "Safari on iPhone", "Chrome on Windows", "Squares Pool app". Coarse on purpose. */
export function describeDevice(kind, ua) {
  if (kind === 'native') return 'Squares Pool app';
  if (!ua) return 'Web browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : null;
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) || /CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return os ? `${browser} on ${os}` : browser;
}

export function destroySession(db, tokenHash) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function destroyAllSessions(db, userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function setSessionCookie(res, token) {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: config.sessionDays * DAY,
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(COOKIE, { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/' });
}

export function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
