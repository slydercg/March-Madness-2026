// Square requests: a person on the share link says "put me down for N squares" without an
// account. The organizer places the request (names go onto the next open squares) or declines
// it. Money never moves here; the confirmation only shows where to send it.
import { z } from 'zod';
import { now } from '../config.js';
import { randomToken } from '../security/crypto.js';
import { cleanName } from './boardImport.js';
import { bad, conflict, notFound } from '../security/middleware.js';

export const MAX_PENDING = 200;   // per board; a share link is public enough to be spammed
export const MAX_PER_REQUEST = 25;

export const RequestBody = z.object({
  name: z.string().max(80).transform(cleanName).pipe(z.string().min(2, 'Use at least 2 characters').max(40)),
  count: z.number().int().min(1).max(MAX_PER_REQUEST),
  contact: z.string().trim().max(80).optional().transform(v => v || null),
  note: z.string().trim().max(200).optional().transform(v => v || null),
}).strict();

/** Empty squares of a grid in reading order. */
export function openCells(grid) {
  const out = [];
  grid.forEach((row, r) => row.forEach((v, c) => { if (!String(v || '').trim()) out.push([r, c]); }));
  return out;
}

const hydrate = r => r && ({
  id: r.id, boardId: r.board_id, name: r.name, count: r.count, contact: r.contact, note: r.note,
  status: r.status, cells: r.cells ? JSON.parse(r.cells) : null,
  createdAt: r.created_at, resolvedAt: r.resolved_at, resolvedBy: r.resolved_by,
});

export function createRequestStore(db) {
  const q = {
    insert: db.prepare(`INSERT INTO square_requests (id, board_id, name, count, contact, note, status, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`),
    get: db.prepare('SELECT * FROM square_requests WHERE id = ? AND board_id = ?'),
    pending: db.prepare(`SELECT * FROM square_requests WHERE board_id = ? AND status = 'pending' ORDER BY created_at`),
    pendingCount: db.prepare(`SELECT COUNT(*) AS n FROM square_requests WHERE board_id = ? AND status = 'pending'`),
    recent: db.prepare(`SELECT * FROM square_requests WHERE board_id = ? AND status <> 'pending' ORDER BY resolved_at DESC LIMIT 20`),
    resolve: db.prepare(`UPDATE square_requests SET status = ?, cells = ?, resolved_at = ?, resolved_by = ? WHERE id = ? AND board_id = ? AND status = 'pending'`),
    purge: db.prepare(`DELETE FROM square_requests WHERE status <> 'pending' AND resolved_at < ?`),
    purgeBoard: db.prepare('DELETE FROM square_requests WHERE board_id = ?'),
  };
  return {
    create(boardId, body) {
      if (q.pendingCount.get(boardId).n >= MAX_PENDING) throw conflict('This board has too many open requests. Ask the organizer to catch up first.');
      const id = randomToken(10);
      q.insert.run(id, boardId, body.name, body.count, body.contact, body.note, now().toISOString());
      return hydrate(q.get.get(id, boardId));
    },
    get(boardId, id) {
      const r = hydrate(q.get.get(id, boardId));
      if (!r) throw notFound('Request not found.');
      return r;
    },
    listFor(boardId) {
      return { pending: q.pending.all(boardId).map(hydrate), recent: q.recent.all(boardId).map(hydrate) };
    },
    pendingCount(boardId) { return q.pendingCount.get(boardId).n; },
    resolve(boardId, id, userId, status, cells = null) {
      const r = q.resolve.run(status, cells ? JSON.stringify(cells) : null, now().toISOString(), userId, id, boardId);
      if (!r.changes) throw bad('That request was already handled.');
      return hydrate(q.get.get(id, boardId));
    },
    /** Resolved requests older than `days` go; pending ones stay until the admin acts. */
    prune(days = 90) {
      return q.purge.run(new Date(now().getTime() - days * 864e5).toISOString()).changes;
    },
    forgetBoard(boardId) { q.purgeBoard.run(boardId); },
  };
}
