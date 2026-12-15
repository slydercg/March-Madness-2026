import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config, now } from '../config.js';
import { secureShuffle } from '../security/crypto.js';
import { requireUser, validate, limiters, notFound, bad, HttpError } from '../security/middleware.js';
import { BoardName, Grid, Digits, Payouts, EventId } from '../services/boards.js';
import { computeBoardResults, buildActivity } from '../services/pool.js';
import { EVENT_IDS, DEFAULT_EVENT, getEvent } from '../services/events.js';
import { importBoardImage, sniffImageType, ImportError } from '../services/boardImport.js';

const shareUrl = token => `${config.publicOrigin}/#/s/${token}`;

export function boardRoutes({ db, boards, tournament }) {
  const r = express.Router();

  async function summary(b, role) {
    const l = await boards.isLocked(b);
    return {
      id: b.id, name: b.name, season: b.season, event: b.event, seasonLabel: b.seasonLabel,
      role, locked: l.locked, tipoff: l.tipoff, updatedAt: b.updatedAt,
    };
  }

  async function view(board, role) {
    const t = await tournament.get(board.event, board.season);
    const { locked, tipoff } = await boards.isLocked(board);
    const event = await tournament.describe(board.event, board.season);
    const computed = computeBoardResults(board, t.games);
    const auditRows = db.prepare('SELECT action, at FROM audit_log WHERE board_id = ? ORDER BY id DESC LIMIT 100').all(board.id);
    return {
      board: {
        id: board.id, name: board.name, season: board.season, event: board.event,
        seasonLabel: board.seasonLabel, locked, tipoff,
        grid: board.grid, winDigits: board.winDigits, loseDigits: board.loseDigits,
        payouts: board.payouts, updatedAt: board.updatedAt,
      },
      role,
      ...computed,
      activity: buildActivity(computed.results, auditRows, tipoff, now().getTime(), event.startWord),
      event,
      games: t.games,
      rounds: t.rounds,
      feed: { source: t.source, updatedAt: t.updatedAt, partial: t.partial || t.stale },
      tournamentUpdatedAt: t.updatedAt,
    };
  }

  // ── Public tournament feed ───────────────────────────────────────────────
  r.get('/tournament', async (req, res) => {
    const { event, season } = validate(z.object({
      event: EventId.default(DEFAULT_EVENT),
      season: z.coerce.number().int().min(2000).max(2100).optional(),
    }), req.query);
    res.set('Cache-Control', 'public, max-age=15');
    res.json(await tournament.get(event, season));
  });

  r.get('/events', async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ events: await Promise.all(EVENT_IDS.map(id => tournament.describe(id, getEvent(id).currentSeason(now())))) });
  });

  // ── Participant (read-only) ──────────────────────────────────────────────
  r.get('/boards', requireUser, async (req, res) => {
    const list = boards.listForUser(req.user.id);
    res.json({ boards: await Promise.all(list.map(b => summary(b, b.role))) });
  });

  r.get('/boards/:id/view', async (req, res) => {
    const board = boards.get(req.params.id);
    const shareBoardId = req.get('x-share-token') ? boards.resolveShareToken(req.get('x-share-token')) : null;
    const role = boards.role(req.params.id, req.user?.id)
      || (board && shareBoardId === board.id ? 'link' : null);
    if (!board || !role) throw notFound('Board not found.'); // no existence oracle
    res.set('Cache-Control', 'private, no-store');
    res.json(await view(board, role));
  });

  r.get('/share/view', limiters.share, async (req, res) => {
    const boardId = boards.resolveShareToken(req.get('x-share-token'));
    if (!boardId) throw notFound('This link is invalid or has been turned off by the board admin.');
    const board = boards.get(boardId);
    const role = boards.role(boardId, req.user?.id) || 'link';
    res.set('Cache-Control', 'private, no-store');
    res.json(await view(board, role));
  });

  r.post('/boards/:id/follow', requireUser, (req, res) => {
    const boardId = boards.resolveShareToken(req.get('x-share-token'));
    if (!boardId || boardId !== req.params.id) throw notFound('Board not found.');
    boards.follow(boardId, req.user.id);
    res.json({ ok: true });
  });

  r.delete('/boards/:id/follow', requireUser, (req, res) => {
    boards.unfollow(req.params.id, req.user.id);
    res.json({ ok: true });
  });

  // ── Admin console (server-enforced: admins of the specific board only) ────
  const admin = express.Router();
  admin.use(requireUser);

  admin.get('/boards', async (req, res) => {
    const list = boards.listForUser(req.user.id).filter(b => b.role === 'admin');
    res.json({
      boards: await Promise.all(list.map(async b => ({
        ...(await summary(b, 'admin')),
        admins: boards.admins(b.id),
        shareLinks: boards.listShareLinks(b.id).filter(l => !l.revokedAt).length,
      }))),
    });
  });

  admin.post('/boards', async (req, res) => {
    const { name, event } = validate(z.object({ name: BoardName, event: EventId.default(DEFAULT_EVENT) }), req.body);
    const b = boards.create(req.user.id, name, event);
    res.status(201).json({ board: await summary(b, 'admin') });
  });

  admin.get('/boards/:id', async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const l = await boards.isLocked(b);
    res.json({
      board: { ...b, locked: l.locked, tipoff: l.tipoff },
      admins: boards.admins(b.id),
      shareLinks: boards.listShareLinks(b.id),
      audit: boards.auditFor(b.id),
      importEnabled: config.importEnabled,
    });
  });

  admin.patch('/boards/:id', async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const patch = validate(z.object({
      name: BoardName.optional(), grid: Grid.optional(),
      winDigits: Digits.optional(), loseDigits: Digits.optional(), payouts: Payouts.optional(),
      event: EventId.optional(),
    }).strict().refine(p => Object.keys(p).length > 0, 'Nothing to update'), req.body);
    const updated = await boards.update(b, req.user.id, patch);
    res.json({ board: updated });
  });

  // Score-feed health for the admin "Game & score feed" panel. Admins of any board only.
  admin.get('/feeds/:event', async (req, res) => {
    if (!boards.isAdminAnywhere(req.user.id)) throw notFound('Not found.');
    const { event } = validate(z.object({ event: EventId }), req.params);
    const force = req.query.refresh === '1';
    res.set('Cache-Control', 'private, no-store');
    res.json(await tournament.status(event, { force }));
  });

  admin.post('/boards/:id/randomize-digits', async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const updated = await boards.update(b, req.user.id,
      { winDigits: secureShuffle(digits), loseDigits: secureShuffle(digits) }, 'board.digits_drawn');
    res.json({ board: updated });
  });

  admin.delete('/boards/:id', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    boards.remove(b, req.user.id);
    res.json({ ok: true });
  });

  admin.post('/boards/:id/admins', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const { email } = validate(z.object({ email: z.string().trim().toLowerCase().email().max(254) }), req.body);
    res.status(201).json({ admins: boards.addAdmin(b, req.user.id, email) });
  });

  admin.delete('/boards/:id/admins/:userId', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    res.json({ admins: boards.removeAdmin(b, req.user.id, req.params.userId) });
  });

  admin.post('/boards/:id/share-links', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const { label } = validate(z.object({ label: z.string().trim().max(40).optional() }), req.body || {});
    const { id, token } = boards.createShareLink(b.id, req.user.id, label);
    res.status(201).json({ id, token, url: shareUrl(token) });
  });

  admin.get('/boards/:id/share-links', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    res.json({ links: boards.listShareLinks(b.id) });
  });

  admin.delete('/boards/:id/share-links/:linkId', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    boards.revokeShareLink(b.id, req.params.linkId, req.user.id);
    res.json({ ok: true });
  });

  const upload = multer({
    storage: multer.memoryStorage(), // never written to disk
    limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 0 },
  });
  admin.post('/boards/:id/import-image', limiters.import, upload.single('image'), async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    await boards.assertEditable(b);
    if (!config.importEnabled) throw new HttpError(503, 'server', 'Photo import is not configured on this server.');
    if (!req.file) throw bad('Choose a photo of the board.');
    const mediaType = sniffImageType(req.file.buffer);
    if (!mediaType) throw bad('Use a JPEG, PNG or WebP photo.');
    try {
      const draft = await importBoardImage({ buffer: req.file.buffer, mediaType });
      boards.audit(b.id, req.user.id, 'board.import_draft', { confidence: draft.confidence });
      res.json({ draft });
    } catch (e) {
      if (e instanceof ImportError) throw new HttpError(e.status, e.status === 422 ? 'validation' : 'server', e.message);
      throw e;
    }
  });

  r.use('/admin', admin);
  return r;
}
