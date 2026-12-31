-- The Blackwood Job — Competition & Anti-Cheat Schema (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE,                         -- optional pre-issued invite / Unstop team code (stored uppercase)
  name TEXT NOT NULL,
  email TEXT,                               -- normalized lowercase
  team_name TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_participants_email ON participants(email);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  participant_id TEXT UNIQUE NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('3d', 'classic')),
  status TEXT NOT NULL DEFAULT 'registered' CHECK(status IN ('registered', 'playing', 'completed', 'expired')),
  entry_at INTEGER NOT NULL,                -- when competitor checked in (server ms)
  started_at INTEGER,                       -- when clock actually started (server ms)
  deadline_at INTEGER,                      -- started_at + duration (server ms)
  last_seen_at INTEGER NOT NULL,            -- updated on every heartbeat / event (server ms)
  finished_at INTEGER,                      -- server ms when final puzzle passed
  duration_ms INTEGER,                      -- finished_at - started_at (computed strictly on server)
  wrong_answers INTEGER NOT NULL DEFAULT 0,
  hints_used INTEGER NOT NULL DEFAULT 0,
  vault_attempts INTEGER NOT NULL DEFAULT 0,
  tab_switches INTEGER NOT NULL DEFAULT 0,
  rooms_solved INTEGER NOT NULL DEFAULT 0,
  ip_hash TEXT,
  ua_hash TEXT,
  session_token_hash TEXT,
  review_flag TEXT,                         -- comma-separated anti-cheat flags (empty/null = clean)
  admin_note TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attempts_leaderboard ON attempts(status, mode, duration_ms);
CREATE INDEX IF NOT EXISTS idx_attempts_last_seen ON attempts(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_attempts_ip_hash ON attempts(ip_hash);

CREATE TABLE IF NOT EXISTS room_progress (
  attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL,
  solved_at INTEGER NOT NULL,               -- server ms
  split_ms INTEGER,                         -- ms since previous room (or started_at for first room)
  wrong_count INTEGER NOT NULL DEFAULT 0,
  hints_used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (attempt_id, room_id)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  room_id TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_attempt_time ON events(attempt_id, created_at);
