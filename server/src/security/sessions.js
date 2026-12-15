import { config, now } from '../config.js';
import { randomToken, sha256 } from './crypto.js';

const DAY = 86400e3;
export const COOKIE = config.isProd ? '__Host-sid' : 'sid';

export function createSession(db, userId, kind) {
  const token = randomToken(32);
  const t = now().getTime();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, kind, created_at, expires_at, absolute_expires_at, last_seen_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    sha256(token), userId, kind, new Date(t).toISOString(),
    new Date(t + config.sessionDays * DAY).toISOString(),
    new Date(t + config.sessionAbsoluteDays * DAY).toISOString(),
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
  return { tokenHash: hash, userId: row.user_id, kind: row.kind };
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
