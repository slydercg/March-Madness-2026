// Email updates for participants (docs/API.md "Email updates"): anyone on a board leaves an
// address, confirms it from the email, and then hears when the numbers are drawn, the day before
// kickoff, when a payout unit goes final, and when the pool is over. The organizer can also
// email everyone who subscribed. Sending happens in run(), from the housekeeping job (hourly,
// every five minutes while a game is live) and right after a draw.
//
// Nothing is sent twice: every event on a board has a key in subscriber_sent. When someone
// confirms, the board's current state is marked as sent, so a new subscriber is not flooded
// with what already happened.
import { z } from 'zod';
import { config, now } from '../config.js';
import { randomToken } from '../security/crypto.js';
import { bad, conflict, notFound } from '../security/middleware.js';
import { computeBoardResults, applyOverrides, money } from './pool.js';
import { getEvent } from './events.js';

export const MAX_SUBSCRIBERS = 200;   // per board
export const BROADCASTS_PER_DAY = 3;  // organizer emails per board per UTC day
const KICKOFF_WINDOW_MS = 26 * 3600e3; // "tomorrow" reminder: within 26 hours of kickoff

export const Email = z.string().trim().toLowerCase().email('Enter a valid email').max(254);
export const SubscribeBody = z.object({
  email: Email,
  name: z.string().trim().max(40).optional().transform(v => v || null),
  captchaToken: z.string().max(2048).optional(),
}).strict();
export const BroadcastBody = z.object({
  message: z.string().max(1000).transform(s => s.replace(/\r\n?/g, '\n').trim()).pipe(z.string().min(1, 'Write the message first.')),
}).strict();

const boardLink = id => `${config.publicOrigin}/#/b/${id}`;
const footer = token => `\n\nYou get these because you asked for updates on this board. To stop them, open:\n${config.publicOrigin}/#/updates/stop/${token}\n\nSquares Pool\nhttps://playsquarespool.com`;

export function confirmMessage({ to, board, token }) {
  return {
    to,
    subject: `Confirm updates for ${board.name}`,
    text: `You asked for email updates on the Squares Pool board "${board.name}": when the numbers are drawn, the day before ${getEvent(board.event).startWord || 'kickoff'}, each time a payout is decided, and the final results.

To confirm, open this link:

${config.publicOrigin}/#/updates/confirm/${token}

If you didn't ask for this, ignore it and nothing will be sent.

Squares Pool
https://playsquarespool.com`,
  };
}

export function createUpdatesService({ db, tournament, mail, boards, log = console }) {
  const q = {
    insert: db.prepare(`INSERT INTO board_subscribers (id, board_id, email, name, token, created_at) VALUES (?, ?, ?, ?, ?, ?)`),
    byEmail: db.prepare('SELECT * FROM board_subscribers WHERE board_id = ? AND email = ?'),
    byToken: db.prepare('SELECT * FROM board_subscribers WHERE token = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM board_subscribers WHERE board_id = ? AND unsubscribed_at IS NULL'),
    confirmed: db.prepare('SELECT * FROM board_subscribers WHERE board_id = ? AND confirmed_at IS NOT NULL AND unsubscribed_at IS NULL ORDER BY created_at'),
    all: db.prepare('SELECT email, name, confirmed_at, created_at FROM board_subscribers WHERE board_id = ? AND unsubscribed_at IS NULL ORDER BY created_at'),
    confirm: db.prepare('UPDATE board_subscribers SET confirmed_at = ?, unsubscribed_at = NULL WHERE id = ?'),
    stop: db.prepare('UPDATE board_subscribers SET unsubscribed_at = ? WHERE id = ?'),
    resend: db.prepare('UPDATE board_subscribers SET name = COALESCE(?, name), created_at = ? WHERE id = ?'),
    sent: db.prepare('SELECT key FROM subscriber_sent WHERE board_id = ?'),
    markSent: db.prepare('INSERT OR IGNORE INTO subscriber_sent (board_id, key, at) VALUES (?, ?, ?)'),
    broadcastsToday: db.prepare(`SELECT COUNT(*) AS n FROM subscriber_sent WHERE board_id = ? AND key LIKE 'broadcast:%' AND at >= ?`),
    boardsWithSubscribers: db.prepare(`SELECT DISTINCT b.* FROM boards b JOIN board_subscribers s ON s.board_id = b.id
      WHERE s.confirmed_at IS NOT NULL AND s.unsubscribed_at IS NULL AND b.practice_at IS NULL`),
  };
  const sentKeys = boardId => new Set(q.sent.all(boardId).map(r => r.key));

  async function deliver(subscribers, build) {
    let n = 0;
    for (const s of subscribers) {
      try { await mail.send(build(s)); n++; } catch (e) { log.error?.(`[updates] send to subscriber ${s.id}: ${e?.message || e}`); }
    }
    return n;
  }

  // What has happened on a board, as keys, plus the text for each. The draw, the eve of kickoff,
  // each decided payout unit, and the end of the pool.
  function pendingEvents(board, t, locked, tipoff, sent) {
    const ev = getEvent(board.event);
    const word = ev.startWord || 'kickoff';
    const games = applyOverrides(t.games, board.scoreOverrides);
    const { results, leaderboard, totals } = computeBoardResults(board, games);
    const out = [];
    const drawn = !!(board.winDigits && board.loseDigits);
    if (drawn && !sent.has('drawn')) out.push({ key: 'drawn', subject: `${board.name}: the numbers are drawn`, text: `The numbers for "${board.name}" are on the board. Open it to find your squares:\n\n${boardLink(board.id)}` });
    const msToKick = tipoff ? Date.parse(tipoff) - now().getTime() : null;
    if (msToKick != null && msToKick > 0 && msToKick <= KICKOFF_WINDOW_MS && !sent.has('kickoff')) {
      const when = new Date(tipoff).toLocaleString('en-US', { weekday: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York', timeZoneName: 'short' });
      out.push({ key: 'kickoff', subject: `${board.name}: ${word} is ${when}`, text: `"${board.name}" locks at ${word}, ${when}. ${drawn ? 'The numbers are drawn.' : 'The numbers will be drawn before then.'}${board.squarePrice ? ' If you still owe for your squares, now is the time.' : ''}\n\n${boardLink(board.id)}` });
    }
    const finals = results.filter(r => r.status === 'post' && !sent.has(`result:${r.gameId}:${r.payoutKey}`));
    if (finals.length) {
      const lines = finals.map(r => `${r.unitLabel || 'Final'}: ${r.home.short} ${r.payoutKey?.startsWith('q') || r.payoutKey === 'final' ? r.winScore : ''}${r.payoutKey?.startsWith('q') || r.payoutKey === 'final' ? `, ${r.away.short} ${r.loseScore}` : `${r.winScore}–${r.loseScore}`} → ${r.holder || 'an open square'}${r.prize ? ` wins ${money(r.prize)}` : ''}${(r.extras || []).filter(x => x.prize).map(x => `; ${x.holder || 'open square'} ${money(x.prize)} (${x.kind})`).join('')}`);
      out.push({ keys: finals.map(r => `result:${r.gameId}:${r.payoutKey}`), subject: `${board.name}: ${finals.length === 1 ? `${finals[0].unitLabel || 'a payout'} is decided` : `${finals.length} payouts decided`}`,
        text: `${lines.join('\n')}\n\nSee the board:\n${boardLink(board.id)}` });
    }
    const over = games.length > 0 && !t.partial && games.every(g => g.status === 'post') && locked;
    if (over && !sent.has('final')) {
      const top = leaderboard.slice(0, 5).map((r, i) => `${i + 1}. ${r.name} — ${money(r.total)} (${r.wins} win${r.wins === 1 ? '' : 's'})`);
      out.push({ key: 'final', subject: `${board.name}: final results`, text: `The pool is over. ${money(totals.paid)} was paid out.${top.length ? `\n\n${top.join('\n')}` : ''}\n\nThe full recap, with every winning square:\n${boardLink(board.id)}/recap` });
    }
    return out;
  }

  return {
    // ── Subscribing ─────────────────────────────────────────────────────────
    async subscribe(board, body) {
      if (q.count.get(board.id).n >= MAX_SUBSCRIBERS) throw conflict('This board has as many email subscribers as it can take.');
      const t = now().toISOString();
      let row = q.byEmail.get(board.id, body.email);
      if (row && row.confirmed_at && !row.unsubscribed_at) return { status: 'confirmed' };
      if (row) { q.resend.run(body.name, t, row.id); }
      else { q.insert.run(randomToken(10), board.id, body.email, body.name, randomToken(24), t); row = q.byEmail.get(board.id, body.email); }
      await mail.send(confirmMessage({ to: body.email, board, token: row.token }));
      return { status: 'pending' };
    },
    confirm(token) {
      const row = q.byToken.get(String(token || ''));
      if (!row) throw notFound('That link is not valid any more.');
      const board = boards.get(row.board_id);
      if (!board) throw notFound('That board no longer exists.');
      const first = !row.confirmed_at;
      q.confirm.run(now().toISOString(), row.id);
      if (first && q.confirmed.all(board.id).length === 1) this.seed(board).catch(() => {});
      return { board: { id: board.id, name: board.name }, email: row.email };
    },
    stop(token) {
      const row = q.byToken.get(String(token || ''));
      if (!row) throw notFound('That link is not valid any more.');
      q.stop.run(now().toISOString(), row.id);
      const board = boards.get(row.board_id);
      return { board: board ? { id: board.id, name: board.name } : null, email: row.email };
    },
    // The first subscriber on a board must not be told everything that already happened.
    async seed(board) {
      const sent = sentKeys(board.id);
      try {
        const t = await tournament.forBoard(board.event, board.season, board.gameId);
        const { locked, tipoff } = await boards.isLocked(board);
        for (const e of pendingEvents(board, t, locked, tipoff, sent)) {
          for (const k of e.keys || [e.key]) q.markSent.run(board.id, k, now().toISOString());
        }
      } catch (e) { log.warn?.(`[updates] seed ${board.id}: ${e?.message || e}`); }
    },
    list(boardId) { return q.all.all(boardId).map(r => ({ email: r.email, name: r.name, confirmed: !!r.confirmed_at, at: r.created_at })); },
    count(boardId) { return q.count.get(boardId).n; },

    // ── Organizer broadcast ─────────────────────────────────────────────────
    async broadcast(board, message, actor) {
      const day = now().toISOString().slice(0, 10) + 'T00:00:00.000Z';
      const used = q.broadcastsToday.get(board.id, day).n;
      if (used >= BROADCASTS_PER_DAY) throw conflict(`Up to ${BROADCASTS_PER_DAY} emails a day per board. Try again tomorrow.`);
      const subs = q.confirmed.all(board.id);
      if (!subs.length) throw bad('Nobody has confirmed email updates on this board yet.');
      const sent = await deliver(subs, s => ({ to: s.email, subject: `${board.name}: a note from ${actor || 'your organizer'}`,
        text: `${message}\n\n${boardLink(board.id)}${footer(s.token)}` }));
      q.markSent.run(board.id, `broadcast:${now().toISOString()}`, now().toISOString());
      return { sent, left: BROADCASTS_PER_DAY - used - 1 };
    },

    // ── Housekeeping ────────────────────────────────────────────────────────
    async run(hydrate) {
      if (!tournament) return 0;
      let n = 0;
      for (const row of q.boardsWithSubscribers.all()) {
        const board = hydrate(row);
        try {
          const t = await tournament.forBoard(board.event, board.season, board.gameId);
          const { locked, tipoff } = await boards.isLocked(board);
          const events = pendingEvents(board, t, locked, tipoff, sentKeys(board.id));
          if (!events.length) continue;
          const subs = q.confirmed.all(board.id);
          for (const e of events) {
            n += await deliver(subs, s => ({ to: s.email, subject: e.subject, text: `${e.text}${footer(s.token)}` }));
            for (const k of e.keys || [e.key]) q.markSent.run(board.id, k, now().toISOString());
          }
        } catch (e) { log.warn?.(`[updates] board ${board.id}: ${e?.message || e}`); }
      }
      return n;
    },
    async anyLive(hydrate) {
      if (!tournament) return false;
      for (const row of q.boardsWithSubscribers.all()) {
        const board = hydrate(row);
        try {
          const t = await tournament.forBoard(board.event, board.season, board.gameId);
          if (applyOverrides(t.games, board.scoreOverrides).some(g => g.status === 'in')) return true;
        } catch { /* feed down */ }
      }
      return false;
    },
  };
}
