// Schema and transaction helper shared by the Node server (node:sqlite) and the
// Cloudflare Worker (SQLite-backed Durable Object). No runtime-specific imports here.

// Schema is versioned with PRAGMA user_version; add new migrations to the end.
export const MIGRATIONS = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    webauthn_user_id TEXT NOT NULL UNIQUE,
    failed_logins INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('web','native')),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    absolute_expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY,               -- credential id (base64url)
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL,
    transports TEXT,
    nickname TEXT,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );
  CREATE INDEX passkeys_user ON passkeys(user_id);
  CREATE TABLE webauthn_flows (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    challenge TEXT NOT NULL,
    kind TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE boards (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    season INTEGER NOT NULL,
    grid TEXT NOT NULL,
    win_digits TEXT,
    lose_digits TEXT,
    payouts TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE board_admins (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (board_id, user_id)
  );
  CREATE INDEX board_admins_user ON board_admins(user_id);
  CREATE TABLE board_followers (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (board_id, user_id)
  );
  CREATE TABLE share_links (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    last_used_at TEXT
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id TEXT,
    user_id TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX audit_board ON audit_log(board_id, at);
  `,
  // v2: boards belong to an event (sport feed). Existing boards are NCAA men's tournament boards.
  `
  ALTER TABLE boards ADD COLUMN event TEXT NOT NULL DEFAULT 'ncaam';
  `,
  // v3: single-game events (one CFP game) store which game; NULL = the event's final game.
  `
  ALTER TABLE boards ADD COLUMN game_id TEXT;
  `,
  // v4: a board's look. Team color (#rrggbb) and an optional "Presented by" sponsor.
  `
  ALTER TABLE boards ADD COLUMN team_color TEXT;
  ALTER TABLE boards ADD COLUMN sponsor_name TEXT;
  ALTER TABLE boards ADD COLUMN sponsor_url TEXT;
  `,
];

// Runs fn atomically. Durable Object storage cannot run BEGIN/COMMIT through SQL,
// so the DO adapter exposes transactionSync and we use it when present.
export function tx(db, fn) {
  if (typeof db.transactionSync === 'function') return db.transactionSync(fn);
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
