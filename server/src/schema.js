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
  // v5: password reset tokens (hashed, single use, short-lived) and push notifications:
  // registered devices plus an outbox the housekeeping job drains.
  `
  CREATE TABLE password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE INDEX password_resets_user ON password_resets(user_id);
  CREATE TABLE push_devices (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('ios','android','web')),
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    failed_at TEXT
  );
  CREATE INDEX push_devices_user ON push_devices(user_id);
  CREATE TABLE push_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    board_id TEXT REFERENCES boards(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    url TEXT,
    created_at TEXT NOT NULL,
    sent_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
  );
  CREATE INDEX push_outbox_pending ON push_outbox(sent_at, created_at);
  `,
  // v6: payment tracking. Price per square (whole dollars), the organizer's payment handles
  // (JSON {venmo, cashapp, paypal, zelle}), and which squares are paid: a 100-character string
  // of 0/1 indexed row*10+col. No money moves through the app.
  `
  ALTER TABLE boards ADD COLUMN square_price INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE boards ADD COLUMN pay_handles TEXT;
  ALTER TABLE boards ADD COLUMN paid_squares TEXT;
  `,
  // v7: advertising counts. One row per unit per UTC day ("sponsor:<boardId>", "house:<id>",
  // "adsense"); impressions and taps only, never who saw or tapped (docs/ADS.md).
  `
  CREATE TABLE ad_stats (
    day TEXT NOT NULL,
    unit TEXT NOT NULL,
    kind TEXT NOT NULL,
    impressions INTEGER NOT NULL DEFAULT 0,
    taps INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, unit)
  );
  `,
  // v8: photo import attempts, counted per user and per board per UTC day. Every attempt is a
  // paid model call, so failed reads count too.
  `
  CREATE TABLE import_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX import_attempts_user ON import_attempts(user_id, at);
  CREATE INDEX import_attempts_board ON import_attempts(board_id, at);
  `,
  // v9: the sponsor's logo, as a key in the media store (served at /media/<key>).
  `
  ALTER TABLE boards ADD COLUMN sponsor_logo TEXT;
  `,
  // v10: square requests from people on the share link ("put me down for 3"). The admin places
  // or declines them; placing writes the name onto open squares and records which (cells).
  `
  CREATE TABLE square_requests (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    name TEXT NOT NULL,
    count INTEGER NOT NULL,
    contact TEXT,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    cells TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    resolved_by TEXT
  );
  CREATE INDEX square_requests_board ON square_requests(board_id, status, created_at);
  `,
  // v11: email verification and session hardening. Accounts created before this migration
  // are treated as verified (they predate the check). Sessions get a public id (so Account
  // can list and revoke them without touching the token hash) and the device they were
  // opened from.
  `
  ALTER TABLE users ADD COLUMN email_verified_at TEXT;
  UPDATE users SET email_verified_at = created_at;
  CREATE TABLE email_verifications (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX email_verifications_user ON email_verifications(user_id);
  ALTER TABLE sessions ADD COLUMN id TEXT;
  ALTER TABLE sessions ADD COLUMN user_agent TEXT;
  UPDATE sessions SET id = lower(hex(randomblob(8)));
  CREATE UNIQUE INDEX sessions_id ON sessions(id);
  `,
  // v12: payment reminders. When the organizer last nudged each name (JSON name → ISO time),
  // so co-admins on other devices see who has been asked already.
  `
  ALTER TABLE boards ADD COLUMN pay_reminders TEXT;
  `,
  // v13: board theme. 'auto' (default, follows the event's sport), 'classic', 'court', 'gridiron'.
  `
  ALTER TABLE boards ADD COLUMN theme TEXT;
  `,
  // v14: paid upgrades (docs/PURCHASES.md). One row per completed purchase, keyed by the
  // provider's own id so a webhook and a return visit never grant twice. ad_free_at on the
  // board is the switch the rest of the app reads.
  `
  CREATE TABLE purchases (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    user_id TEXT,
    product TEXT NOT NULL,
    provider TEXT NOT NULL,
    external_id TEXT NOT NULL,
    amount_cents INTEGER,
    currency TEXT,
    environment TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (provider, external_id)
  );
  CREATE INDEX purchases_board ON purchases(board_id);
  ALTER TABLE boards ADD COLUMN ad_free_at TEXT;
  `,
  // v15: branded boards for businesses (docs/BRANDED.md). kind is 'pool' (default, NULL) or
  // 'branded'; brand holds the offer line, prize descriptions and call to action as JSON;
  // branded_at is set once the business activates the board (a per-event purchase).
  `
  ALTER TABLE boards ADD COLUMN kind TEXT;
  ALTER TABLE boards ADD COLUMN brand TEXT;
  ALTER TABLE boards ADD COLUMN branded_at TEXT;
  `,
  // v16: house rules and claim settings. rules_text/rules_url/rules_image are the organizer's
  // own rules shown on the share page (the image is a media-store key). hide_names is NULL
  // (show names), 'drawn' (hide other people's names until the numbers are drawn) or 'lock'
  // (until kickoff). claims_close_min closes square requests that many minutes before kickoff.
  `
  ALTER TABLE boards ADD COLUMN rules_text TEXT;
  ALTER TABLE boards ADD COLUMN rules_url TEXT;
  ALTER TABLE boards ADD COLUMN rules_image TEXT;
  ALTER TABLE boards ADD COLUMN hide_names TEXT;
  ALTER TABLE boards ADD COLUMN claims_close_min INTEGER NOT NULL DEFAULT 0;
  `,
  // v17: scores the organizer entered by hand when the feed is wrong or down, as JSON keyed by
  // game id: { periods: [{home, away}] (cumulative), final, note, at, by }. Cleared to go back
  // to the feed. Every set and clear is on the public activity log.
  `
  ALTER TABLE boards ADD COLUMN score_overrides TEXT;
  `,
  // v18: "ask the organizer for the link" (docs/API.md "Find a board"). One row per request, keyed
  // by a hash of the organizer's address, so each organizer gets at most a few notes a day
  // whoever asks, and the answer to the asker never says whether the address runs a board.
  `
  CREATE TABLE link_requests (
    id TEXT PRIMARY KEY,
    organizer_hash TEXT NOT NULL,
    requester_name TEXT NOT NULL,
    requester_contact TEXT,
    message TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX link_requests_org ON link_requests(organizer_hash, created_at);
  `,
  // v19: the social layer (docs/API.md "Comments", "Side pot", "Practice board"). board_posts is
  // the thread under a board (hidden_at set by the organizer instead of deleting); side_guesses
  // holds one number per name per board, unique per board; practice_at marks a practice board.
  `
  ALTER TABLE boards ADD COLUMN practice_at TEXT;
  ALTER TABLE boards ADD COLUMN side_pot TEXT;
  ALTER TABLE boards ADD COLUMN comments_off_at TEXT;
  CREATE TABLE board_posts (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    user_id TEXT,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    organizer INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    hidden_at TEXT
  );
  CREATE INDEX board_posts_board ON board_posts(board_id, created_at);
  CREATE TABLE side_guesses (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    name_key TEXT NOT NULL,
    name TEXT NOT NULL,
    guess INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (board_id, name_key)
  );
  CREATE UNIQUE INDEX side_guesses_number ON side_guesses(board_id, guess);
  `,
  // v20: email updates for participants (docs/API.md "Email updates") and group standings
  // (docs/API.md "Groups"). subscriber_sent keys what a board has already emailed about.
  `
  CREATE TABLE board_subscribers (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    name TEXT,
    token TEXT NOT NULL UNIQUE,
    confirmed_at TEXT,
    unsubscribed_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (board_id, email)
  );
  CREATE TABLE subscriber_sent (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (board_id, key)
  );
  CREATE TABLE board_groups (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL,
    board_ids TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX board_groups_owner ON board_groups(created_by, created_at);
  `,
  // v21: playoff pick'em pools (docs/API.md "Pick'em").
  `
  CREATE TABLE pickem_pools (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    season INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    points TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX pickem_pools_owner ON pickem_pools(created_by, created_at);
  CREATE TABLE pickem_entries (
    id TEXT PRIMARY KEY,
    pool_id TEXT NOT NULL REFERENCES pickem_pools(id) ON DELETE CASCADE,
    name_key TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT,
    token TEXT NOT NULL UNIQUE,
    picks TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (pool_id, name_key)
  );
  `,
  // v22: when a session last proved it was its owner (sign-in, password or passkey), for the
  // step-up check on destructive actions (docs/SECURITY.md "Step-up confirmation").
  `
  ALTER TABLE sessions ADD COLUMN reauth_at TEXT;
  `,
  // v23: pick'em reminder emails (services/pickem.js remind): which reminder each entry got.
  `
  CREATE TABLE pickem_sent (
    entry_id TEXT NOT NULL REFERENCES pickem_entries(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (entry_id, key)
  );
  `,
  // v24: organizer onboarding emails (services/onboarding.js): stop token and switch per user,
  // and which notes each user got.
  `
  ALTER TABLE users ADD COLUMN tips_token TEXT;
  ALTER TABLE users ADD COLUMN tips_stopped_at TEXT;
  CREATE UNIQUE INDEX users_tips_token ON users(tips_token);
  CREATE TABLE user_mail_sent (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  `,
  // v25: first-party product stats (services/stats.js): a number per day per event name.
  `
  CREATE TABLE product_stats (
    day TEXT NOT NULL,
    name TEXT NOT NULL,
    n INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, name)
  );
  `,
  // v26: Live Activity push tokens (docs/LIVE_ACTIVITY.md): one per activity the iOS app started
  // on a board, so the server can keep the Lock Screen current while the app is closed.
  `
  CREATE TABLE live_activities (
    token TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    name TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    failed_at TEXT
  );
  CREATE INDEX live_activities_board ON live_activities(board_id);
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
