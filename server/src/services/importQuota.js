// Daily caps on photo imports. The transcription is the app's only paid dependency, so an
// admin gets a handful of tries per day and a board a few, counted per UTC day; attempts
// count whether or not the model could read the photo.
import { config, now } from '../config.js';
import { HttpError } from '../security/middleware.js';

export function createImportQuota(db, { perUser = config.importDailyPerUser, perBoard = config.importDailyPerBoard } = {}) {
  const q = {
    user: db.prepare('SELECT COUNT(*) AS n FROM import_attempts WHERE user_id = ? AND at >= ?'),
    board: db.prepare('SELECT COUNT(*) AS n FROM import_attempts WHERE board_id = ? AND at >= ?'),
    add: db.prepare('INSERT INTO import_attempts (user_id, board_id, at) VALUES (?, ?, ?)'),
    prune: db.prepare('DELETE FROM import_attempts WHERE at < ?'),
  };
  const dayStart = () => now().toISOString().slice(0, 10) + 'T00:00:00.000Z';
  return {
    perUser, perBoard,
    // What is left today, for the editor to show; both are whole numbers, never negative.
    remaining(userId, boardId) {
      const since = dayStart();
      return {
        user: Math.max(0, perUser - Number(q.user.get(userId, since).n)),
        board: Math.max(0, perBoard - Number(q.board.get(boardId, since).n)),
        perUser, perBoard,
      };
    },
    // Throws 429 when either cap is used up; otherwise records the attempt.
    take(userId, boardId) {
      const left = this.remaining(userId, boardId);
      if (left.board === 0) {
        throw new HttpError(429, 'import_limit', `This board has used its ${perBoard} photo imports for today. Type the rest of the names, or try again tomorrow.`);
      }
      if (left.user === 0) {
        throw new HttpError(429, 'import_limit', `You've used your ${perUser} photo imports for today. Try again tomorrow.`);
      }
      q.add.run(userId, boardId, now().toISOString());
      return { user: left.user - 1, board: left.board - 1, perUser, perBoard };
    },
    prune(days = 7) { q.prune.run(new Date(now().getTime() - days * 86400e3).toISOString()); },
  };
}
