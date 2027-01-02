import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { config } from '../config.js';
import { COOKIE, readCookie, resolveSession, recentlyAuthenticated, REAUTH_MS } from './sessions.js';

export class HttpError extends Error {
  constructor(status, code, message, fields) {
    super(message || code);
    this.status = status; this.code = code; this.fields = fields;
  }
}
export const bad = (message, fields) => new HttpError(400, 'validation', message, fields);
export const forbidden = (m = 'You do not have access to this.') => new HttpError(403, 'forbidden', m);
export const notFound = (m = 'Not found.') => new HttpError(404, 'not_found', m);
export const conflict = m => new HttpError(409, 'conflict', m);
export const locked = m => new HttpError(423, 'locked', m);

/** Attach req.session / req.user if a valid cookie or bearer token is present. */
export function authenticate(db) {
  return (req, _res, next) => {
    const auth = req.headers.authorization;
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null;
    const token = bearer || readCookie(req, COOKIE);
    const s = token ? resolveSession(db, token) : null;
    if (s) {
      req.session = s;
      req.authVia = bearer ? 'bearer' : 'cookie';
      req.user = db.prepare('SELECT id, email, display_name, created_at, email_verified_at FROM users WHERE id = ?').get(s.userId);
    }
    next();
  };
}

export function requireUser(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'unauthenticated', 'Please sign in.'));
  next();
}

/**
 * Step-up confirmation for destructive actions: the session must have proved its owner within
 * REAUTH_MS (sign-in, POST /auth/reauth with the password, or a passkey). The client treats the
 * `reauth` code as "ask again", not "signed out".
 */
/** The owner-only pages (ad stats, the funnel): signed in and listed in OWNER_EMAILS, else a 404. */
export function requireOwner(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'unauthenticated', 'Please sign in.'));
  if (!config.ownerEmails.includes(String(req.user.email || '').toLowerCase())) return next(new HttpError(404, 'not_found', 'Not found.'));
  next();
}

export const reauthRequired = () => new HttpError(401, 'reauth', `Confirm it’s you to continue (password or passkey, once every ${REAUTH_MS / 60e3} minutes).`);
export function requireRecentAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'unauthenticated', 'Please sign in.'));
  if (!recentlyAuthenticated(req.session)) return next(reauthRequired());
  next();
}

/**
 * CSRF defence for cookie sessions: mutating requests need a custom header (which a
 * cross-site form cannot set without a CORS preflight we never approve), a JSON or
 * multipart body, and — when the browser sends one — an allow-listed Origin.
 * Bearer-token requests are not CSRF-able (no ambient credential) but get the same checks.
 */
export function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-requested-with') !== 'fetch') return next(new HttpError(403, 'csrf', 'Request blocked.'));
  const origin = req.get('origin');
  if (origin && origin !== config.publicOrigin && !config.allowedOrigins.includes(origin)) {
    return next(new HttpError(403, 'csrf', 'Request blocked.'));
  }
  const ct = (req.get('content-type') || '').toLowerCase();
  const hasBody = Number(req.get('content-length') || 0) > 0 || req.get('transfer-encoding');
  if (hasBody && !ct.startsWith('application/json') && !ct.startsWith('multipart/form-data')) {
    return next(new HttpError(403, 'csrf', 'Request blocked.'));
  }
  next();
}

const limitHandler = (_req, _res, next) =>
  next(new HttpError(429, 'rate_limited', 'Too many requests. Please wait a moment and try again.'));

// Created on first use, not at import: Workers forbid timers in global scope and the
// in-memory store starts one. On Cloudflare they live in the single PoolDB instance.
const LIMITS = {
  api: { windowMs: 60e3, limit: 300 },
  auth: { windowMs: 15 * 60e3, limit: 20 },
  share: { windowMs: 60e3, limit: 60 },
  import: { windowMs: 60 * 60e3, limit: 10 },
  forgot: { windowMs: 60 * 60e3, limit: 5 },   // reset emails per IP per hour
  push: { windowMs: 60e3, limit: 30 },
  report: { windowMs: 60e3, limit: 10 },       // client error reports per IP per minute
  ads: { windowMs: 60e3, limit: 60 },          // ad impression/tap beacons per IP per minute
  upload: { windowMs: 60 * 60e3, limit: 30 },  // logo uploads per IP per hour
  request: { windowMs: 15 * 60e3, limit: 10 }, // square requests per IP per 15 minutes
  find: { windowMs: 60 * 60e3, limit: 5 },     // "ask for the link" notes per IP per hour
  verify: { windowMs: 60 * 60e3, limit: 5 },   // verification emails per IP per hour
  post: { windowMs: 15 * 60e3, limit: 20 },    // comments per IP per 15 minutes
  sidepot: { windowMs: 15 * 60e3, limit: 10 }, // side-pot guesses per IP per 15 minutes
  subscribe: { windowMs: 60 * 60e3, limit: 5 },// email-update sign-ups per IP per hour
  group: { windowMs: 60e3, limit: 30 },        // group standings page loads per IP per minute
  pickem: { windowMs: 15 * 60e3, limit: 40 },  // pick'em submissions per IP per 15 minutes
  views: { windowMs: 60e3, limit: 20 },        // page-view batches per IP per minute
};
// Signed-in requests count against the account, not the address: a family on one Wi-Fi or a
// bar full of players on one network do not share a bucket, and one account cannot reset its
// own by changing networks. Anonymous requests still count per IP (IPv6 by /56 subnet).
// The `api` and `auth` limiters run before authentication, so they are always per IP.
export function limitKey(req) {
  return req.user ? `u:${req.user.id}` : ipKeyGenerator(req.ip);
}
const made = {};
export const limiters = Object.fromEntries(Object.keys(LIMITS).map(name => [name, (req, res, next) => {
  // Limiters are built on first use so tests never share counters; tell the library that is intended.
  made[name] ??= rateLimit({ ...LIMITS[name], keyGenerator: limitKey, standardHeaders: 'draft-8', legacyHeaders: false, handler: limitHandler, validate: { creationStack: false } });
  return made[name](req, res, next);
}]));

export function validate(schema, value) {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const fields = {};
  for (const issue of r.error.issues) fields[issue.path.join('.') || '_'] ??= issue.message;
  throw bad('Please check the highlighted fields.', fields);
}

/**
 * Final error handler. `report(err, req)` is called for every unexpected (non-HTTP) error so the
 * host can forward it to error monitoring; it must never throw and never see request bodies.
 */
export function errorHandler(err, req, res, _next) {
  return handleError(err, req, res, req.app?.locals?.report);
}

export function handleError(err, req, res, report) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.code, message: err.message, ...(err.fields && { fields: err.fields }) });
  }
  if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'validation', message: 'That upload is too large.' });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'validation', message: 'Malformed request body.' });
  }
  // Never echo internals to the client; log without request bodies (may hold passwords).
  console.error(`[error] ${req.method} ${req.path}:`, err?.stack || err);
  try { report?.(err, { method: req.method, path: req.path, userId: req.user?.id || null }); } catch { /* monitoring must not break the response */ }
  res.status(500).json({ error: 'server', message: 'Something went wrong.' });
}
