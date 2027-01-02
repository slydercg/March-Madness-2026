import express from 'express';
import { z } from 'zod';
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { config, now } from '../config.js';
import { tx } from '../schema.js';
import { hashPassword, verifyPassword, dummyVerify, uuid, randomToken, sha256 } from '../security/crypto.js';
import {
  createSession, destroySession, destroyAllSessions, destroySessionById,
  listSessions, setSessionCookie, clearSessionCookie, markReauthenticated, REAUTH_MS,
} from '../security/sessions.js';
import { HttpError, requireUser, requireRecentAuth, validate, limiters, notFound, conflict, bad } from '../security/middleware.js';
import { BoardName, EventId } from '../services/boards.js';
import { DEFAULT_EVENT } from '../services/events.js';
import { passwordResetMessage, emailVerificationMessage, linkRequestMessage } from '../services/mail.js';

const COMMON = new Set(['password123', 'password1234', 'qwertyuiop', '1234567890', 'iloveyou12', 'marchmadness', 'basketball1', 'letmein123']);
const Password = z.string().min(10, 'Use at least 10 characters').max(200)
  .refine(p => !COMMON.has(p.toLowerCase()), 'That password is too common');
const Email = z.string().trim().toLowerCase().email('Enter a valid email').max(254);
const Client = z.enum(['web', 'native']).default('web');

const LOCK_AFTER = 8;            // failed attempts
const LOCK_MINUTES = 15;

export function authRoutes({ db, boards, captcha, mail, onboarding = null }) {
  const r = express.Router();

  const publicUser = u => ({
    id: u.id, email: u.email, displayName: u.display_name,
    isAdmin: boards.isAdminAnywhere(u.id), createdAt: u.created_at,
    emailVerified: Boolean(u.email_verified_at),
    tips: !u.tips_stopped_at,
    owner: config.ownerEmails.includes(String(u.email || '').toLowerCase()),
  });

  function startSession(req, res, user, client) {
    const token = createSession(db, user.id, client, req.get('user-agent'));
    if (client === 'native') return { user: publicUser(user), token };
    setSessionCookie(res, token);
    return { user: publicUser(user) };
  }

  // ── Email verification ──────────────────────────────────────────────────────
  // A 32-byte token, stored hashed, good for config.emailVerifyHours; the newest replaces
  // older ones. Sending never fails the request that asked for it: the account works
  // unverified, only sharing a board can be gated on it (config.requireVerifiedEmail).
  const verifyLink = token => `${config.publicOrigin}/#/verify/${token}`;

  async function sendVerification(user) {
    const token = randomToken(32);
    const t = now();
    tx(db, () => {
      db.prepare('DELETE FROM email_verifications WHERE user_id = ? OR expires_at < ?').run(user.id, t.toISOString());
      db.prepare('INSERT INTO email_verifications (token_hash, user_id, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .run(sha256(token), user.id, user.email, t.toISOString(), new Date(t.getTime() + config.emailVerifyHours * 3600e3).toISOString());
    });
    try {
      await mail.send(emailVerificationMessage({ to: user.email, link: verifyLink(token), hours: config.emailVerifyHours }));
    } catch (e) {
      console.error('[mail] verification send failed:', e?.message || e);
    }
  }

  // Public: the sign-up form asks whether to show the Turnstile check.
  r.get('/captcha', (_req, res) => res.json({ siteKey: captcha.siteKey }));

  r.post('/signup', limiters.auth, async (req, res) => {
    const body = validate(z.object({
      email: Email,
      password: Password,
      displayName: z.string().trim().min(1, 'Enter your name').max(60),
      client: Client,
      firstBoard: z.object({ name: BoardName, event: EventId.default(DEFAULT_EVENT) }).optional(),
      captchaToken: z.string().max(2048).optional(),
    }), req.body);
    if (!(await captcha.verify(body.captchaToken, req.ip))) {
      throw new HttpError(400, 'captcha', 'Please complete the human check and try again.');
    }
    // The first board must follow an event that hasn't started, checked before the account exists.
    if (body.firstBoard) await boards.assertOpen(body.firstBoard.event);
    const passwordHash = await hashPassword(body.password);
    const user = tx(db, () => {
      if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(body.email)) {
        throw conflict('An account with that email already exists. Try signing in.');
      }
      const id = uuid();
      db.prepare(`INSERT INTO users (id, email, display_name, password_hash, webauthn_user_id, created_at)
                  VALUES (?, ?, ?, ?, ?, ?)`)
        .run(id, body.email, body.displayName, passwordHash, randomToken(32), now().toISOString());
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    });
    if (body.firstBoard) boards.create(user.id, body.firstBoard.name, body.firstBoard.event);
    req.app.locals.stats?.count('signup'); req.app.locals.stats?.count(`signup:${body.client}`);
    if (body.firstBoard) req.app.locals.stats?.count('board.create');
    const out = startSession(req, res, user, body.client);
    await sendVerification(user);
    res.status(201).json(out);
  });

  // Confirms the address behind a link from the email. Works signed out (the link may open in
  // a different browser than the one that signed up) and never reveals which address it was.
  r.post('/verify', limiters.auth, (req, res) => {
    const { token } = validate(z.object({ token: z.string().min(20).max(100) }), req.body);
    const row = db.prepare('SELECT * FROM email_verifications WHERE token_hash = ?').get(sha256(token));
    if (!row || Date.parse(row.expires_at) < now().getTime()) {
      throw new HttpError(400, 'verify_invalid', 'That confirmation link has expired or was already used. Request a new one from Account.');
    }
    tx(db, () => {
      db.prepare('DELETE FROM email_verifications WHERE user_id = ?').run(row.user_id);
      // The token was minted for this exact address; a later change of email starts over.
      db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ? AND email = ? AND email_verified_at IS NULL')
        .run(now().toISOString(), row.user_id, row.email);
      db.prepare('INSERT INTO audit_log (board_id, user_id, action, detail, at) VALUES (NULL, ?, ?, NULL, ?)')
        .run(row.user_id, 'account.email_verified', now().toISOString());
    });
    res.json({ ok: true });
  });

  r.post('/verify/resend', limiters.verify, requireUser, async (req, res) => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (user.email_verified_at) return res.json({ ok: true, alreadyVerified: true });
    await sendVerification(user);
    res.json({ ok: true });
  });

  r.post('/login', limiters.auth, async (req, res) => {
    const body = validate(z.object({ email: Email, password: z.string().max(200), client: Client }), req.body);
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(body.email);
    const generic = new HttpError(401, 'unauthenticated', 'Email or password is incorrect.');
    if (!user) { await dummyVerify(body.password); throw generic; }
    if (user.locked_until && Date.parse(user.locked_until) > now().getTime()) {
      await dummyVerify(body.password);
      throw new HttpError(429, 'rate_limited', `Too many attempts. Try again in ${LOCK_MINUTES} minutes or use a passkey.`);
    }
    if (!(await verifyPassword(body.password, user.password_hash))) {
      const fails = user.failed_logins + 1;
      const lockUntil = fails >= LOCK_AFTER ? new Date(now().getTime() + LOCK_MINUTES * 60e3).toISOString() : null;
      db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?')
        .run(lockUntil ? 0 : fails, lockUntil, user.id);
      throw generic;
    }
    db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(user.id);
    res.json(startSession(req, res, user, body.client));
  });

  // ── Password change and sessions ────────────────────────────────────────────
  // Changing the password ends every other session and rotates this one: the caller gets a
  // fresh token (or cookie), so a token captured earlier is useless afterwards.
  r.post('/password', limiters.auth, requireUser, async (req, res) => {
    const body = validate(z.object({ currentPassword: z.string().max(200), newPassword: Password, client: Client }), req.body);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!(await verifyPassword(body.currentPassword, user.password_hash))) {
      throw new HttpError(401, 'unauthenticated', 'Your current password is incorrect.');
    }
    if (body.currentPassword === body.newPassword) throw bad('Choose a password you have not used here before.', { newPassword: 'Same as the current password' });
    const passwordHash = await hashPassword(body.newPassword);
    tx(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?').run(passwordHash, user.id);
      destroyAllSessions(db, user.id);
      db.prepare('INSERT INTO audit_log (board_id, user_id, action, detail, at) VALUES (NULL, ?, ?, NULL, ?)')
        .run(user.id, 'account.password_change', now().toISOString());
    });
    res.json(startSession(req, res, user, body.client));
  });

  r.get('/sessions', requireUser, (req, res) => {
    res.json({ sessions: listSessions(db, req.user.id, req.session.id) });
  });

  r.delete('/sessions/:id', requireUser, (req, res) => {
    const wasCurrent = req.session.id === req.params.id;
    if (!destroySessionById(db, req.user.id, req.params.id)) throw notFound('Session not found.');
    if (wasCurrent) clearSessionCookie(res);
    res.json({ ok: true, current: wasCurrent });
  });

  // ── Password reset ──────────────────────────────────────────────────────────
  // Always 200, same timing shape, whether or not the address has an account: this
  // endpoint must not say which emails exist. The token is random, stored hashed, good
  // for one use within config.passwordResetMinutes, and the newest request replaces older ones.
  const resetLink = token => `${config.publicOrigin}/#/reset/${token}`;

  r.post('/forgot', limiters.forgot, async (req, res) => {
    const { email } = validate(z.object({ email: Email }), req.body);
    const user = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email);
    if (user) {
      const token = randomToken(32);
      const t = now();
      tx(db, () => {
        db.prepare('DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?').run(user.id, t.toISOString());
        db.prepare('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
          .run(sha256(token), user.id, t.toISOString(), new Date(t.getTime() + config.passwordResetMinutes * 60e3).toISOString());
      });
      try {
        await mail.send(passwordResetMessage({ to: user.email, link: resetLink(token), minutes: config.passwordResetMinutes }));
      } catch (e) {
        console.error('[mail] password reset send failed:', e?.message || e);
      }
    } else {
      await dummyVerify(email); // keep the response time similar
    }
    res.json({ ok: true });
  });

  // Find a board (docs/API.md): someone who lost their invite types the organizer's email, and we
  // tell the organizer (never the asker) so they can forward the share link. The response is the
  // same whether or not the address runs a board; each organizer gets at most a few notes a day;
  // the asker's text is passed on as plain text, never as a link they could phish with.
  const FIND_PER_DAY = 3;
  r.post('/find-board', limiters.find, async (req, res) => {
    const body = validate(z.object({
      organizerEmail: Email,
      name: z.string().trim().min(1, 'Tell them who you are').max(60),
      contact: z.string().trim().max(120).optional(),
      message: z.string().trim().max(300).optional(),
      captchaToken: z.string().max(2048).optional(),
    }), req.body);
    if (!(await captcha.verify(body.captchaToken, req.ip))) {
      throw new HttpError(400, 'captcha', 'Please complete the human check and try again.');
    }
    const t = now();
    const orgHash = sha256(body.organizerEmail);
    const clean = (s) => (s || '').replace(/https?:\/\/\S+/gi, '[link removed]').replace(/\s+/g, ' ').trim();
    const sent = db.prepare('SELECT COUNT(*) AS n FROM link_requests WHERE organizer_hash = ? AND created_at > ?')
      .get(orgHash, new Date(t.getTime() - 24 * 3600e3).toISOString()).n;
    db.prepare('INSERT INTO link_requests (id, organizer_hash, requester_name, requester_contact, message, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(uuid(), orgHash, clean(body.name), clean(body.contact) || null, clean(body.message) || null, t.toISOString());
    const organizer = db.prepare(`SELECT u.id, u.email FROM users u
                                  WHERE u.email = ? AND u.email_verified_at IS NOT NULL
                                    AND EXISTS (SELECT 1 FROM board_admins a WHERE a.user_id = u.id)`).get(body.organizerEmail);
    if (organizer && sent < FIND_PER_DAY) {
      try {
        await mail.send(linkRequestMessage({ to: organizer.email, name: clean(body.name), contact: clean(body.contact), message: clean(body.message), boardsLink: `${config.publicOrigin}/#/boards` }));
      } catch (e) {
        console.error('[mail] link request send failed:', e?.message || e);
      }
    } else {
      await dummyVerify(body.organizerEmail); // keep the response time similar
    }
    res.json({ ok: true });
  });

  function liveReset(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const row = db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(sha256(token));
    if (!row || row.used_at || Date.parse(row.expires_at) < now().getTime()) return null;
    return row;
  }

  // Lets the reset page say "this link has expired" before asking for a new password.
  r.get('/reset/:token', limiters.auth, (req, res) => {
    res.json({ valid: Boolean(liveReset(req.params.token)) });
  });

  r.post('/reset', limiters.auth, async (req, res) => {
    const body = validate(z.object({ token: z.string().max(100), password: Password, client: Client }), req.body);
    const row = liveReset(body.token);
    if (!row) throw new HttpError(400, 'reset_invalid', 'That reset link has expired or was already used. Request a new one.');
    const passwordHash = await hashPassword(body.password);
    const user = tx(db, () => {
      db.prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ?').run(now().toISOString(), row.token_hash);
      db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?').run(passwordHash, row.user_id);
      destroyAllSessions(db, row.user_id); // whoever had the old password is signed out everywhere
      db.prepare('INSERT INTO audit_log (board_id, user_id, action, detail, at) VALUES (NULL, ?, ?, NULL, ?)')
        .run(row.user_id, 'account.password_reset', now().toISOString());
      return db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
    });
    res.json(startSession(req, res, user, body.client));
  });

  r.post('/logout', (req, res) => {
    if (req.session) destroySession(db, req.session.tokenHash);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // Step-up confirmation (docs/SECURITY.md): prove the session's owner again with the password
  // (or a passkey, below) before a destructive action; good for REAUTH_MS on this session only.
  r.post('/reauth', limiters.auth, requireUser, async (req, res) => {
    const { password } = validate(z.object({ password: z.string().max(200) }), req.body);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!(await verifyPassword(password, user.password_hash))) {
      throw new HttpError(401, 'unauthenticated', 'Password is incorrect.');
    }
    markReauthenticated(db, req.session.tokenHash);
    res.json({ ok: true, until: new Date(now().getTime() + REAUTH_MS).toISOString() });
  });

  r.post('/logout-all', requireRecentAuth, (req, res) => {
    destroyAllSessions(db, req.user.id);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // Organizer tips (services/onboarding.js): the switch on the Account page and the stop link.
  r.post('/tips', requireUser, (req, res) => {
    const { enabled } = validate(z.object({ enabled: z.boolean() }), req.body);
    onboarding?.setEnabled(req.user.id, enabled);
    res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
  });
  r.post('/tips/stop', limiters.auth, (req, res) => {
    const out = onboarding?.stop(req.body?.token);
    if (!out) throw notFound('That link is not valid any more.');
    res.json(out);
  });

  r.get('/me', requireUser, (req, res) => {
    res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
  });

  // App Store Review Guideline 5.1.1(v): in-app account deletion.
  r.delete('/account', limiters.auth, requireUser, async (req, res) => {
    const { password } = validate(z.object({ password: z.string().max(200) }), req.body);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!(await verifyPassword(password, user.password_hash))) {
      throw new HttpError(401, 'unauthenticated', 'Password is incorrect.');
    }
    tx(db, () => {
      // Boards where this user is the only admin are deleted with the account;
      // boards with a co-admin carry on under the co-admin.
      const solo = db.prepare(`SELECT board_id FROM board_admins a WHERE user_id = ?
        AND (SELECT COUNT(*) FROM board_admins b WHERE b.board_id = a.board_id) = 1`).all(user.id);
      for (const { board_id } of solo) db.prepare('DELETE FROM boards WHERE id = ?').run(board_id);
      db.prepare('DELETE FROM users WHERE id = ?').run(user.id); // cascades sessions, passkeys, memberships
      db.prepare('INSERT INTO audit_log (board_id, user_id, action, detail, at) VALUES (NULL, NULL, ?, ?, ?)')
        .run('account.delete', JSON.stringify({ boardsDeleted: solo.length }), now().toISOString());
    });
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // ── Passkeys (WebAuthn). On iOS these are Face ID / Touch ID backed. ──────────
  // Web passkeys carry the page origin; native iOS (ASAuthorization) carries https://<rpID>.
  const expectedOrigins = [...new Set([config.publicOrigin, `https://${config.rpID}`])];
  const flowTtlMs = 5 * 60e3;

  function saveFlow(kind, challenge, userId = null) {
    const id = randomToken(16);
    db.prepare('DELETE FROM webauthn_flows WHERE expires_at < ?').run(now().toISOString());
    db.prepare('INSERT INTO webauthn_flows (id, user_id, challenge, kind, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, userId, challenge, kind, new Date(now().getTime() + flowTtlMs).toISOString());
    return id;
  }
  function takeFlow(id, kind) {
    const row = db.prepare('SELECT * FROM webauthn_flows WHERE id = ? AND kind = ?').get(String(id), kind);
    if (row) db.prepare('DELETE FROM webauthn_flows WHERE id = ?').run(row.id); // single use
    if (!row || Date.parse(row.expires_at) < now().getTime()) {
      throw new HttpError(400, 'validation', 'That passkey request expired. Please try again.');
    }
    return row;
  }

  r.post('/passkey/register/options', requireUser, async (req, res) => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const existing = db.prepare('SELECT id, transports FROM passkeys WHERE user_id = ?').all(user.id);
    const options = await generateRegistrationOptions({
      rpName: config.rpName,
      rpID: config.rpID,
      userName: user.email,
      userDisplayName: user.display_name,
      userID: Buffer.from(user.webauthn_user_id, 'base64url'),
      attestationType: 'none',
      excludeCredentials: existing.map(p => ({ id: p.id, transports: p.transports ? JSON.parse(p.transports) : undefined })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const flowId = saveFlow('register', options.challenge, user.id);
    res.json({ ...options, flowId });
  });

  r.post('/passkey/register/verify', requireUser, async (req, res) => {
    const body = validate(z.object({
      flowId: z.string().max(64), response: z.any(), nickname: z.string().trim().max(40).optional(),
    }), req.body);
    const flow = takeFlow(body.flowId, 'register');
    if (flow.user_id !== req.user.id) throw new HttpError(400, 'validation', 'Passkey request mismatch.');
    let v;
    try {
      v = await verifyRegistrationResponse({
        response: body.response,
        expectedChallenge: flow.challenge,
        expectedOrigin: expectedOrigins,
        expectedRPID: config.rpID,
        requireUserVerification: true,
      });
    } catch {
      throw new HttpError(400, 'validation', 'Passkey could not be verified.');
    }
    if (!v.verified || !v.registrationInfo) throw new HttpError(400, 'validation', 'Passkey could not be verified.');
    const { credential } = v.registrationInfo;
    const t = now().toISOString();
    db.prepare(`INSERT INTO passkeys (id, user_id, public_key, counter, transports, nickname, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(credential.id, req.user.id, Buffer.from(credential.publicKey), credential.counter,
        JSON.stringify(credential.transports || []), body.nickname || 'Passkey', t);
    res.status(201).json({ ok: true, passkey: { id: credential.id, nickname: body.nickname || 'Passkey', createdAt: t } });
  });

  r.post('/passkey/login/options', limiters.auth, async (_req, res) => {
    // Discoverable credentials: no allowCredentials, so we never reveal which emails exist.
    const options = await generateAuthenticationOptions({ rpID: config.rpID, userVerification: 'required' });
    res.json({ options, flowId: saveFlow('login', options.challenge) });
  });

  // Shared by sign-in and step-up: checks the assertion against the stored passkey and returns
  // its row (counter already bumped). Throws the same generic 401 for every failure.
  async function verifyPasskeyAssertion(body) {
    const flow = takeFlow(body.flowId, 'login');
    const credId = typeof body.response?.id === 'string' ? body.response.id : '';
    const pk = db.prepare('SELECT * FROM passkeys WHERE id = ?').get(credId);
    const fail = new HttpError(401, 'unauthenticated', 'That passkey is not recognised.');
    if (!pk) throw fail;
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: body.response,
        expectedChallenge: flow.challenge,
        expectedOrigin: expectedOrigins,
        expectedRPID: config.rpID,
        requireUserVerification: true,
        credential: {
          id: pk.id, publicKey: new Uint8Array(pk.public_key), counter: pk.counter,
          transports: pk.transports ? JSON.parse(pk.transports) : undefined,
        },
      });
    } catch { throw fail; }
    if (!v.verified) throw fail;
    db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?')
      .run(v.authenticationInfo.newCounter, now().toISOString(), pk.id);
    return pk;
  }

  r.post('/passkey/login/verify', limiters.auth, async (req, res) => {
    const body = validate(z.object({ flowId: z.string().max(64), response: z.any(), client: Client }), req.body);
    const pk = await verifyPasskeyAssertion(body);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(pk.user_id);
    db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(user.id);
    res.json(startSession(req, res, user, body.client));
  });

  // Step-up with a passkey: same ceremony as sign-in (options from /passkey/login/options), but
  // the passkey must belong to the signed-in account and the session is marked instead of replaced.
  r.post('/passkey/reauth/verify', limiters.auth, requireUser, async (req, res) => {
    const body = validate(z.object({ flowId: z.string().max(64), response: z.any() }), req.body);
    const pk = await verifyPasskeyAssertion(body);
    if (pk.user_id !== req.user.id) throw new HttpError(401, 'unauthenticated', 'That passkey belongs to a different account.');
    markReauthenticated(db, req.session.tokenHash);
    res.json({ ok: true, until: new Date(now().getTime() + REAUTH_MS).toISOString() });
  });

  r.get('/passkeys', requireUser, (req, res) => {
    res.json({
      passkeys: db.prepare(`SELECT id, nickname, created_at AS createdAt, last_used_at AS lastUsedAt
                            FROM passkeys WHERE user_id = ? ORDER BY created_at`).all(req.user.id),
    });
  });

  r.delete('/passkeys/:id', requireUser, (req, res) => {
    const out = db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    if (!out.changes) throw notFound('Passkey not found.');
    res.json({ ok: true });
  });

  return r;
}
