import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config, now } from '../config.js';
import { secureShuffle } from '../security/crypto.js';
import { requireUser, requireRecentAuth, reauthRequired, validate, limiters, notFound, bad, HttpError } from '../security/middleware.js';
import { recentlyAuthenticated } from '../security/sessions.js';
import { BoardName, Grid, Digits, Payouts, EventId, GameId, TeamColor, Theme, Sponsor, SquarePrice, PayHandles, PaidGrid, PaidSquares, RemindNames, BoardKind, brandFor, Settings, ScoreOverride, hydrate } from '../services/boards.js';
import { paymentSummary } from '../services/payments.js';
import { computeBoardResults, buildActivity, applyOverrides } from '../services/pool.js';
import { EVENT_IDS, DEFAULT_EVENT, getEvent, gameOption } from '../services/events.js';
import { importBoardImage, sniffImageType, ImportError } from '../services/boardImport.js';
import { createImportQuota } from '../services/importQuota.js';
import { createRequestStore, RequestBody, openCells } from '../services/requests.js';
import { createCommunityStore, PostBody, GuessBody, sidePotGame, sidePotStanding, practiceGrid, PRACTICE_RULES, nameKey } from '../services/community.js';
import { SubscribeBody, BroadcastBody } from '../services/updates.js';
import { GroupBody } from '../services/groups.js';
import { locked as lockedErr } from '../security/middleware.js';
import { EXT } from '../services/media.js';
import { randomToken } from '../security/crypto.js';

const shareUrl = token => `${config.publicOrigin}/#/s/${token}`;

export function boardRoutes({ db, boards, tournament, push = null, adStats = null, importQuota = null, media = null, requests = null, community = null, updates = null, groups = null, captcha = null }) {
  const r = express.Router();
  const importQuotaFor = () => (importQuota ??= createImportQuota(db));
  const requestsFor = () => (requests ??= createRequestStore(db));
  const communityFor = () => (community ??= createCommunityStore(db));

  // Who is looking: an admin or follower by session, or anyone holding a valid share link.
  function viewerRole(req, board) {
    const shareBoardId = req.get('x-share-token') ? boards.resolveShareToken(req.get('x-share-token')) : null;
    return boards.role(req.params.id, req.user?.id) || (board && shareBoardId === board.id ? 'link' : null);
  }

  // The side pot (docs/API.md "Side pot"): one number per name, hidden from participants until
  // the board locks (admins always see them), closest to the final game's total wins.
  function sidePotView(board, games, locked, role) {
    const cfg = board.sidePot;
    if (!cfg || !cfg.enabled) return null;
    const g = sidePotGame(games);
    const scored = g && (g.status === 'post' || g.status === 'in') && g.home && g.away;
    const total = scored ? (Number(g.home.score) || 0) + (Number(g.away.score) || 0) : null;
    const guesses = communityFor().guesses(board.id).map(x => ({ name: x.name, guess: x.guess }));
    const show = locked || role === 'admin';
    const lead = show && total != null ? sidePotStanding(guesses, total) : null;
    return {
      amount: cfg.amount, open: !locked, count: guesses.length, taken: guesses.map(x => x.guess),
      game: g ? { id: g.id, title: `${g.away?.short || 'Away'} at ${g.home?.short || 'Home'}`, status: g.status, total } : null,
      guesses: show ? guesses : undefined,
      leader: lead ? { name: lead.name, guess: lead.guess, diff: lead.diff } : null,
      final: !!(g && g.status === 'post'),
    };
  }

  // Single-game boards are labelled by their game: "2026–27 CFP · First Round · Indiana at BYU",
  // "2026 NFL season · Week 16 · Texans at Eagles", "2026–27 college bowls · Pop-Tarts Bowl · …".
  async function labelOf(b) {
    const ev = getEvent(b.event);
    if (!ev.singleGame) return b.seasonLabel;
    try {
      const t = await tournament.forBoard(b.event, b.season, b.gameId);
      if (t.game) {
        const o = gameOption(ev, t.game);
        return `${ev.seasonLabel(b.season).replace(/ · single game$/, '')} · ${o.title || o.roundLabel} · ${o.teams}`;
      }
    } catch { /* feed down: generic label */ }
    return b.seasonLabel;
  }

  // A pool is past once its event's season has rolled over (so a new one can be set up), or
  // once it is locked and every game it pays on is final. Past pools stay viewable, and
  // their share links keep working; the client just files them under "Past pools".
  function isPast(b, locked, t) {
    if (b.season < getEvent(b.event).currentSeason(now())) return true;
    if (!locked || !t || t.partial) return false;
    return t.games.length > 0 && t.games.every(g => g.status === 'post');
  }

  // True once any sold square is ticked paid: the price can't change from then on.
  const priceLocked = b => b.grid.some((row, r) => row.some((nm, c) => nm && b.paid && b.paid[r] && b.paid[r][c]));

  async function summary(b, role) {
    const l = await boards.isLocked(b);
    let t = null;
    if (l.locked) { try { t = await tournament.forBoard(b.event, b.season, b.gameId); t = { ...t, games: applyOverrides(t.games, b.scoreOverrides) }; } catch { /* feed down */ } }
    return {
      id: b.id, name: b.name, season: b.season, event: b.event, seasonLabel: await labelOf(b),
      role, locked: l.locked, tipoff: l.tipoff, past: isPast(b, l.locked, t), updatedAt: b.updatedAt,
      kind: b.kind, branded: b.branded, theme: b.theme, sport: getEvent(b.event).sport, practice: b.practice,
    };
  }

  // "Hide names" keeps other people's names off the grid for everyone but the admins until the
  // numbers are drawn (or until kickoff). Squares still show as taken.
  function namesHidden(board, locked) {
    if (board.hideNames === 'drawn') return !(board.winDigits && board.loseDigits);
    if (board.hideNames === 'lock') return !locked;
    return false;
  }
  // Square requests close at kickoff, or earlier when the organizer set a cut-off.
  function claimsCloseAt(board, tipoff) {
    if (!board.claimsCloseMin || !tipoff) return null;
    return new Date(Date.parse(tipoff) - board.claimsCloseMin * 60e3).toISOString();
  }
  const claimsOpen = (board, locked, tipoff) => !locked && (!claimsCloseAt(board, tipoff) || now().getTime() < Date.parse(claimsCloseAt(board, tipoff)));

  async function view(board, role) {
    const feed = await tournament.forBoard(board.event, board.season, board.gameId);
    // Scores the organizer entered by hand replace the feed's for those games.
    const t = { ...feed, games: applyOverrides(feed.games, board.scoreOverrides) };
    const { locked, tipoff } = await boards.isLocked(board);
    const event = await tournament.describe(board.event, board.season, board.gameId);
    const hidden = role !== 'admin' && namesHidden(board, locked);
    const shown = hidden ? { ...board, grid: board.grid.map(row => row.map(() => '')) } : board;
    const computed = computeBoardResults(shown, t.games);
    const auditRows = db.prepare(`SELECT l.action, l.detail, l.at, u.display_name AS actor FROM audit_log l
      LEFT JOIN users u ON u.id = l.user_id WHERE l.board_id = ? ORDER BY l.id DESC LIMIT 200`).all(board.id)
      .map(r => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null }));
    // When the numbers now on the board were drawn: the last draw, unless they were typed in since.
    const lastDigits = db.prepare(`SELECT action, at FROM audit_log WHERE board_id = ? AND (action = 'board.digits_drawn'
      OR (action = 'board.update' AND detail LIKE '%Digits%')) ORDER BY id DESC LIMIT 1`).get(board.id);
    const drawnAt = board.winDigits && lastDigits && lastDigits.action === 'board.digits_drawn' ? lastDigits.at : null;
    return {
      board: {
        id: board.id, name: board.name, season: board.season, event: board.event,
        gameId: board.gameId, seasonLabel: await labelOf(board), locked, tipoff, past: isPast(board, locked, t),
        grid: shown.grid, winDigits: board.winDigits, loseDigits: board.loseDigits,
        // Names hidden: which squares are taken, so the board still reads as filling up.
        namesHidden: hidden, taken: hidden ? board.grid.map(row => row.map(n => !!n)) : undefined,
        hideNames: board.hideNames, claimsCloseMin: board.claimsCloseMin,
        claimsCloseAt: claimsCloseAt(board, tipoff), claimsOpen: claimsOpen(board, locked, tipoff),
        rules: board.rules,
        payouts: board.payouts, updatedAt: board.updatedAt,
        teamColor: board.teamColor, theme: board.theme, sponsor: board.sponsor, drawnAt,
        adFree: board.adFree, // paid upgrade: no ad slot on this board, keepsakes without the credit line
        // Branded boards (docs/BRANDED.md): the business's offer, prizes and link; `branded` is
        // false while the board is still a preview (not yet activated).
        kind: board.kind, brand: board.brand, branded: board.branded,
        // Payment tracking: price, how to pay, and which squares are ticked off. Balances
        // per person are computed client-side for the name the viewer picked as theirs.
        squarePrice: board.squarePrice, payHandles: board.payHandles, paid: board.paid,
        // Practice boards (docs/API.md "Practice board") are last season's game with made-up names.
        practice: board.practice,
        comments: board.comments,
      },
      role,
      ...computed,
      // The thread under the board (newest first; admins also see what they hid) and the side pot.
      posts: board.comments ? communityFor().posts(board.id, { admin: role === 'admin' }) : { items: [], total: 0 },
      sidePot: sidePotView(board, t.games, locked, role),
      // The activity log is public to everyone on the board: every name added or removed, the
      // draw, payout changes and hand-entered scores, with their times. It can't be edited.
      activity: buildActivity(computed.results, auditRows, tipoff, now().getTime(), event.startWord, { role, hideNames: hidden }),
      event,
      games: t.games,
      rounds: t.rounds,
      feed: { source: t.source, provider: t.provider || null, updatedAt: t.updatedAt, freshAt: t.freshAt || t.updatedAt, partial: t.partial || t.stale, stale: !!t.stale, delayed: !!t.delayed,
        overridden: t.games.filter(g => g.override).length },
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

  // Each EventDef also says when it starts and whether it already has (`tipoff`, `started`):
  // a started event can't be picked for a new board, so clients grey it out.
  r.get('/events', async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    const t = now().getTime();
    const events = await Promise.all(EVENT_IDS.map(async (id) => {
      const season = getEvent(id).currentSeason(now());
      const def = await tournament.describe(id, season);
      if (def.singleGame && def.gameOptions?.length) {
        // Open while any listed game is still to come; the earliest such game is the start.
        const open = def.gameOptions.filter(g => g.status === 'pre' && g.date).map(g => g.date).sort();
        def.tipoff = open[0] || def.game?.date || null;
        def.started = !open.length;
      } else {
        let tip = null;
        try { tip = await tournament.tipoff(id, season); } catch { /* feed down: assume open */ }
        def.tipoff = tip || null;
        def.started = !!tip && t >= Date.parse(tip);
      }
      return def;
    }));
    res.json({ events });
  });

  // Key events coming up within the next 180 days, one entry per event and season: the current
  // season while it has not started, else the next one. Dates come from the feed when it has
  // them and from the event's projected start otherwise (`projected: true`).
  const UPCOMING_DAYS = 180;
  r.get('/events/upcoming', async (_req, res) => {
    const t = now();
    const horizon = t.getTime() + UPCOMING_DAYS * 86400e3;
    const out = [];
    for (const id of EVENT_IDS) {
      const e = getEvent(id);
      const season = e.currentSeason(t);
      for (const s of [season, season + 1]) {
        let guess = null;
        try { guess = e.projectedTipoff(s); } catch { guess = null; }
        let startsAt = guess, projected = true;
        // Only the current season is asked of the feed; next season's schedule is not out yet.
        if (s === season) {
          try { const real = await tournament.tipoff(id, s); if (real) { startsAt = real; projected = real === guess; } } catch { /* feed down: projected */ }
        }
        if (!startsAt) continue;
        const ms = Date.parse(startsAt);
        // An event that has started is no longer something to start a board for: skip it
        // (the next season's projected date is tried next, and usually falls outside the window).
        if (ms <= t.getTime() || ms > horizon) continue;
        out.push({ event: id, season: s, name: e.name, short: e.short, sport: e.sport, startWord: e.startWord,
          seasonLabel: e.seasonLabel(s), startsAt, projected, daysOut: Math.max(0, Math.round((ms - t.getTime()) / 86400e3)) });
        break; // the nearer season is enough
      }
    }
    out.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    res.set('Cache-Control', 'public, max-age=900');
    res.json({ days: UPCOMING_DAYS, events: out });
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
    req.app.locals.stats?.count('board.shared');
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

  // "Put me down for N squares": anyone holding the share link (or a follower) asks; the admin
  // places or declines in the editor. No account needed. Refused once the board is locked or
  // when fewer squares are open than asked for.
  r.post('/boards/:id/requests', limiters.request, async (req, res) => {
    req.app.locals.stats?.count('request');
    const board = boards.get(req.params.id);
    const role = viewerRole(req, board);
    if (!board || !role) throw notFound('Board not found.');
    const body = validate(RequestBody, req.body);
    const l = await boards.isLocked(board);
    if (l.locked) throw lockedErr('This board has locked; no more squares can be added.');
    if (!claimsOpen(board, l.locked, l.tipoff)) throw lockedErr('The organizer has closed square requests for this board.');
    const open = openCells(board.grid).length;
    if (body.count > open) {
      throw bad(open ? `Only ${open} square${open === 1 ? ' is' : 's are'} still open.` : 'This board is full.', { count: 'Ask for fewer squares.' });
    }
    const request = requestsFor().create(board.id, body);
    boards.audit(board.id, req.user?.id || null, 'request.create', { requestId: request.id, count: request.count });
    if (push && push.notifyRequest(board, request) > 0) push.flush().catch(e => console.error('[push]', e?.message || e));
    res.status(201).json({
      request: { id: request.id, name: request.name, count: request.count, createdAt: request.createdAt },
      amount: request.count * (board.squarePrice || 0),
      pay: { squarePrice: board.squarePrice || 0, payHandles: board.payHandles || null },
      open: open - request.count,
    });
  });

  // Comments (docs/API.md "Comments"): anyone who can see the board can post under it, before
  // and after the lock. The organizer hides posts one by one or turns the thread off.
  r.post('/boards/:id/posts', limiters.post, (req, res) => {
    const board = boards.get(req.params.id);
    const role = viewerRole(req, board);
    if (!board || !role) throw notFound('Board not found.');
    if (!board.comments) throw bad('The organizer turned comments off for this board.');
    const body = validate(PostBody, req.body);
    const post = communityFor().addPost(board.id, body, { userId: req.user?.id || null, organizer: role === 'admin' });
    res.status(201).json({ post });
  });

  // Side pot (docs/API.md "Side pot"): pick a number nobody else has, under a name that is on the
  // board. Changeable until the lock; one per name.
  r.post('/boards/:id/side-pot', limiters.sidepot, async (req, res) => {
    const board = boards.get(req.params.id);
    const role = viewerRole(req, board);
    if (!board || !role) throw notFound('Board not found.');
    if (!board.sidePot || !board.sidePot.enabled) throw bad('This board has no side pot.');
    const body = validate(GuessBody, req.body);
    const l = await boards.isLocked(board);
    if (l.locked) throw lockedErr('The side pot closed when the board locked.');
    if (!board.grid.flat().some(n => n && nameKey(n) === nameKey(body.name))) {
      throw bad('Use the name exactly as it appears on the board.', { name: 'Not on the board' });
    }
    const g = communityFor().setGuess(board.id, body);
    res.status(201).json({ guess: { name: g.name, guess: g.guess }, taken: communityFor().guesses(board.id).map(x => x.guess) });
  });

  // Email updates (docs/API.md "Email updates"): leave an address, confirm it from the email.
  r.post('/boards/:id/updates', limiters.subscribe, async (req, res) => {
    req.app.locals.stats?.count('subscribe');
    const board = boards.get(req.params.id);
    const role = viewerRole(req, board);
    if (!board || !role || !updates) throw notFound('Board not found.');
    if (board.practice) throw bad('Practice boards don’t send updates.');
    const body = validate(SubscribeBody, req.body);
    if (captcha && !(await captcha.verify(body.captchaToken, req.ip))) throw new HttpError(400, 'captcha', 'Please complete the human check and try again.');
    res.status(202).json(await updates.subscribe(board, body));
  });
  r.post('/updates/confirm', limiters.auth, (req, res) => {
    if (!updates) throw notFound('Not found.');
    const { token } = validate(z.object({ token: z.string().min(20).max(100) }), req.body);
    res.json(updates.confirm(token));
  });
  r.post('/updates/stop', limiters.auth, (req, res) => {
    if (!updates) throw notFound('Not found.');
    const { token } = validate(z.object({ token: z.string().min(20).max(100) }), req.body);
    res.json(updates.stop(token));
  });

  // Group standings (docs/API.md "Groups"): public by its link.
  r.get('/groups/:token', limiters.group, async (req, res) => {
    const g = groups && groups.byToken(req.params.token);
    if (!g) throw notFound('This standings link is invalid or has been turned off.');
    res.set('Cache-Control', 'private, no-store');
    res.json(await groups.standings(g));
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
    req.app.locals.stats?.count('board.create');
    const { name, event, gameId, templateId, kind, business } = validate(z.object({
      name: BoardName, event: EventId.optional(), gameId: GameId.optional(),
      templateId: z.string().min(1).max(64).optional(), // copy names, look, payment setup (and payouts when the event matches)
      kind: BoardKind.optional(),                        // 'branded': a business board (docs/BRANDED.md)
      business: z.string().trim().min(2).max(40).optional(), // the business name, for a branded board
    }), req.body);
    if (kind === 'branded' && !business && !templateId) throw bad('Add the business name.', { business: 'Add the business name.' });
    const from = templateId ? boards.requireAdmin(templateId, req.user.id) : null;
    const eventId = event || from?.event || DEFAULT_EVENT;
    await boards.assertOpen(eventId, gameId || null); // 423 once the event (or game) has started
    let b = boards.create(req.user.id, name, eventId, null, from, { kind, business });
    if (gameId) b = await boards.update(b, req.user.id, { gameId });
    res.status(201).json({ board: await summary(b, 'admin') });
  });

  // A practice board (docs/API.md "Practice board"): last season's Super Bowl, full of made-up
  // names, numbers drawn, so a new organizer can see a finished pool. One per admin; asking again
  // returns the one they have. It never counts as the admin's one required board.
  admin.post('/boards/practice', async (req, res) => {
    const existing = boards.practiceOf(req.user.id);
    if (existing) return res.json({ board: await summary(existing, 'admin'), existing: true });
    const ev = getEvent('superbowl');
    const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const you = String(req.user.display_name || '').trim().slice(0, 40) || null;
    const b = boards.createPractice(req.user.id, {
      grid: practiceGrid(you, secureShuffle), winDigits: secureShuffle(digits), loseDigits: secureShuffle(digits),
      season: ev.currentSeason(now()) - 1, rulesText: PRACTICE_RULES,
    });
    res.status(201).json({ board: await summary(b, 'admin') });
  });

  // Email everyone who confirmed updates on the board (docs/API.md "Email updates").
  admin.post('/boards/:id/updates/send', requireRecentAuth, async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    if (!updates) throw notFound('Not found.');
    const { message } = validate(BroadcastBody, req.body);
    res.json(await updates.broadcast(b, message, req.user.display_name));
  });

  // Group standings (docs/API.md "Groups"): several boards of the caller's under one public link.
  admin.get('/groups', (req, res) => {
    res.json({ groups: groups ? groups.listMine(req.user.id).map(g => ({ ...g, url: `${config.publicOrigin}/#/g/${g.token}` })) : [] });
  });
  admin.post('/groups', (req, res) => {
    if (!groups) throw notFound('Not found.');
    const g = groups.create(req.user.id, validate(GroupBody, req.body));
    res.status(201).json({ group: { ...g, url: `${config.publicOrigin}/#/g/${g.token}` } });
  });
  admin.patch('/groups/:gid', (req, res) => {
    if (!groups) throw notFound('Not found.');
    const g = groups.update(req.user.id, req.params.gid, validate(GroupBody.partial().refine(p => Object.keys(p).length > 0, 'Nothing to update'), req.body));
    res.json({ group: { ...g, url: `${config.publicOrigin}/#/g/${g.token}` } });
  });
  admin.delete('/groups/:gid', (req, res) => {
    if (!groups) throw notFound('Not found.');
    groups.remove(req.user.id, req.params.gid);
    res.json({ ok: true });
  });

  // Moderation: hide a comment (it stays in the database, flagged, for the admin's own view), or
  // drop a side-pot guess (a typo, or someone who left the pool).
  admin.delete('/boards/:id/posts/:postId', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    res.json({ post: communityFor().hidePost(b.id, req.params.postId) });
  });
  admin.delete('/boards/:id/side-pot/:name', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    communityFor().removeGuess(b.id, req.params.name);
    res.json({ ok: true, taken: communityFor().guesses(b.id).map(x => x.guess) });
  });

  admin.get('/boards/:id', async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const l = await boards.isLocked(b);
    res.json({
      board: { ...b, seasonLabel: await labelOf(b), locked: l.locked, tipoff: l.tipoff },
      admins: boards.admins(b.id),
      shareLinks: boards.listShareLinks(b.id),
      audit: boards.auditFor(b.id),
      importEnabled: config.importEnabled,
      payments: paymentSummary(b),
      priceLocked: priceLocked(b),
      // How often the "Presented by" line was seen and tapped, so the admin can tell the sponsor.
      sponsorStats: b.sponsor && adStats ? adStats.totals(`sponsor:${b.id}`) : null,
      importQuota: importQuotaFor().remaining(req.user.id, b.id),
      requests: requestsFor().listFor(b.id),
      sidePotGuesses: b.sidePot && b.sidePot.enabled ? communityFor().guesses(b.id).map(x => ({ name: x.name, guess: x.guess })) : [],
      subscribers: updates ? updates.list(b.id) : [],
    });
  });

  // Square requests. Placing one writes the name onto the next open squares in reading order
  // (so a board fills top-left to bottom-right, like a paper sheet) and can tick them paid.
  admin.post('/boards/:id/requests/:rid/place', async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const opts = validate(z.object({ paid: z.boolean().optional(), name: BoardName.optional() }).strict(), req.body || {});
    const store = requestsFor();
    const request = store.get(b.id, req.params.rid);
    if (request.status !== 'pending') throw bad('That request was already handled.');
    const open = openCells(b.grid);
    if (request.count > open.length) {
      throw bad(open.length ? `Only ${open.length} square${open.length === 1 ? ' is' : 's are'} open; this request asks for ${request.count}.` : 'The board is full.');
    }
    const name = opts.name || request.name;
    const cells = open.slice(0, request.count);
    const grid = b.grid.map(row => row.slice());
    for (const [r, c] of cells) grid[r][c] = name;
    let updated = await boards.update(b, req.user.id, { grid }, 'request.placed');
    if (opts.paid) updated = boards.updatePayments(updated, req.user.id, { squares: cells.map(([r, c]) => ({ r, c, paid: true })) });
    const done = store.resolve(b.id, request.id, req.user.id, 'placed', cells.map(([r, c]) => ({ r, c })));
    res.json({ board: updated, request: done, payments: paymentSummary(updated), requests: store.listFor(b.id) });
  });

  admin.post('/boards/:id/requests/:rid/decline', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const store = requestsFor();
    const done = store.resolve(b.id, req.params.rid, req.user.id, 'declined');
    boards.audit(b.id, req.user.id, 'request.declined', { requestId: done.id, count: done.count });
    res.json({ request: done, requests: store.listFor(b.id) });
  });

  // Payment tracking. Collected outside the app, so allowed after the board locks.
  admin.patch('/boards/:id/payments', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const patch = validate(z.object({
      squarePrice: SquarePrice.optional(), payHandles: PayHandles.nullable().optional(),
      paid: PaidGrid.optional(), squares: PaidSquares.optional(), remind: RemindNames.optional(),
    }).strict().refine(p => Object.keys(p).length > 0, 'Nothing to update'), req.body);
    const updated = boards.updatePayments(b, req.user.id, patch);
    res.json({ board: updated, payments: paymentSummary(updated), priceLocked: priceLocked(updated) });
  });

  admin.patch('/boards/:id', async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const patch = validate(z.object({
      name: BoardName.optional(), grid: Grid.optional(),
      winDigits: Digits.optional(), loseDigits: Digits.optional(), payouts: Payouts.optional(),
      event: EventId.optional(), gameId: GameId.nullable().optional(),
    }).strict().refine(p => Object.keys(p).length > 0, 'Nothing to update'), req.body);
    // Changing what the board pays after the numbers are drawn is the one edit a participant
    // would call tampering: step-up confirmation, like deleting the board.
    if (patch.payouts && b.winDigits && !recentlyAuthenticated(req.session)) throw reauthRequired();
    const updated = await boards.update(b, req.user.id, patch);
    res.json({ board: updated });
  });

  // Team color and sponsor. Cosmetic, so allowed after the board locks.
  admin.patch('/boards/:id/look', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const look = validate(z.object({ teamColor: TeamColor.optional(), theme: Theme.optional(), sponsor: Sponsor.optional() }).strict()
      .refine(p => Object.keys(p).length > 0, 'Nothing to update'), req.body);
    const { droppedLogo, ...board } = boards.updateLook(b, req.user.id, look);
    if (droppedLogo && media) media.delete(droppedLogo).catch(() => {});
    res.json({ board });
  });

  // Image uploads (sponsor logo, rules photo): small, one file, memory only.
  const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0 } });

  // House rules and claim settings (docs/API.md "Settings"). Allowed after the lock: rules are
  // words, and every change is on the public activity log.
  admin.patch('/boards/:id/settings', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const patch = validate(Settings.refine(p => Object.keys(p).length > 0, 'Nothing to update'), req.body);
    res.json({ board: boards.updateSettings(b, req.user.id, patch) });
  });

  // Scores entered by hand (docs/API.md "Scores"): when the feed is wrong, late or down, the
  // organizer types the score and the board pays on it. Only once the board is locked (the game
  // can be under way). Reverting puts the feed back. Both are on the public activity log.
  async function overrideTarget(req) {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const feed = await tournament.forBoard(b.event, b.season, b.gameId);
    const g = feed.games.find(x => x.id === req.params.gameId);
    if (!g) throw bad('That game is not on this board.');
    return { b, g, feed };
  }
  admin.put('/boards/:id/scores/:gameId', async (req, res) => {
    const ov = validate(ScoreOverride, req.body);
    const { b, g, feed } = await overrideTarget(req);
    if (now().getTime() < Date.parse(feed.tipoff)) throw bad('Scores can be entered once the board has locked and the game is under way.');
    const quarters = getEvent(b.event).scoring === 'quarters';
    if (!quarters && ov.periods.length > 1) throw bad('This board pays on the final score only: enter one score.', { periods: 'One score only.' });
    if (quarters && ov.final && ov.periods.length < 4) throw bad('A final score needs all four quarters: enter the score at the end of each quarter, then the final.', { periods: 'Fill in every quarter.' });
    const updated = boards.setScoreOverride(b, req.user.id, g, ov, quarters);
    res.json(await view(updated, 'admin'));
  });
  admin.delete('/boards/:id/scores/:gameId', async (req, res) => {
    const { b, g } = await overrideTarget(req);
    res.json(await view(boards.clearScoreOverride(b, req.user.id, g), 'admin'));
  });

  // A photo of the rules sheet, kept in the media store like the sponsor logo.
  admin.post('/boards/:id/rules-image', limiters.upload, logoUpload.single('image'), async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    if (!media) throw new HttpError(503, 'server', 'Uploads are not configured on this server.');
    if (!req.file) throw bad('Choose an image of the rules.');
    const type = sniffImageType(req.file.buffer);
    if (!type) throw bad('Use a JPEG, PNG or WebP image.');
    const key = `rules/${b.id}/${randomToken(12)}.${EXT[type]}`;
    await media.put(key, req.file.buffer, type);
    const { board, dropped } = boards.setRulesImage(b, req.user.id, key);
    if (dropped) media.delete(dropped).catch(() => {});
    res.json({ board });
  });

  admin.delete('/boards/:id/rules-image', async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const { board, dropped } = boards.setRulesImage(b, req.user.id, null);
    if (dropped && media) media.delete(dropped).catch(() => {});
    res.json({ board });
  });

  // Branded boards: the business's offer line, prize per round and call to action. Cosmetic,
  // so allowed after the lock.
  admin.patch('/boards/:id/brand', (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    if (b.kind !== 'branded') throw bad('Only a branded board has a brand.');
    const patch = validate(brandFor(b.event).refine(p => Object.keys(p).length > 0, 'Nothing to update'), req.body);
    res.json({ board: boards.updateBrand(b, req.user.id, patch) });
  });

  // Sponsor logo: a small square image kept in the media store and shown next to "Presented by".
  // Cosmetic, so allowed after the lock. The old file goes when a new one lands.
  admin.post('/boards/:id/sponsor-logo', limiters.upload, logoUpload.single('image'), async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    if (!media) throw new HttpError(503, 'server', 'Logo upload is not configured on this server.');
    if (!b.sponsor) throw bad('Save the sponsor’s name first, then add the logo.');
    if (!req.file) throw bad('Choose an image for the logo.');
    const type = sniffImageType(req.file.buffer);
    if (!type) throw bad('Use a JPEG, PNG or WebP image.');
    const key = `sponsor/${b.id}/${randomToken(12)}.${EXT[type]}`;
    await media.put(key, req.file.buffer, type);
    const { board, dropped } = boards.setSponsorLogo(b, req.user.id, key);
    if (dropped) media.delete(dropped).catch(() => {});
    res.json({ board });
  });

  admin.delete('/boards/:id/sponsor-logo', async (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const { board, dropped } = boards.setSponsorLogo(b, req.user.id, null);
    if (dropped && media) media.delete(dropped).catch(() => {});
    res.json({ board });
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
    req.app.locals.stats?.count('board.digits_drawn');
    const b = boards.requireAdmin(req.params.id, req.user.id);
    const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const updated = await boards.update(b, req.user.id,
      { winDigits: secureShuffle(digits), loseDigits: secureShuffle(digits) }, 'board.digits_drawn');
    res.json({ board: updated });
    // Tell everyone on the board after the response is on its way; delivery never blocks the draw.
    if (push && push.notifyDrawn(updated) > 0) push.flush().catch(e => console.error('[push]', e?.message || e));
    if (updates) updates.run(hydrate).catch(e => console.error('[updates]', e?.message || e));
  });

  admin.delete('/boards/:id', requireRecentAuth, (req, res) => {
    const b = boards.requireAdmin(req.params.id, req.user.id);
    requestsFor().forgetBoard(b.id);
    boards.remove(b, req.user.id);
    if (b.sponsorLogoKey && media) media.delete(b.sponsorLogoKey).catch(() => {});
    if (b.rulesImageKey && media) media.delete(b.rulesImageKey).catch(() => {});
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
    if (config.requireVerifiedEmail && !req.user.email_verified_at) {
      throw new HttpError(403, 'email_unverified', 'Confirm your email address before sharing a board. Check your inbox, or resend the link from Account.');
    }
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
    const importQuota = importQuotaFor().take(req.user.id, b.id); // 429 when today's cap is used up
    try {
      const draft = await importBoardImage({ buffer: req.file.buffer, mediaType });
      boards.audit(b.id, req.user.id, 'board.import_draft', { confidence: draft.confidence });
      res.json({ draft, importQuota });
    } catch (e) {
      if (e instanceof ImportError) throw new HttpError(e.status, e.status === 422 ? 'validation' : 'server', e.message);
      throw e;
    }
  });

  r.use('/admin', admin);
  return r;
}
