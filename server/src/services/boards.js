// Board persistence + the business rules from the product spec:
//  - every board has 1..2 admins
//  - an admin always has at least one board (cannot delete/leave their last one)
//  - a board name is unique among each of its admins' boards (case-insensitive)
//  - board content (name, grid, numbers, payouts) is frozen at tournament tipoff
import { z } from 'zod';
import { tx } from '../schema.js';
import { now } from '../config.js';
import { uuid, randomToken, sha256 } from '../security/crypto.js';
import { bad, conflict, forbidden, notFound, locked, HttpError } from '../security/middleware.js';
import { emptyGrid } from './pool.js';
import { getEvent, EVENT_IDS, DEFAULT_EVENT } from './events.js';
import { cleanName } from './boardImport.js';
import { SidePotSetting } from './community.js';

export const MAX_ADMINS = 2;

export const BoardName = z.string().transform(s => cleanName(s)).pipe(z.string().min(2, 'Use at least 2 characters').max(40));
const CellName = z.string().max(80).transform(cleanName);
export const Grid = z.array(z.array(CellName).length(10)).length(10);
export const Digits = z.array(z.number().int().min(0).max(9)).length(10)
  .refine(a => new Set(a).size === 10, 'Each digit 0–9 must appear exactly once').nullable();
const RoundCfg = z.object({ enabled: z.boolean(), amount: z.number().int().min(0).max(100000) });
// Bonus rules, applied to every payout unit as a share of that unit's amount (docs/API.md):
//  - reverse: the square with the digits swapped (loser's digit across, winner's down) also pays.
//  - touching: each square directly above, below, left and right of the winning square pays.
const RuleCfg = z.object({ enabled: z.boolean(), percent: z.number().int().min(1).max(100) }).strict();
//  - upset: on tournament boards, the square that wins a game pays extra when the lower seed won.
//    Points are the seed difference, the difference times the round, or the winner's seed;
//    the bonus is points × perPoint dollars, on top of the pool (sponsor- or house-funded).
export const UPSET_MODES = ['diff', 'diffRound', 'seed'];
const UpsetCfg = z.object({ enabled: z.boolean(), mode: z.enum(UPSET_MODES), perPoint: z.number().int().min(1).max(1000) }).strict();
export const PayoutRules = z.object({ reverse: RuleCfg.optional(), touching: RuleCfg.optional(), upset: UpsetCfg.optional() }).strict();
export const EventId = z.enum(EVENT_IDS);
export const GameId = z.string().regex(/^[0-9]{1,20}$/, 'Pick a game from the list.');
/** Payouts for one event: exactly that event's payout-unit keys. */
export function payoutsFor(eventId) {
  return z.object({
    rounds: z.object(Object.fromEntries(getEvent(eventId).payoutUnits.map(u => [u.key, RoundCfg]))).strict(),
    rules: PayoutRules.optional(),
  }).strict();
}
// Shape check only; the keys are checked against the board's event in update().
// The board's look is cosmetic, so it can change after the board locks.
export const THEMES = ['auto', 'classic', 'court', 'gridiron', 'diamond', 'pitch'];
export const Theme = z.enum(THEMES);
export const TeamColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a color like #ffc72c.').transform(s => s.toLowerCase()).nullable();
// Organizers type "tonyspizza.com" as often as a full address: add the scheme for them, and
// upgrade http to https (every sponsor site we have seen answers on https).
const SponsorUrl = z.preprocess(
  (v) => {
    if (typeof v !== 'string') return v;
    const t = v.trim();
    if (!t) return t;
    if (/^https:\/\//i.test(t)) return t;
    if (/^http:\/\//i.test(t)) return 'https://' + t.slice(7);
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t)) return 'https://' + t;
    return t;
  },
  z.string().trim().max(200).url('Use a web address, like tonyspizza.com or https://tonyspizza.com.')
    .refine(u => /^https:\/\//i.test(u), 'Use a web address, like tonyspizza.com or https://tonyspizza.com.'),
);
export const Sponsor = z.object({
  name: z.string().max(80).transform(cleanName).pipe(z.string().min(2, 'Use at least 2 characters').max(40)),
  url: SponsorUrl.nullable().optional(),
}).strict().nullable();
export const Payouts = z.object({ rounds: z.record(z.string().max(8), RoundCfg), rules: PayoutRules.optional() }).strict();

// Branded boards (docs/BRANDED.md): a business runs the board, supplies the prizes and never
// collects money through the app. The brand itself (name, logo, link) is the sponsor fields;
// this is what else the business says on the board.
export const BOARD_KINDS = ['pool', 'branded'];
export const BoardKind = z.enum(BOARD_KINDS);
const PrizeText = z.string().trim().max(80);
export const Brand = z.object({
  offer: z.string().trim().max(140).optional(),                       // "Every square gets 10% off your next visit"
  prizes: z.record(z.string().max(8), PrizeText).optional(),           // payout unit key → "$50 gift card"
  cta: z.object({ label: z.string().trim().min(1).max(24), url: SponsorUrl }).strict().nullable().optional(),
  terms: z.string().trim().max(240).optional(),                        // the business's own fine print
}).strict();
/** Brand with prize keys limited to the board's event. */
export function brandFor(eventId) {
  const keys = new Set(getEvent(eventId).payoutUnits.map(u => String(u.key)));
  return Brand.refine(b => !b.prizes || Object.keys(b.prizes).every(k => keys.has(k)), { message: 'Prizes must match this event’s rounds.', path: ['prizes'] });
}

// Payment tracking (docs/API.md "Payments"). Whole dollars, like payouts.
export const SquarePrice = z.number().int().min(0).max(10000);
const Handle = z.string().trim().max(60).transform(s => s.replace(/^@+/, '')).nullable();
export const PayHandles = z.object({
  venmo: Handle.optional(), cashapp: Handle.optional(), paypal: Handle.optional(), zelle: Handle.optional(),
}).strict();
export const PaidGrid = z.array(z.array(z.boolean()).length(10)).length(10);
export const PaidSquares = z.array(z.object({ r: z.number().int().min(0).max(9), c: z.number().int().min(0).max(9), paid: z.boolean() }).strict()).min(1).max(100);
// House rules and claim settings (docs/API.md "Settings"). The rules are the organizer's own
// words, shown on the share page and before anyone asks for squares.
export const HIDE_NAMES = ['never', 'drawn', 'lock'];
export const HideNames = z.enum(HIDE_NAMES);
export const ClaimsCloseMin = z.number().int().min(0).max(7 * 24 * 60);
export const RulesText = z.string().max(2000).transform(s => s.replace(/\r\n?/g, '\n').replace(/[^\S\n]+\n/g, '\n').trim());
export const RulesUrl = SponsorUrl.nullable();
export const Settings = z.object({
  rulesText: RulesText.optional(), rulesUrl: RulesUrl.optional(),
  hideNames: HideNames.optional(), claimsCloseMin: ClaimsCloseMin.optional(),
  sidePot: SidePotSetting.nullable().optional(), // docs/API.md "Side pot"
  comments: z.boolean().optional(),              // the thread under the board, on by default
}).strict();
// Scores entered by hand (docs/API.md "Scores"): cumulative scores at the end of each period,
// in order, never going down; `final` when the game is over.
const Score = z.number().int().min(0).max(300);
export const ScoreOverride = z.object({
  periods: z.array(z.object({ home: Score, away: Score }).strict()).min(1).max(5),
  final: z.boolean(),
  note: z.string().trim().max(120).optional(),
}).strict().refine(o => o.periods.every((p, i) => !i || (p.home >= o.periods[i - 1].home && p.away >= o.periods[i - 1].away)),
  { message: 'Scores can only go up from one period to the next.', path: ['periods'] });
// Names the organizer just reminded (as the grid spells them).
export const RemindNames = z.array(z.string().trim().min(1).max(40)).min(1).max(100);

const emptyPaid = () => Array.from({ length: 10 }, () => Array(10).fill(false));
export function parsePaid(str) {
  if (!str || str.length !== 100) return emptyPaid();
  return Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => str[r * 10 + c] === '1'));
}
export const serializePaid = grid => grid.map(row => row.map(v => (v ? '1' : '0')).join('')).join('');
const cleanHandles = h => {
  const out = {};
  for (const k of ['venmo', 'cashapp', 'paypal', 'zelle']) if (h && h[k]) out[k] = h[k];
  return Object.keys(out).length ? out : null;
};

function parseBrand(json) {
  if (!json) return { offer: '', prizes: {}, cta: null, terms: '' };
  try { const b = JSON.parse(json); return { offer: b.offer || '', prizes: b.prizes || {}, cta: b.cta || null, terms: b.terms || '' }; }
  catch { return { offer: '', prizes: {}, cta: null, terms: '' }; }
}

export function hydrate(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    season: row.season,
    event: row.event || DEFAULT_EVENT,
    gameId: row.game_id || null,
    seasonLabel: getEvent(row.event || DEFAULT_EVENT).seasonLabel(row.season),
    grid: JSON.parse(row.grid),
    winDigits: row.win_digits ? JSON.parse(row.win_digits) : null,
    loseDigits: row.lose_digits ? JSON.parse(row.lose_digits) : null,
    payouts: JSON.parse(row.payouts),
    teamColor: row.team_color || null,
    theme: THEMES.includes(row.theme) ? row.theme : 'auto',
    sponsor: row.sponsor_name ? { name: row.sponsor_name, url: row.sponsor_url || null, logo: row.sponsor_logo ? `/media/${row.sponsor_logo}` : null } : null,
    sponsorLogoKey: row.sponsor_logo || null,
    squarePrice: row.square_price || 0,
    payHandles: row.pay_handles ? JSON.parse(row.pay_handles) : null,
    paid: parsePaid(row.paid_squares),
    reminders: row.pay_reminders ? JSON.parse(row.pay_reminders) : {},
    adFree: Boolean(row.ad_free_at),
    adFreeAt: row.ad_free_at || null,
    kind: row.kind === 'branded' ? 'branded' : 'pool',
    brand: row.kind === 'branded' ? parseBrand(row.brand) : null,
    branded: Boolean(row.branded_at),
    brandedAt: row.branded_at || null,
    rules: { text: row.rules_text || '', url: row.rules_url || null, image: row.rules_image ? `/media/${row.rules_image}` : null },
    rulesImageKey: row.rules_image || null,
    hideNames: HIDE_NAMES.includes(row.hide_names) ? row.hide_names : 'never',
    claimsCloseMin: row.claims_close_min || 0,
    scoreOverrides: row.score_overrides ? JSON.parse(row.score_overrides) : {},
    practice: Boolean(row.practice_at),
    sidePot: row.side_pot ? JSON.parse(row.side_pot) : null,
    comments: !row.comments_off_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createBoardStore(db, tournament) {
  const q = {
    board: db.prepare('SELECT * FROM boards WHERE id = ?'),
    practiceOf: db.prepare(`SELECT b.* FROM boards b JOIN board_admins a ON a.board_id = b.id WHERE a.user_id = ? AND b.practice_at IS NOT NULL ORDER BY b.created_at LIMIT 1`),
    isAdmin: db.prepare('SELECT 1 FROM board_admins WHERE board_id = ? AND user_id = ?'),
    isFollower: db.prepare('SELECT 1 FROM board_followers WHERE board_id = ? AND user_id = ?'),
    adminCount: db.prepare('SELECT COUNT(*) AS n FROM board_admins WHERE board_id = ?'),
    boardsOfAdmin: db.prepare('SELECT COUNT(*) AS n FROM board_admins WHERE user_id = ?'),
    admins: db.prepare(`SELECT u.id, u.display_name AS displayName, u.email FROM board_admins a
                        JOIN users u ON u.id = a.user_id WHERE a.board_id = ? ORDER BY a.added_at`),
    nameTakenFor: db.prepare(`SELECT 1 FROM board_admins a JOIN boards b ON b.id = a.board_id
                              WHERE a.user_id = ? AND b.name = ? COLLATE NOCASE AND b.id <> ?`),
    audit: db.prepare('INSERT INTO audit_log (board_id, user_id, action, detail, at) VALUES (?, ?, ?, ?, ?)'),
  };

  const audit = (boardId, userId, action, detail) =>
    q.audit.run(boardId, userId, action, detail ? JSON.stringify(detail) : null, now().toISOString());

  function assertNameFree(userIds, name, boardId = '') {
    for (const uid of userIds) {
      if (q.nameTakenFor.get(uid, name, boardId)) {
        throw conflict(`"${name}" is already used by ${uid === userIds[0] ? 'one of your boards' : "a co-admin's board"}. Board names must be unique per admin.`);
      }
    }
  }

  async function isLocked(board) {
    const t = await tournament.tipoff(board.event, board.season, board.gameId);
    return { locked: now().getTime() >= Date.parse(t), tipoff: t };
  }

  return {
    audit,
    get(id) { return hydrate(q.board.get(id)); },
    role(boardId, userId) {
      if (!userId) return null;
      if (q.isAdmin.get(boardId, userId)) return 'admin';
      if (q.isFollower.get(boardId, userId)) return 'viewer';
      return null;
    },
    requireAdmin(boardId, userId) {
      const b = this.get(boardId);
      // Same response for "missing" and "not yours" so ids cannot be probed.
      if (!b || !q.isAdmin.get(boardId, userId)) throw notFound('Board not found.');
      return b;
    },
    isLocked,
    // A new board must follow an event (or, for single-game events, a game) that hasn't started:
    // once it has, nothing on the board could ever change, so the board would be useless.
    async assertOpen(eventId, gameId = null) {
      const ev = getEvent(eventId);
      const t = await tournament.tipoff(ev.id, ev.currentSeason(now()), gameId);
      if (t && now().getTime() >= Date.parse(t)) {
        throw locked(gameId
          ? 'That game has already kicked off. Pick one that hasn\'t started.'
          : `${ev.name} has already started (${new Date(t).toUTCString()}). Pick an event that hasn't begun.`);
      }
    },
    async assertEditable(board) {
      const l = await isLocked(board);
      if (l.locked) throw locked(`This board locked at tipoff (${new Date(l.tipoff).toUTCString()}). Names, numbers and payouts can no longer change.`);
    },
    admins(boardId) { return q.admins.all(boardId); },
    isAdminAnywhere(userId) { return q.boardsOfAdmin.get(userId).n > 0; },

    listForUser(userId) {
      return db.prepare(`
        SELECT b.*, 'admin' AS role FROM boards b JOIN board_admins a ON a.board_id = b.id WHERE a.user_id = ?
        UNION ALL
        SELECT b.*, 'viewer' AS role FROM boards b JOIN board_followers f ON f.board_id = b.id
          WHERE f.user_id = ? AND NOT EXISTS (SELECT 1 FROM board_admins a2 WHERE a2.board_id = b.id AND a2.user_id = ?)
        ORDER BY season DESC, name COLLATE NOCASE`).all(userId, userId, userId)
        .map(r => ({ ...hydrate(r), role: r.role }));
    },

    // `from` is a template: another board of this admin's whose names, look and payment setup
    // carry over (payouts too, when the event is the same). Numbers are never copied, so the
    // new board gets a fresh draw, and paid marks start clear.
    // opts.kind 'branded' makes a business board: the business name becomes the sponsor line,
    // there is no price per square and no payment handles (no money moves for these), and the
    // brand (offer, prizes, link) starts empty for the editor to fill.
    create(userId, name, eventId = DEFAULT_EVENT, gameId = null, from = null, opts = {}) {
      const event = getEvent(eventId);
      const season = event.currentSeason(now());
      const grid = from ? from.grid : emptyGrid();
      const payouts = from && from.event === event.id ? from.payouts : event.defaultPayouts;
      const branded = opts.kind === 'branded' || (!opts.kind && from?.kind === 'branded');
      const sponsorName = branded ? (opts.business || from?.sponsor?.name || null) : (from?.sponsor?.name || null);
      const brand = branded ? JSON.stringify(from?.kind === 'branded' && from.brand ? from.brand : { offer: '', prizes: {}, cta: null, terms: '' }) : null;
      return tx(db, () => {
        assertNameFree([userId], name);
        const id = uuid();
        const t = now().toISOString();
        // House rules and claim settings carry over too (the rules photo stays with the old board).
        db.prepare(`INSERT INTO boards (id, name, season, event, game_id, grid, win_digits, lose_digits, payouts,
                      team_color, theme, sponsor_name, sponsor_url, square_price, pay_handles, kind, brand,
                      rules_text, rules_url, hide_names, claims_close_min, created_by, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(id, name, season, event.id, event.singleGame ? gameId : null, JSON.stringify(grid), JSON.stringify(payouts),
            from?.teamColor || null, from?.theme && from.theme !== 'auto' ? from.theme : null, sponsorName, from?.sponsor?.url || null,
            branded ? 0 : (from?.squarePrice || 0), !branded && from?.payHandles ? JSON.stringify(from.payHandles) : null,
            branded ? 'branded' : null, brand,
            from?.rules?.text || null, from?.rules?.url || null, from?.hideNames && from.hideNames !== 'never' ? from.hideNames : null, from?.claimsCloseMin || 0,
            userId, t, t);
        db.prepare('INSERT INTO board_admins (board_id, user_id, added_at) VALUES (?, ?, ?)').run(id, userId, t);
        audit(id, userId, 'board.create', { name, event: event.id, ...(branded && { kind: 'branded' }), ...(from && { from: from.id, fromName: from.name }) });
        return this.get(id);
      });
    },

    // A practice board (docs/API.md "Practice board"): last season's Super Bowl, every square
    // filled with made-up names (and the organizer's own on four), numbers drawn, default payouts,
    // a price per square with most squares paid. One per admin; it never counts as their one board.
    practiceOf(userId) { const r = q.practiceOf.get(userId); return r ? hydrate(r) : null; },
    createPractice(userId, { grid, winDigits, loseDigits, season, rulesText }) {
      let name = 'Practice board';
      for (let n = 2; q.nameTakenFor.get(userId, name, ''); n++) name = `Practice board ${n}`;
      const b = this.create(userId, name, 'superbowl'); // its own transaction
      const paid = grid.map((row, r) => row.map((_, c) => (r * 7 + c * 3) % 10 < 7)); // ~70% paid, spread around
      db.prepare(`UPDATE boards SET season = ?, practice_at = ?, win_digits = ?, lose_digits = ?, square_price = 20, paid_squares = ?,
                    pay_handles = ?, rules_text = ?, grid = ? WHERE id = ?`)
        .run(season, now().toISOString(), JSON.stringify(winDigits), JSON.stringify(loseDigits), serializePaid(paid),
          JSON.stringify({ venmo: 'practice-pool' }), rulesText, JSON.stringify(grid), b.id);
      audit(b.id, userId, 'board.digits_drawn', {});
      return this.get(b.id);
    },

    // The business's offer, prizes and link. Cosmetic, so allowed after the board locks.
    updateBrand(board, userId, patch) {
      if (board.kind !== 'branded') throw bad('Only a branded board has a brand.');
      const cur = board.brand || { offer: '', prizes: {}, cta: null, terms: '' };
      const next = {
        offer: patch.offer !== undefined ? patch.offer : cur.offer,
        prizes: patch.prizes !== undefined ? Object.fromEntries(Object.entries(patch.prizes).filter(([, v]) => v)) : cur.prizes,
        cta: patch.cta !== undefined ? patch.cta : cur.cta,
        terms: patch.terms !== undefined ? patch.terms : cur.terms,
      };
      db.prepare('UPDATE boards SET brand = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), now().toISOString(), board.id);
      audit(board.id, userId, 'board.brand_changed', { fields: Object.keys(patch) });
      return this.get(board.id);
    },

    async update(board, userId, patch, action = 'board.update') {
      await this.assertEditable(board);
      patch = { ...patch };
      if (patch.event !== undefined && patch.event !== board.event) {
        // Switching events: the new event must not have started, and its payout units differ.
        const ev = getEvent(patch.event);
        patch.season = ev.currentSeason(now());
        const t = await tournament.tipoff(ev.id, patch.season);
        if (now().getTime() >= Date.parse(t)) {
          throw locked(`${ev.name} has already started (${new Date(t).toUTCString()}). Pick an event that hasn't begun.`);
        }
        if (patch.payouts === undefined) patch.payouts = ev.defaultPayouts;
        if (patch.gameId === undefined) patch.gameId = null;
        action = 'board.event_changed';
      } else {
        delete patch.event;
      }
      const eventId = patch.event ?? board.event;
      if (patch.gameId !== undefined) {
        // Only single-game events pick a game; it must be one ESPN lists and not yet started.
        const ev = getEvent(eventId);
        if (!ev.singleGame) {
          patch.gameId = null;
        } else if (patch.gameId !== null) {
          const season = patch.season ?? board.season;
          const t = await tournament.forBoard(eventId, season, patch.gameId);
          if (!t.game || t.game.id !== patch.gameId) {
            throw bad('That game is not in the schedule.', { gameId: 'Pick a game from the list.' });
          }
          if (t.locked) throw locked('That game has already kicked off. Pick one that hasn\'t started.');
        }
        if (patch.gameId !== board.gameId && action === 'board.update') action = 'board.game_changed';
      }
      if (patch.payouts !== undefined) {
        const r = payoutsFor(eventId).safeParse(patch.payouts);
        if (!r.success) {
          const msg = 'Payouts must list exactly the rounds of this board\'s event.';
          throw bad(msg, { payouts: msg });
        }
      }
      // Which squares changed hands, so the public activity log can say who was added or
      // removed (capped: a pasted list can touch the whole grid at once).
      const detail = { fields: Object.keys(patch) };
      if (patch.grid) {
        const cells = [];
        for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) {
          const from = board.grid[r][c] || '', to = patch.grid[r][c] || '';
          if (from !== to) cells.push({ r, c, from, to });
        }
        if (cells.length) { detail.cells = cells.slice(0, 100); detail.cellCount = cells.length; }
      }
      return tx(db, () => {
        const next = { ...board, ...patch };
        if (patch.name !== undefined && patch.name !== board.name) {
          assertNameFree(this.admins(board.id).map(a => a.id), patch.name, board.id);
        }
        db.prepare(`UPDATE boards SET name = ?, event = ?, season = ?, game_id = ?, grid = ?, win_digits = ?, lose_digits = ?, payouts = ?, updated_at = ? WHERE id = ?`)
          .run(next.name, next.event, next.season, next.gameId ?? null, JSON.stringify(next.grid),
            next.winDigits ? JSON.stringify(next.winDigits) : null,
            next.loseDigits ? JSON.stringify(next.loseDigits) : null,
            JSON.stringify(next.payouts), now().toISOString(), board.id);
        audit(board.id, userId, action, detail);
        return this.get(board.id);
      });
    },

    // House rules and claim settings. Rules are words, so they stay editable after the lock
    // (every change is on the public activity log); the claim settings only matter before it.
    updateSettings(board, userId, patch) {
      const next = {
        rulesText: patch.rulesText !== undefined ? patch.rulesText : board.rules.text,
        rulesUrl: patch.rulesUrl !== undefined ? patch.rulesUrl : board.rules.url,
        hideNames: patch.hideNames !== undefined ? patch.hideNames : board.hideNames,
        claimsCloseMin: patch.claimsCloseMin !== undefined ? patch.claimsCloseMin : board.claimsCloseMin,
        sidePot: patch.sidePot !== undefined ? patch.sidePot : board.sidePot,
        comments: patch.comments !== undefined ? patch.comments : board.comments,
      };
      db.prepare('UPDATE boards SET rules_text = ?, rules_url = ?, hide_names = ?, claims_close_min = ?, side_pot = ?, comments_off_at = ?, updated_at = ? WHERE id = ?')
        .run(next.rulesText || null, next.rulesUrl || null, next.hideNames === 'never' ? null : next.hideNames, next.claimsCloseMin,
          next.sidePot ? JSON.stringify(next.sidePot) : null, next.comments ? null : now().toISOString(),
          now().toISOString(), board.id);
      const rules = ['rulesText', 'rulesUrl'].filter(k => patch[k] !== undefined && patch[k] !== (k === 'rulesText' ? board.rules.text : board.rules.url));
      const settings = ['hideNames', 'claimsCloseMin', 'comments'].filter(k => patch[k] !== undefined && patch[k] !== board[k]);
      if (patch.sidePot !== undefined && JSON.stringify(patch.sidePot) !== JSON.stringify(board.sidePot)) settings.push('sidePot');
      if (rules.length) audit(board.id, userId, 'board.rules_changed', { fields: rules });
      if (settings.length) audit(board.id, userId, 'board.settings_changed', { fields: settings, hideNames: next.hideNames, claimsCloseMin: next.claimsCloseMin, sidePot: next.sidePot, comments: next.comments });
      return this.get(board.id);
    },

    // Scores entered by hand for one game (the feed is wrong, late or down). Allowed only once the
    // board is locked, i.e. the game can be under way. `game` is the feed's game, for the log.
    setScoreOverride(board, userId, game, ov, quarters) {
      const next = { ...board.scoreOverrides, [game.id]: { periods: ov.periods, final: ov.final, note: ov.note || '', quarters: !!quarters, at: now().toISOString(), by: userId } };
      db.prepare('UPDATE boards SET score_overrides = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), now().toISOString(), board.id);
      const last = ov.periods[ov.periods.length - 1];
      audit(board.id, userId, 'score.override', { gameId: game.id, game: `${game.away.short} at ${game.home.short}`,
        score: `${game.away.short} ${last.away}, ${game.home.short} ${last.home}${ov.final ? ' (final)' : ''}`, final: ov.final });
      return this.get(board.id);
    },
    clearScoreOverride(board, userId, game) {
      if (!board.scoreOverrides[game.id]) return board;
      const next = Object.fromEntries(Object.entries(board.scoreOverrides).filter(([k]) => k !== game.id));
      db.prepare('UPDATE boards SET score_overrides = ?, updated_at = ? WHERE id = ?').run(Object.keys(next).length ? JSON.stringify(next) : null, now().toISOString(), board.id);
      audit(board.id, userId, 'score.revert', { gameId: game.id, game: `${game.away.short} at ${game.home.short}` });
      return this.get(board.id);
    },

    // The rules attachment (a photo of the rules sheet) lives in the media store like the logo.
    setRulesImage(board, userId, key) {
      db.prepare('UPDATE boards SET rules_image = ?, updated_at = ? WHERE id = ?').run(key, now().toISOString(), board.id);
      audit(board.id, userId, 'board.rules_changed', { fields: [key ? 'rulesImage' : 'rulesImageRemoved'] });
      return { board: this.get(board.id), dropped: board.rulesImageKey && board.rulesImageKey !== key ? board.rulesImageKey : null };
    },

    updateLook(board, userId, look) {
      const next = {
        teamColor: look.teamColor !== undefined ? look.teamColor : board.teamColor,
        theme: look.theme !== undefined ? look.theme : board.theme,
        sponsor: look.sponsor !== undefined ? look.sponsor : board.sponsor,
      };
      // Clearing the sponsor drops its logo too; the caller deletes the file (see droppedLogo).
      const keepLogo = next.sponsor ? board.sponsorLogoKey : null;
      db.prepare('UPDATE boards SET team_color = ?, theme = ?, sponsor_name = ?, sponsor_url = ?, sponsor_logo = ?, updated_at = ? WHERE id = ?')
        .run(next.teamColor, next.theme === 'auto' ? null : next.theme, next.sponsor ? next.sponsor.name : null, next.sponsor ? next.sponsor.url || null : null, keepLogo,
          now().toISOString(), board.id);
      audit(board.id, userId, 'board.look_changed', { fields: Object.keys(look) });
      const updated = this.get(board.id);
      updated.droppedLogo = keepLogo ? null : board.sponsorLogoKey;
      return updated;
    },

    // The sponsor logo lives in the media store; the board keeps only its key. Returns the
    // board and the key that is no longer referenced, for the caller to delete.
    setSponsorLogo(board, userId, key) {
      db.prepare('UPDATE boards SET sponsor_logo = ?, updated_at = ? WHERE id = ?').run(key, now().toISOString(), board.id);
      audit(board.id, userId, key ? 'board.logo_set' : 'board.logo_removed');
      return { board: this.get(board.id), dropped: board.sponsorLogoKey && board.sponsorLogoKey !== key ? board.sponsorLogoKey : null };
    },

    // Payment tracking: price, handles and paid flags. Money is collected outside the app, so
    // this stays editable after the board locks (people pay up during the games).
    updatePayments(board, userId, patch) {
      if (board.kind === 'branded') throw bad('A branded board collects no money: there is no price per square and nothing to mark paid.');
      // The price is fixed once money has been collected against it: a different price would
      // silently change what "collected" and "still owed" mean for squares already paid.
      if (patch.squarePrice !== undefined && patch.squarePrice !== board.squarePrice
        && board.paid.some(row => row.some(Boolean)) && board.grid.some((row, r) => row.some((nm, c) => nm && board.paid[r][c]))) {
        throw new HttpError(409, 'price_locked', 'The price per square is locked once a square is marked paid. Unmark the payments first if it really has to change.');
      }
      const next = {
        squarePrice: patch.squarePrice !== undefined ? patch.squarePrice : board.squarePrice,
        payHandles: patch.payHandles !== undefined ? cleanHandles(patch.payHandles) : board.payHandles,
        paid: patch.paid !== undefined ? patch.paid.map(r => [...r]) : board.paid.map(r => [...r]),
        reminders: { ...(board.reminders || {}) },
      };
      for (const sq of patch.squares || []) next.paid[sq.r][sq.c] = sq.paid;
      const t = now().toISOString();
      const onBoard = new Set(board.grid.flat().filter(Boolean).map(n => n.toLowerCase()));
      for (const nm of patch.remind || []) if (onBoard.has(nm.toLowerCase())) next.reminders[nm] = t;
      // Reminders for names no longer on the board fall away.
      for (const nm of Object.keys(next.reminders)) if (!onBoard.has(nm.toLowerCase())) delete next.reminders[nm];
      db.prepare('UPDATE boards SET square_price = ?, pay_handles = ?, paid_squares = ?, pay_reminders = ?, updated_at = ? WHERE id = ?')
        .run(next.squarePrice, next.payHandles ? JSON.stringify(next.payHandles) : null, serializePaid(next.paid),
          Object.keys(next.reminders).length ? JSON.stringify(next.reminders) : null, t, board.id);
      const changed = Object.keys(patch).filter(k => patch[k] !== undefined && k !== 'remind');
      if (patch.squares) changed.push(`${patch.squares.length} square${patch.squares.length === 1 ? '' : 's'}`);
      if (patch.remind) changed.push(`reminded ${patch.remind.length}`);
      audit(board.id, userId, 'board.payments', { fields: changed });
      return this.get(board.id);
    },

    remove(board, userId) {
      tx(db, () => {
        // An admin must keep at least one board — check every admin of this board. A practice
        // board is the exception: it exists to be thrown away.
        for (const a of board.practice ? [] : this.admins(board.id)) {
          if (q.boardsOfAdmin.get(a.id).n <= 1) {
            throw conflict(a.id === userId
              ? 'This is your only board. Admins need at least one board — rename or reset it instead.'
              : `${a.displayName} has no other board. Remove them as co-admin first.`);
          }
        }
        db.prepare('DELETE FROM boards WHERE id = ?').run(board.id);
        audit(null, userId, 'board.delete', { boardId: board.id, name: board.name });
      });
    },

    addAdmin(board, actorId, email) {
      return tx(db, () => {
        const u = db.prepare('SELECT id, display_name FROM users WHERE email = ? COLLATE NOCASE').get(email);
        // Do not reveal whether an email is registered beyond what is needed to act.
        if (!u) throw notFound('No account uses that email. Ask them to sign up first, then add them.');
        if (q.isAdmin.get(board.id, u.id)) throw conflict('They are already an admin of this board.');
        if (q.adminCount.get(board.id).n >= MAX_ADMINS) throw conflict(`A board can have at most ${MAX_ADMINS} admins.`);
        assertNameFree([u.id], board.name, board.id);
        db.prepare('INSERT INTO board_admins (board_id, user_id, added_at) VALUES (?, ?, ?)').run(board.id, u.id, now().toISOString());
        db.prepare('DELETE FROM board_followers WHERE board_id = ? AND user_id = ?').run(board.id, u.id);
        audit(board.id, actorId, 'admin.add', { userId: u.id });
        return this.admins(board.id);
      });
    },

    removeAdmin(board, actorId, targetId) {
      return tx(db, () => {
        if (!q.isAdmin.get(board.id, targetId)) throw notFound('That person is not an admin of this board.');
        if (q.adminCount.get(board.id).n <= 1) throw conflict('Every board needs at least one admin.');
        if (q.boardsOfAdmin.get(targetId).n <= 1) {
          throw conflict(targetId === actorId
            ? 'You cannot leave your only board. Admins need at least one board.'
            : 'This is their only board. Admins need at least one board.');
        }
        db.prepare('DELETE FROM board_admins WHERE board_id = ? AND user_id = ?').run(board.id, targetId);
        audit(board.id, actorId, 'admin.remove', { userId: targetId });
        return this.admins(board.id);
      });
    },

    // ── Share links: random 256-bit tokens, only the SHA-256 is stored ──
    createShareLink(boardId, userId, label) {
      const token = randomToken(32);
      const id = uuid();
      db.prepare('INSERT INTO share_links (id, board_id, token_hash, label, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, boardId, sha256(token), label || null, userId, now().toISOString());
      audit(boardId, userId, 'share.create', { linkId: id, label });
      return { id, token };
    },
    listShareLinks(boardId) {
      return db.prepare(`SELECT id, label, created_at AS createdAt, revoked_at AS revokedAt, last_used_at AS lastUsedAt
                         FROM share_links WHERE board_id = ? ORDER BY created_at DESC`).all(boardId);
    },
    revokeShareLink(boardId, linkId, userId) {
      const r = db.prepare('UPDATE share_links SET revoked_at = ? WHERE id = ? AND board_id = ? AND revoked_at IS NULL')
        .run(now().toISOString(), linkId, boardId);
      if (!r.changes) throw notFound('Link not found.');
      audit(boardId, userId, 'share.revoke', { linkId });
    },
    resolveShareToken(token) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
      const row = db.prepare('SELECT id, board_id FROM share_links WHERE token_hash = ? AND revoked_at IS NULL').get(sha256(token));
      if (!row) return null;
      db.prepare('UPDATE share_links SET last_used_at = ? WHERE id = ?').run(now().toISOString(), row.id);
      return row.board_id;
    },

    follow(boardId, userId) {
      if (q.isAdmin.get(boardId, userId)) return;
      db.prepare('INSERT OR IGNORE INTO board_followers (board_id, user_id, added_at) VALUES (?, ?, ?)').run(boardId, userId, now().toISOString());
    },
    unfollow(boardId, userId) {
      db.prepare('DELETE FROM board_followers WHERE board_id = ? AND user_id = ?').run(boardId, userId);
    },

    auditFor(boardId, limit = 50) {
      return db.prepare(`SELECT l.action, l.detail, l.at, u.display_name AS actor FROM audit_log l
                         LEFT JOIN users u ON u.id = l.user_id WHERE l.board_id = ? ORDER BY l.id DESC LIMIT ?`)
        .all(boardId, limit).map(r => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null }));
    },
    assertCanAccess(boardId, userId) {
      if (!this.role(boardId, userId)) throw forbidden();
    },
  };
}
