import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

/** Ordered migrations; PRAGMA user_version records how many have been applied. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY, provider TEXT, subject TEXT, email TEXT,
    display_name TEXT, display_name_ci TEXT UNIQUE, bio TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active', role TEXT NOT NULL DEFAULT 'user', deleted_at INTEGER,
    UNIQUE(provider, subject)
  );
  CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE oauth_states (state TEXT PRIMARY KEY, provider TEXT NOT NULL, challenge TEXT NOT NULL, client_redirect TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE login_tickets (ticket_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE clips (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, local_clip_id TEXT NOT NULL, title TEXT NOT NULL, hero TEXT,
    duration_ms INTEGER, size_bytes INTEGER NOT NULL, visibility TEXT NOT NULL, moderation TEXT NOT NULL,
    moderation_reason TEXT, upload_state TEXT NOT NULL, storage_key TEXT, created_at INTEGER NOT NULL,
    published_at INTEGER, deleted_at INTEGER
  );
  CREATE INDEX clips_owner ON clips(owner_id);
  CREATE TABLE consents (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, clip_id TEXT, kind TEXT NOT NULL, text_version TEXT NOT NULL, accepted_at INTEGER NOT NULL);
  CREATE TABLE blocks (blocker_id TEXT NOT NULL, blocked_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (blocker_id, blocked_id));
  CREATE TABLE reports (
    id TEXT PRIMARY KEY, reporter_id TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL,
    reason TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL,
    handled_by TEXT, handled_at INTEGER, UNIQUE(reporter_id, target_type, target_id)
  );
  CREATE TABLE mod_actions (id TEXT PRIMARY KEY, actor_id TEXT, target_type TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, reason TEXT, at INTEGER NOT NULL);
  CREATE TABLE idempotency (account_id TEXT NOT NULL, key TEXT NOT NULL, clip_id TEXT NOT NULL, PRIMARY KEY (account_id, key));
  `,
  // 2: feed, views, reactions, comments, votes, Clip of the Day, account setup + deletion grace, thumbnails.
  `
  ALTER TABLE accounts ADD COLUMN delete_after INTEGER;
  ALTER TABLE accounts ADD COLUMN setup_done INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE accounts ADD COLUMN game_username TEXT;
  ALTER TABLE accounts ADD COLUMN terms_version TEXT;
  ALTER TABLE accounts ADD COLUMN age_confirmed_at INTEGER;
  -- Existing accounts also need to accept the new terms and explicitly choose a public name.
  -- A pre-verification session or email cannot grant access to the new private beta.
  DELETE FROM sessions;
  DELETE FROM oauth_states;
  DELETE FROM login_tickets;
  UPDATE accounts SET email=NULL;
  ALTER TABLE login_tickets ADD COLUMN restored INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE clips ADD COLUMN thumb_key TEXT;
  ALTER TABLE clips ADD COLUMN finals INTEGER;
  ALTER TABLE clips ADD COLUMN comments_off INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE clips ADD COLUMN cotd_blocked INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX clips_feed ON clips(visibility, moderation, upload_state, published_at);
  CREATE TABLE views (
    clip_id TEXT NOT NULL, viewer_key TEXT NOT NULL, day INTEGER NOT NULL, at INTEGER NOT NULL, watched_seconds REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (clip_id, viewer_key, day)
  );
  CREATE INDEX views_at ON views(at);
  CREATE TABLE reactions (clip_id TEXT NOT NULL, account_id TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (clip_id, account_id));
  CREATE TABLE comments (
    id TEXT PRIMARY KEY, clip_id TEXT NOT NULL, account_id TEXT NOT NULL, body TEXT NOT NULL,
    created_at INTEGER NOT NULL, edited_at INTEGER
  );
  CREATE INDEX comments_clip ON comments(clip_id, created_at);
  CREATE TABLE votes (
    clip_id TEXT NOT NULL, voter_id TEXT NOT NULL, at INTEGER NOT NULL, watched_seconds REAL NOT NULL,
    weight REAL NOT NULL, voided INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (clip_id, voter_id)
  );
  CREATE INDEX votes_at ON votes(at);
  CREATE TABLE cotd (
    day TEXT PRIMARY KEY, community_clip_id TEXT, community_score REAL, community_voters INTEGER,
    staff_clip_id TEXT, staff_by TEXT, staff_at INTEGER, frozen_at INTEGER
  );
  `,
  // 3: community feed v2 — assists, likes, and the retired "clean" reaction (existing ones become GG; "L" is the new negative reaction).
  `
  ALTER TABLE clips ADD COLUMN assists INTEGER;
  CREATE TABLE likes (clip_id TEXT NOT NULL, account_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (clip_id, account_id));
  CREATE INDEX likes_clip ON likes(clip_id);
  UPDATE reactions SET kind='gg' WHERE kind='clean';
  `,
];

export type Db = DatabaseSync;

export function openDb(file: string): Db {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

export function migrate(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return MIGRATIONS.length;
}
