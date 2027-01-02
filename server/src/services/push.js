// Push notifications: device registry, an outbox, and the two events people care about
// ("numbers are in" and "you won a square"). Enqueueing is cheap and synchronous; delivery
// happens in flush(), run by the hourly housekeeping job and right after a draw.
// Every message carries a dedupe key, so detecting the same win twice never sends twice.
import { now } from '../config.js';
import { tx } from '../schema.js';
import { computeBoardResults, applyOverrides } from './pool.js';
import { createApnsSender } from './push-apns.js';

const MAX_ATTEMPTS = 5;
const TOKEN_RE = /^[0-9a-fA-F]{64}$|^[\w:.-]{20,512}$/; // APNs hex, or FCM/web ids later

export function createPushService({ db, senders = [createApnsSender()], tournament = null, log = console } = {}) {
  const byPlatform = new Map(senders.map(s => [s.platform, s]));
  const q = {
    upsert: db.prepare(`INSERT INTO push_devices (token, user_id, platform, created_at, last_seen_at, failed_at)
                        VALUES (?, ?, ?, ?, ?, NULL)
                        ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform,
                          last_seen_at = excluded.last_seen_at, failed_at = NULL`),
    remove: db.prepare('DELETE FROM push_devices WHERE token = ? AND user_id = ?'),
    devicesOf: db.prepare('SELECT * FROM push_devices WHERE user_id = ? AND failed_at IS NULL'),
    countOf: db.prepare('SELECT COUNT(*) AS n FROM push_devices WHERE user_id = ? AND failed_at IS NULL'),
    enqueue: db.prepare(`INSERT OR IGNORE INTO push_outbox (user_id, board_id, kind, dedupe_key, title, body, url, created_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    pending: db.prepare(`SELECT * FROM push_outbox WHERE sent_at IS NULL AND attempts < ? ORDER BY created_at LIMIT ?`),
    sent: db.prepare('UPDATE push_outbox SET sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?'),
    failed: db.prepare('UPDATE push_outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?'),
    deviceFailed: db.prepare('UPDATE push_devices SET failed_at = ? WHERE token = ?'),
    audience: db.prepare(`SELECT user_id FROM board_admins WHERE board_id = ?
                          UNION SELECT user_id FROM board_followers WHERE board_id = ?`),
    admins: db.prepare('SELECT user_id FROM board_admins WHERE board_id = ?'),
    users: db.prepare(`SELECT u.id, u.display_name FROM users u WHERE u.id IN
                       (SELECT user_id FROM board_admins WHERE board_id = ? UNION SELECT user_id FROM board_followers WHERE board_id = ?)`),
    boardsWithDevices: db.prepare(`SELECT DISTINCT b.* FROM boards b
      JOIN (SELECT board_id, user_id FROM board_admins UNION SELECT board_id, user_id FROM board_followers) m ON m.board_id = b.id
      JOIN push_devices d ON d.user_id = m.user_id AND d.failed_at IS NULL
      WHERE b.win_digits IS NOT NULL AND b.practice_at IS NULL`),
    purgeSent: db.prepare("DELETE FROM push_outbox WHERE sent_at IS NOT NULL AND sent_at < ?"),
    stats: db.prepare(`SELECT
      (SELECT COUNT(*) FROM push_devices WHERE failed_at IS NULL) AS devices,
      (SELECT COUNT(*) FROM push_devices WHERE failed_at IS NOT NULL) AS failedDevices,
      (SELECT COUNT(*) FROM push_outbox WHERE sent_at IS NULL AND attempts < ?) AS pending,
      (SELECT COUNT(*) FROM push_outbox WHERE sent_at IS NULL AND attempts >= ?) AS givenUp,
      (SELECT MAX(sent_at) FROM push_outbox) AS lastSentAt,
      (SELECT last_error FROM push_outbox WHERE last_error IS NOT NULL ORDER BY id DESC LIMIT 1) AS lastError`),
    row: db.prepare('SELECT sent_at, attempts, last_error FROM push_outbox WHERE id = ?'),
    // Live Activities (docs/LIVE_ACTIVITY.md)
    liveUpsert: db.prepare(`INSERT INTO live_activities (token, board_id, name, created_at, last_seen_at, failed_at) VALUES (?, ?, ?, ?, ?, NULL)
      ON CONFLICT(token) DO UPDATE SET board_id = excluded.board_id, name = excluded.name, last_seen_at = excluded.last_seen_at, failed_at = NULL`),
    liveRemove: db.prepare('DELETE FROM live_activities WHERE token = ?'),
    liveOf: db.prepare('SELECT token, name FROM live_activities WHERE board_id = ? AND failed_at IS NULL'),
    liveCount: db.prepare('SELECT COUNT(*) AS n FROM live_activities WHERE board_id = ? AND failed_at IS NULL'),
    livePurge: db.prepare('DELETE FROM live_activities WHERE last_seen_at < ?'),
  };

  const boardUrl = (boardId) => `/#/b/${boardId}`;

  function enqueue({ userId, boardId = null, kind, dedupeKey, title, body, url = null }) {
    return q.enqueue.run(userId, boardId, kind, dedupeKey, title, body, url, now().toISOString()).changes > 0;
  }

  return {
    enabled: senders.some(s => s.enabled),

    registerDevice(userId, { token, platform }) {
      if (!TOKEN_RE.test(token)) throw new Error('bad_token');
      const t = now().toISOString();
      q.upsert.run(token, userId, platform, t, t);
    },
    unregisterDevice(userId, token) { return q.remove.run(token, userId).changes > 0; },

    /** A Live Activity the iOS app started on a board: keep its push token (no account needed). */
    registerLiveActivity(boardId, { token, name = null }) {
      if (!/^[0-9a-fA-F]{64,200}$/.test(token)) throw new Error('bad_token');
      if (q.liveCount.get(boardId).n >= 500) throw new Error('too_many');
      const t = now().toISOString();
      q.liveUpsert.run(token.toLowerCase(), boardId, name ? String(name).slice(0, 40) : null, t, t);
    },
    unregisterLiveActivity(token) { return q.liveRemove.run(String(token || '').toLowerCase()).changes > 0; },
    liveActivitiesOf(boardId) { return q.liveOf.all(boardId); },
    /** Activities older than a day are over (the system ends them after at most eight hours). */
    purgeLiveActivities() { return q.livePurge.run(new Date(now().getTime() - 86400e3).toISOString()).changes; },
    deviceCount(userId) { return q.countOf.get(userId).n; },

    /** Everyone on the board: "Numbers are in for <board>". Called after a draw. */
    notifyDrawn(board) {
      const key = `drawn:${board.id}:${board.updatedAt}`;
      let n = 0;
      for (const { user_id } of q.audience.all(board.id, board.id)) {
        if (enqueue({ userId: user_id, boardId: board.id, kind: 'drawn', dedupeKey: `${key}:${user_id}`,
          title: 'Numbers are in', body: `${board.name}: the digits were just drawn. See your squares.`, url: boardUrl(board.id) })) n++;
      }
      return n;
    },

    /** Admins only: someone on the share link asked for squares. */
    notifyRequest(board, request) {
      let n = 0;
      for (const { user_id } of q.admins.all(board.id)) {
        if (enqueue({ userId: user_id, boardId: board.id, kind: 'request', dedupeKey: `request:${request.id}:${user_id}`,
          title: 'Square request', body: `${request.name} wants ${request.count} square${request.count === 1 ? '' : 's'} on ${board.name}.`,
          url: `/#/admin/b/${board.id}` })) n++;
      }
      return n;
    },

    /**
     * Find finished payout units whose winning square belongs to someone on the board (matched by
     * display name, as the board page does) and queue "You won" for them. Idempotent per unit.
     */
    detectWins(board, games) {
      const { results } = computeBoardResults(board, games);
      const people = q.users.all(board.id, board.id);
      let n = 0;
      for (const r of results) {
        if (r.status !== 'post') continue;
        // The winning square, then any bonus squares (reverse, touching) the board's rules pay.
        const wins = [{ holder: r.holder, prize: r.prize, key: '', what: 'your square hit' }];
        for (const x of r.extras || []) wins.push({ holder: x.holder, prize: x.prize, key: `:${x.kind}:${x.row}:${x.col}`, what: x.kind === 'reverse' ? 'your square is the reverse' : x.kind === 'upset' ? `upset bonus, ${x.upset.winSeed} seed over ${x.upset.loseSeed}` : 'your square is touching the winner' });
        for (const w of wins) {
          if (!w.prize || !w.holder) continue;
          const holder = String(w.holder).trim().toLowerCase();
          for (const u of people) {
            const name = String(u.display_name).trim().toLowerCase();
            if (!name || !(holder === name || holder.includes(name) || name.includes(holder))) continue;
            const money = `$${Number(w.prize).toLocaleString('en-US')}`;
            if (enqueue({ userId: u.id, boardId: board.id, kind: 'won', dedupeKey: `won:${board.id}:${r.gameId}:${r.payoutKey}${w.key}:${u.id}`,
              title: `You won ${money}!`, body: `${board.name}: ${w.what} for the ${r.unitLabel || 'final'} (${r.winScore}–${r.loseScore}).`,
              url: boardUrl(board.id) })) n++;
          }
        }
      }
      return n;
    },

    /** Scan every board that has a push-registered member; the housekeeping job calls this. */
    async detectAllWins(hydrate) {
      if (!tournament) return 0;
      let n = 0;
      for (const row of q.boardsWithDevices.all()) {
        const board = hydrate(row);
        try {
          const t = await tournament.forBoard(board.event, board.season, board.gameId);
          n += this.detectWins(board, applyOverrides(t.games, board.scoreOverrides));
        } catch (e) { log.warn?.(`[push] feed for board ${board.id}: ${e?.message || e}`); }
      }
      return n;
    },

    /** Deliver pending messages to each user's devices. Returns counts. */
    async flush(limit = 200) {
      const out = { sent: 0, failed: 0, skipped: 0 };
      for (const m of q.pending.all(MAX_ATTEMPTS, limit)) {
        const devices = q.devicesOf.all(m.user_id);
        if (!devices.length) { q.sent.run(now().toISOString(), m.id); out.skipped++; continue; } // nobody to tell
        let okAny = false, lastError = null;
        for (const d of devices) {
          const sender = byPlatform.get(d.platform);
          if (!sender || !sender.enabled) { lastError = `no_sender:${d.platform}`; continue; }
          const r = await sender.send(d, { title: m.title, body: m.body, url: m.url, collapseId: m.dedupe_key.split(':').slice(0, 2).join(':') });
          if (r.ok) okAny = true;
          else { lastError = r.error; if (r.invalidToken) q.deviceFailed.run(now().toISOString(), d.token); }
        }
        if (okAny) { q.sent.run(now().toISOString(), m.id); out.sent++; }
        else { q.failed.run(lastError || 'unknown', m.id); out.failed++; }
      }
      q.purgeSent.run(new Date(now().getTime() - 30 * 86400e3).toISOString());
      q.livePurge.run(new Date(now().getTime() - 86400e3).toISOString());
      return out;
    },

    /** Aggregate health for the status page: no tokens, no users, just counts and the last error. */
    stats() {
      const r = q.stats.get(MAX_ATTEMPTS, MAX_ATTEMPTS);
      return { devices: r.devices, failedDevices: r.failedDevices, pending: r.pending, givenUp: r.givenUp,
        lastSentAt: r.lastSentAt || null, lastError: r.lastError || null };
    },

    /**
     * Send one test alert to the caller's own devices and report what happened, so a person can
     * check the whole path (app → token → server → APNs) from the Account page.
     * Resolves { devices, sent, error }: error is null when it went out, else the APNs answer
     * (e.g. '403:InvalidProviderToken', 'network:…') or 'no_devices' when nothing is registered.
     */
    async sendTest(userId) {
      const devices = q.devicesOf.all(userId).length;
      if (!devices) return { devices: 0, sent: false, error: 'no_devices' };
      const t = now();
      const info = q.enqueue.run(userId, null, 'test', `test:${userId}:${t.getTime()}`, 'Test notification',
        'Notifications are working. You’ll hear from Squares Pool when the numbers are drawn and when a square of yours wins.',
        '/#/account', t.toISOString());
      await this.flush();
      const row = q.row.get(info.lastInsertRowid);
      return { devices, sent: Boolean(row && row.sent_at), error: row && row.sent_at ? null : (row?.last_error || 'unknown') };
    },

    /** True when a push-registered board has a game in progress: housekeeping then runs more often. */
    async anyLive(hydrate) {
      if (!tournament) return false;
      for (const row of q.boardsWithDevices.all()) {
        const board = hydrate(row);
        try {
          const t = await tournament.forBoard(board.event, board.season, board.gameId);
          if (applyOverrides(t.games, board.scoreOverrides).some(g => g.status === 'in')) return true;
        } catch { /* feed down: stay on the hourly schedule */ }
      }
      return false;
    },

    /** Full housekeeping pass: find new wins, then deliver everything pending. */
    async run(hydrate) {
      await this.detectAllWins(hydrate);
      return this.flush();
    },
  };
}

export { tx };
