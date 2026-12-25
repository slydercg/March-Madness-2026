// The social layer of a board (docs/API.md "Comments" and "Side pot"):
//  - comments: a thread under the board, open to anyone with the link, hidden one by one by the
//    organizer or switched off for the board;
//  - the side pot: everyone picks a number nobody else has (total points in the final game),
//    hidden until the board locks, closest wins;
//  - practice boards: last season's Super Bowl with made-up names, so a new organizer can see a
//    finished pool before running one.
import { z } from 'zod';
import { now } from '../config.js';
import { randomToken } from '../security/crypto.js';
import { cleanName } from './boardImport.js';
import { bad, conflict, notFound } from '../security/middleware.js';

export const MAX_POSTS = 500;      // per board
export const POSTS_SHOWN = 50;     // newest first, in a view
export const MAX_GUESS = 300;

const Author = z.string().max(80).transform(cleanName).pipe(z.string().min(2, 'Use at least 2 characters').max(40));
export const PostBody = z.object({
  name: Author,
  body: z.string().max(500).transform(s => s.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()).pipe(z.string().min(1, 'Write something first.')),
}).strict();
export const GuessBody = z.object({
  name: Author,
  guess: z.number().int().min(0).max(MAX_GUESS),
}).strict();
export const SidePotSetting = z.object({
  enabled: z.boolean(),
  amount: z.number().int().min(0).max(10000),
}).strict();

export const nameKey = n => cleanName(n).toLowerCase();

// The game the side pot rides on: the only game of a single-game event, otherwise the last
// round's game (the championship), by the latest date when the feed lists several.
export function sidePotGame(games) {
  if (!games || !games.length) return null;
  if (games.length === 1) return games[0];
  const top = Math.max(...games.map(g => Number(g.round) || 0));
  return games.filter(g => (Number(g.round) || 0) === top).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0] || null;
}

// Closest guess to the total wins; a tie between one above and one below goes to the lower number.
export function sidePotStanding(guesses, total) {
  if (total == null || !guesses.length) return null;
  const ranked = guesses.map(g => ({ ...g, diff: Math.abs(g.guess - total) }))
    .sort((a, b) => a.diff - b.diff || a.guess - b.guess);
  return ranked[0];
}

const hydratePost = r => r && ({
  id: r.id, author: r.author, body: r.body, at: r.created_at,
  organizer: !!r.organizer, hidden: !!r.hidden_at,
});

export function createCommunityStore(db) {
  const q = {
    insertPost: db.prepare(`INSERT INTO board_posts (id, board_id, user_id, author, body, organizer, created_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?)`),
    post: db.prepare('SELECT * FROM board_posts WHERE id = ? AND board_id = ?'),
    posts: db.prepare(`SELECT * FROM board_posts WHERE board_id = ? AND hidden_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT ?`),
    postsAll: db.prepare(`SELECT * FROM board_posts WHERE board_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`),
    postCount: db.prepare('SELECT COUNT(*) AS n FROM board_posts WHERE board_id = ?'),
    shownCount: db.prepare('SELECT COUNT(*) AS n FROM board_posts WHERE board_id = ? AND hidden_at IS NULL'),
    hidePost: db.prepare('UPDATE board_posts SET hidden_at = ? WHERE id = ? AND board_id = ? AND hidden_at IS NULL'),
    guesses: db.prepare('SELECT name, guess, updated_at FROM side_guesses WHERE board_id = ? ORDER BY guess'),
    guessByName: db.prepare('SELECT name, guess FROM side_guesses WHERE board_id = ? AND name_key = ?'),
    guessByNumber: db.prepare('SELECT name_key FROM side_guesses WHERE board_id = ? AND guess = ?'),
    upsertGuess: db.prepare(`INSERT INTO side_guesses (board_id, name_key, name, guess, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
                             ON CONFLICT(board_id, name_key) DO UPDATE SET name = excluded.name, guess = excluded.guess, updated_at = excluded.updated_at`),
    deleteGuess: db.prepare('DELETE FROM side_guesses WHERE board_id = ? AND name_key = ?'),
  };
  return {
    // ── Comments ─────────────────────────────────────────────────────────
    addPost(boardId, body, { userId = null, organizer = false } = {}) {
      if (q.postCount.get(boardId).n >= MAX_POSTS) throw conflict('This board’s thread is full.');
      const id = randomToken(10);
      q.insertPost.run(id, boardId, userId, body.name, body.body, organizer ? 1 : 0, now().toISOString());
      return hydratePost(q.post.get(id, boardId));
    },
    posts(boardId, { admin = false } = {}) {
      const rows = (admin ? q.postsAll : q.posts).all(boardId, POSTS_SHOWN).map(hydratePost);
      return { items: rows, total: q.shownCount.get(boardId).n };
    },
    hidePost(boardId, id) {
      const r = q.hidePost.run(now().toISOString(), id, boardId);
      if (!r.changes) throw notFound('Comment not found.');
      return hydratePost(q.post.get(id, boardId));
    },
    // ── Side pot ─────────────────────────────────────────────────────────
    guesses(boardId) { return q.guesses.all(boardId); },
    guessFor(boardId, name) { return q.guessByName.get(boardId, nameKey(name)) || null; },
    setGuess(boardId, body) {
      const key = nameKey(body.name);
      const holder = q.guessByNumber.get(boardId, body.guess);
      if (holder && holder.name_key !== key) throw conflict('Someone already has that number. Pick another.', { guess: 'Taken' });
      const t = now().toISOString();
      q.upsertGuess.run(boardId, key, body.name, body.guess, t, t);
      return q.guessByName.get(boardId, key);
    },
    removeGuess(boardId, name) {
      const r = q.deleteGuess.run(boardId, nameKey(name));
      if (!r.changes) throw notFound('No guess under that name.');
    },
  };
}

// ── Practice board sample data ────────────────────────────────────────────
const SAMPLE_NAMES = ['Maria G', 'Dre', 'Coach Kim', 'The Nguyens', 'Pat & Lou', 'Sam R', 'Aunt Jo', 'Big Mike', 'Priya', 'Tomás',
  'Jess W', 'Grandpa Ed', 'Kenji', 'Dani', 'Omar', 'Bev', 'Leo P', 'Table 4', 'Rosa', 'Chris T',
  'Ana & Ben', 'Marcus', 'Fatima', 'Uncle Ray', 'Hana', 'Vic', 'Nia', 'Dr. Patel', 'Casey', 'Yusuf',
  'Mo', 'Elena', 'JJ', 'Night shift', 'Tara', 'Walt'];
// How many squares each sample holder takes: a few whales, lots of singles, like a real board.
const SAMPLE_COUNTS = [6, 5, 5, 4, 4, 4, 4, 3, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1];

/** A full 10×10 grid of sample names; `you` takes four squares so the viewer can pick themselves. */
export function practiceGrid(you, shuffle) {
  const holders = [];
  SAMPLE_NAMES.forEach((n, i) => { for (let k = 0; k < SAMPLE_COUNTS[i]; k++) holders.push(n); });
  const mine = you ? 4 : 0;
  for (let k = 0; k < mine; k++) holders.push(you);
  while (holders.length < 100) holders.push(SAMPLE_NAMES[holders.length % SAMPLE_NAMES.length]);
  const cells = shuffle(holders.slice(0, 100));
  return Array.from({ length: 10 }, (_, r) => cells.slice(r * 10, r * 10 + 10));
}

export const PRACTICE_RULES = 'This is a practice board: last season’s Super Bowl with made-up names, so you can see what everyone sees once a pool is over. Nothing here is real and no money is owed. Delete it from the editor whenever you like.';
