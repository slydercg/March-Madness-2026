// Group standings (docs/API.md "Groups"): an organizer puts several of their boards together
// (the playoffs board, the Super Bowl board, the tournament board) and shares one page that
// ranks everyone by what they have won across all of them. Names are matched across boards the
// way the board page matches them: trimmed, case-insensitive.
import { z } from 'zod';
import { now } from '../config.js';
import { randomToken, uuid } from '../security/crypto.js';
import { bad, notFound } from '../security/middleware.js';
import { computeBoardResults, applyOverrides } from './pool.js';
import { getEvent } from './events.js';

export const MAX_GROUP_BOARDS = 20;
export const GroupBody = z.object({
  name: z.string().trim().min(2, 'Use at least 2 characters').max(60),
  boardIds: z.array(z.string().min(1).max(64)).min(1).max(MAX_GROUP_BOARDS),
}).strict();

const hydrate = r => r && ({ id: r.id, token: r.token, name: r.name, boardIds: JSON.parse(r.board_ids), createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at });

/** Standings across several boards' computed results. */
export function mergeStandings(perBoard) {
  const byKey = new Map();
  for (const { board, leaderboard } of perBoard) {
    for (const r of leaderboard) {
      const key = r.name.trim().toLowerCase();
      const row = byKey.get(key) || { name: r.name.trim(), total: 0, wins: 0, boards: {} };
      row.total += r.total; row.wins += r.wins;
      row.boards[board.id] = (row.boards[board.id] || 0) + r.total;
      byKey.set(key, row);
    }
  }
  return [...byKey.values()].sort((a, b) => b.total - a.total || b.wins - a.wins || a.name.localeCompare(b.name));
}

export function createGroupStore(db, boards, tournament) {
  const q = {
    insert: db.prepare('INSERT INTO board_groups (id, token, name, created_by, board_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    get: db.prepare('SELECT * FROM board_groups WHERE id = ?'),
    byToken: db.prepare('SELECT * FROM board_groups WHERE token = ?'),
    mine: db.prepare('SELECT * FROM board_groups WHERE created_by = ? ORDER BY created_at DESC'),
    update: db.prepare('UPDATE board_groups SET name = ?, board_ids = ?, updated_at = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM board_groups WHERE id = ? AND created_by = ?'),
  };
  // Every board in a group must be one the caller runs.
  function checkBoards(userId, ids) {
    const uniq = [...new Set(ids)];
    for (const id of uniq) boards.requireAdmin(id, userId);
    return uniq;
  }
  return {
    create(userId, body) {
      const ids = checkBoards(userId, body.boardIds);
      const t = now().toISOString();
      const id = uuid();
      q.insert.run(id, randomToken(24), body.name, userId, JSON.stringify(ids), t, t);
      return hydrate(q.get.get(id));
    },
    update(userId, groupId, body) {
      const g = this.requireMine(userId, groupId);
      const ids = body.boardIds ? checkBoards(userId, body.boardIds) : g.boardIds;
      q.update.run(body.name ?? g.name, JSON.stringify(ids), now().toISOString(), g.id);
      return hydrate(q.get.get(g.id));
    },
    remove(userId, groupId) {
      this.requireMine(userId, groupId);
      q.remove.run(groupId, userId);
    },
    requireMine(userId, groupId) {
      const g = hydrate(q.get.get(groupId));
      if (!g || g.createdBy !== userId) throw notFound('Group not found.');
      return g;
    },
    listMine(userId) { return q.mine.all(userId).map(hydrate); },
    byToken(token) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
      return hydrate(q.byToken.get(token));
    },
    // The public page: each board's state and the merged standings.
    async standings(group) {
      const list = group.boardIds.map(id => boards.get(id)).filter(Boolean);
      if (!list.length) throw bad('This group has no boards any more.');
      const perBoard = [];
      let pool = 0, paid = 0, live = 0, final = 0;
      for (const board of list) {
        let games = [], locked = false, tipoff = null;
        try {
          const t = await tournament.forBoard(board.event, board.season, board.gameId);
          games = applyOverrides(t.games, board.scoreOverrides);
          ({ locked, tipoff } = await boards.isLocked(board));
        } catch { /* feed down: the board still lists, with no results */ }
        const c = computeBoardResults(board, games);
        live += c.totals.gamesLive; final += c.totals.gamesFinal;
        pool += c.totals.pool; paid += c.totals.paid;
        perBoard.push({ board, leaderboard: c.leaderboard, summary: {
          id: board.id, name: board.name, event: board.event, season: board.season, seasonLabel: getEvent(board.event).seasonLabel(board.season),
          sport: getEvent(board.event).sport, theme: board.theme, locked, tipoff, drawn: !!(board.winDigits && board.loseDigits),
          paid: c.totals.paid, pool: c.totals.pool, live: c.totals.gamesLive > 0, over: games.length > 0 && games.every(g => g.status === 'post'),
          winners: c.leaderboard.length, top: c.leaderboard[0] ? { name: c.leaderboard[0].name, total: c.leaderboard[0].total } : null,
        } });
      }
      return {
        group: { name: group.name, updatedAt: group.updatedAt },
        boards: perBoard.map(p => p.summary),
        standings: mergeStandings(perBoard),
        totals: { pool, paid, boards: list.length, live, final },
      };
    },
  };
}
