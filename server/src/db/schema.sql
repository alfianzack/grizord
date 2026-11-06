CREATE TABLE IF NOT EXISTS agent (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  description      TEXT,
  cwd              TEXT NOT NULL,
  system_prompt    TEXT,
  model            TEXT NOT NULL,
  disallowed_tools TEXT NOT NULL,
  -- acceptEdits and bypassPermissions auto-approve tool calls, which would
  -- suppress the permission cards Grid Agent exists for. NOTE: openDb uses CREATE
  -- TABLE IF NOT EXISTS, so this only constrains newly created databases.
  permission_mode  TEXT NOT NULL CHECK (permission_mode IN ('default', 'plan')),
  max_turns        INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS session (
  id                TEXT PRIMARY KEY,
  sdk_session_id    TEXT,
  agent_id          TEXT NOT NULL REFERENCES agent(id),
  prompt            TEXT NOT NULL,
  cwd               TEXT NOT NULL,
  state             TEXT NOT NULL,
  current_activity  TEXT,
  turns             INTEGER NOT NULL DEFAULT 0,
  input_tokens      INTEGER NOT NULL DEFAULT 0,
  output_tokens     INTEGER NOT NULL DEFAULT 0,
  cost_usd          REAL    NOT NULL DEFAULT 0,
  started_at        INTEGER NOT NULL,
  ended_at          INTEGER,
  error_text        TEXT,
  parent_session_id TEXT REFERENCES session(id),
  origin            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS event (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES session(id),
  seq        INTEGER NOT NULL,
  ts         INTEGER NOT NULL,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  UNIQUE(session_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_event_session_seq ON event(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_session_state ON session(state);
