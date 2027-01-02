// Organizer onboarding emails (docs/API.md "Tips for organizers"): three short notes in the
// first days after sign-up, each once, each tied to where the organizer's board stands, so a
// board that is already full or already drawn never gets the advice it no longer needs.
//   1. After a day: get the board filled (share link, paste names, printable sheet).
//   2. After three days: before kickoff (draw the numbers, payments, email updates).
//   3. After ten days: after the game (recap, clone next year, groups, pick'em).
// Only confirmed emails; every note ends with a stop link; Account has the switch too.
import { config, now } from '../config.js';
import { randomToken } from '../security/crypto.js';
import { getEvent } from './events.js';

const DAY = 86400e3;
export const TIPS = [
  { key: 'tip-fill', afterMs: 20 * 3600e3 },
  { key: 'tip-kickoff', afterMs: 3 * DAY },
  { key: 'tip-after', afterMs: 10 * DAY },
];
const MAX_PER_RUN = 200;
const origin = () => config.publicOrigin;
const footer = token => `\n\nYou get a few of these in your first days as an organizer. To stop them, open:\n${origin()}/#/tips/stop/${token}\n\nSquares Pool\nhttps://playsquarespool.com`;
const filled = grid => grid.flat().filter(s => String(s || '').trim()).length;

/**
 * The tips an organizer is due. `boards` are the non-practice boards they admin, hydrated;
 * `state` maps board id to {locked, tipoff}. Pure; unit-tested.
 */
export function pendingTips(user, boards, state, sent, at = now()) {
  const age = at.getTime() - Date.parse(user.createdAt);
  const out = [];
  const first = user.displayName.split(' ')[0];
  const word = b => getEvent(b.event).startWord || 'kickoff';
  const link = b => `${origin()}/#/b/${b.id}`;
  const edit = b => `${origin()}/#/admin/b/${b.id}`;

  if (age >= TIPS[0].afterMs && !sent.has('tip-fill')) {
    const b = boards.find(b => filled(b.grid) < 100 && !state[b.id]?.locked);
    if (b) out.push({ key: 'tip-fill', subject: `Getting “${b.name}” filled`, text:
`Hi ${first}, ${filled(b.grid) ? `${filled(b.grid)} of 100 squares on “${b.name}” have a name` : `“${b.name}” has 100 open squares`}. Three ways organizers fill a board fast:

1. Share the link. Anyone who opens it can take squares by name, no account needed:
${link(b)}

2. Paste a list. If you already have names in a text or a spreadsheet, paste them into the editor and they land on the grid in order, or mapped to positions:
${edit(b)}

3. Print the sheet. For a bar or a break room, a blank grid with your board name at the top:
${origin()}/squares-sheet.pdf

People who lose the link can find the board again with “Find my board” on the home page.` });
  }

  if (age >= TIPS[1].afterMs && !sent.has('tip-kickoff')) {
    const b = boards.find(b => !b.winDigits && !state[b.id]?.locked);
    if (b) out.push({ key: 'tip-kickoff', subject: `Before ${word(b)}: three things on “${b.name}”`, text:
`Hi ${first}, the numbers on “${b.name}” are not drawn yet. Before ${word(b)}:

1. Draw the numbers once the board is full (or as full as it will get). One tap in the editor; the draw goes on the board’s activity log so everyone can see it was random:
${edit(b)}

2. Track who has paid. The Payments tab keeps a running list and can send a reminder to anyone still owing.

3. Tell people to sign up for email updates on the board page. They hear when the numbers are drawn, the day before ${word(b)}, at each payout and at the end, and you can email everyone from the editor.` });
  }

  if (age >= TIPS[2].afterMs && !sent.has('tip-after')) {
    const b = boards[0];
    if (b) out.push({ key: 'tip-after', subject: `After the game: keep “${b.name}” for next year`, text:
`Hi ${first}, a few things organizers find after their first pool:

• Every board gets a recap page with every winning square, made for the group chat:
${link(b)}/recap

• Run it again next year with one tap: “Run this pool again” in the editor copies the rules, payouts and claim settings to a fresh board.

• Several boards (the playoffs, the Super Bowl, the tournament)? Put them in a group for one standings page across all of them, from My boards.

• For the NFL playoffs there is also a pick’em pool, next to your boards.

Thanks for running your pool on Squares Pool.` });
  }
  return out;
}

export function createOnboarding({ db, mail, boards, log = console }) {
  const q = {
    // Organizers with a confirmed email who have not stopped the tips and are not yet past every tip.
    due: db.prepare(`SELECT u.id, u.email, u.display_name, u.created_at, u.tips_token FROM users u
      WHERE u.email_verified_at IS NOT NULL AND u.tips_stopped_at IS NULL AND u.created_at <= ?
        AND EXISTS (SELECT 1 FROM board_admins a WHERE a.user_id = u.id)
        AND (SELECT COUNT(*) FROM user_mail_sent s WHERE s.user_id = u.id AND s.key LIKE 'tip-%') < ?
      ORDER BY u.created_at LIMIT ?`),
    boards: db.prepare(`SELECT b.* FROM boards b JOIN board_admins a ON a.board_id = b.id
      WHERE a.user_id = ? AND b.practice_at IS NULL ORDER BY b.created_at`),
    sent: db.prepare('SELECT key FROM user_mail_sent WHERE user_id = ?'),
    markSent: db.prepare('INSERT OR IGNORE INTO user_mail_sent (user_id, key, at) VALUES (?, ?, ?)'),
    byToken: db.prepare('SELECT id, email, tips_stopped_at FROM users WHERE tips_token = ?'),
    setToken: db.prepare('UPDATE users SET tips_token = ? WHERE id = ?'),
    stop: db.prepare('UPDATE users SET tips_stopped_at = ? WHERE id = ?'),
    resume: db.prepare('UPDATE users SET tips_stopped_at = NULL WHERE id = ?'),
  };
  return {
    /** The stop link in every tip. Returns the email it applied to. */
    stop(token) {
      const row = typeof token === 'string' && token.length >= 20 && token.length <= 100 ? q.byToken.get(token) : null;
      if (!row) return null;
      q.stop.run(now().toISOString(), row.id);
      return { email: row.email };
    },
    /** The switch on the Account page. */
    setEnabled(userId, enabled) {
      if (enabled) q.resume.run(userId); else q.stop.run(now().toISOString(), userId);
    },
    /** Hourly: send what is due, oldest accounts first, at most MAX_PER_RUN emails. */
    async run(hydrate, at = now()) {
      if (!mail) return 0;
      let n = 0;
      const cutoff = new Date(at.getTime() - TIPS[0].afterMs).toISOString();
      for (const u of q.due.all(cutoff, TIPS.length, MAX_PER_RUN)) {
        try {
          const mine = q.boards.all(u.id).map(hydrate);
          if (!mine.length) continue;
          const state = {};
          for (const b of mine) { try { state[b.id] = await boards.isLocked(b); } catch { state[b.id] = { locked: false }; } }
          const sent = new Set(q.sent.all(u.id).map(r => r.key));
          const user = { createdAt: u.created_at, displayName: u.display_name };
          let token = u.tips_token;
          if (!token) { token = randomToken(24); q.setToken.run(token, u.id); }
          // One tip per run per organizer, so a ten-day-old account never gets three at once.
          const tip = pendingTips(user, mine, state, sent, at)[0];
          if (!tip) continue;
          await mail.send({ to: u.email, subject: tip.subject, text: `${tip.text}${footer(token)}` });
          q.markSent.run(u.id, tip.key, now().toISOString());
          n++;
          if (n >= MAX_PER_RUN) break;
        } catch (e) { log.warn?.(`[tips] ${u.id}: ${e?.message || e}`); }
      }
      return n;
    },
  };
}
