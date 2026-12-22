// Native SQLite schema (v1) for Kinoko sessions, branches, FTS5 search,
// hybrid semantic/episodic memories, KV store, and tool audit logs.

import type { Database } from "kino:db";

export const SCHEMA_VERSION = 1;

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version     INTEGER PRIMARY KEY,
  applied_at  INTEGER NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id              TEXT PRIMARY KEY,
  cwd             TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  last_opened_at  INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  archived        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_projects_last_opened ON projects(archived, last_opened_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  id                     TEXT PRIMARY KEY,
  project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cwd                    TEXT NOT NULL,
  title                  TEXT,
  initial_model          TEXT NOT NULL,
  active_model           TEXT,
  active_base_url        TEXT,
  active_context_window  INTEGER,
  active_branch_id       TEXT,
  head_message_id        TEXT,
  message_count          INTEGER NOT NULL DEFAULT 0,
  compaction_count       INTEGER NOT NULL DEFAULT 0,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  deleted_at             INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sessions_cwd_updated ON sessions(cwd, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS session_branches (
  id                   TEXT PRIMARY KEY,
  session_id           TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  head_message_id      TEXT,
  parent_branch_id     TEXT,
  fork_from_message_id TEXT,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  UNIQUE(session_id, name)
);
CREATE INDEX IF NOT EXISTS idx_branches_session ON session_branches(session_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  id              TEXT NOT NULL UNIQUE,
  session_id      TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  branch_id       TEXT NOT NULL,
  parent_id       TEXT,
  role            TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content         TEXT NOT NULL DEFAULT '',
  thinking        TEXT,
  tool_calls_json TEXT,
  tool_call_id    TEXT,
  images_json     TEXT,
  diff            TEXT,
  code            TEXT,
  stop_reason     TEXT CHECK (stop_reason IS NULL OR stop_reason IN ('end', 'tool_use', 'length', 'aborted', 'error')),
  usage_json      TEXT,
  replay_json     TEXT,
  tokens_est      INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session_seq ON messages(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_messages_parent ON messages(parent_id);
CREATE INDEX IF NOT EXISTS idx_messages_tool_call ON messages(tool_call_id) WHERE tool_call_id IS NOT NULL;

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  content,
  thinking,
  content='messages',
  content_rowid='seq',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, content, thinking)
  VALUES (new.seq, new.content, coalesce(new.thinking, ''));
END;
CREATE TRIGGER IF NOT EXISTS trg_messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content, thinking)
  VALUES ('delete', old.seq, old.content, coalesce(old.thinking, ''));
END;
CREATE TRIGGER IF NOT EXISTS trg_messages_au AFTER UPDATE OF content, thinking ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content, thinking)
  VALUES ('delete', old.seq, old.content, coalesce(old.thinking, ''));
  INSERT INTO messages_fts(rowid, content, thinking)
  VALUES (new.seq, new.content, coalesce(new.thinking, ''));
END;

CREATE TABLE IF NOT EXISTS compactions (
  id                   TEXT PRIMARY KEY,
  session_id           TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  branch_id            TEXT NOT NULL,
  summary_message_id   TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  keep_from_message_id TEXT NOT NULL,
  tokens_before        INTEGER,
  tokens_after         INTEGER,
  created_at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_compactions_session ON compactions(session_id, created_at);

CREATE TABLE IF NOT EXISTS memories (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  id              TEXT NOT NULL UNIQUE,
  project_id      TEXT REFERENCES projects(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL DEFAULT 'fact',
  title           TEXT NOT NULL DEFAULT '',
  content         TEXT NOT NULL,
  tags_json       TEXT NOT NULL DEFAULT '[]',
  importance      REAL NOT NULL DEFAULT 0.5,
  pinned          INTEGER NOT NULL DEFAULT 0,
  embedding_model TEXT,
  vec             BLOB,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_memories_kind_updated ON memories(kind, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_memories_project ON memories(project_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_memories_pinned ON memories(pinned, project_id, created_at) WHERE deleted_at IS NULL;

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  title,
  content,
  tags_json,
  content='memories',
  content_rowid='seq',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, title, content, tags_json)
  VALUES (new.seq, new.title, new.content, new.tags_json);
END;
CREATE TRIGGER IF NOT EXISTS trg_memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, content, tags_json)
  VALUES ('delete', old.seq, old.title, old.content, old.tags_json);
END;
CREATE TRIGGER IF NOT EXISTS trg_memories_au AFTER UPDATE OF title, content, tags_json, deleted_at ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, content, tags_json)
  VALUES ('delete', old.seq, old.title, old.content, old.tags_json);
  INSERT INTO memories_fts(rowid, title, content, tags_json)
  SELECT new.seq, new.title, new.content, new.tags_json WHERE new.deleted_at IS NULL;
END;

CREATE TABLE IF NOT EXISTS kv_store (
  namespace   TEXT NOT NULL DEFAULT 'default',
  key         TEXT NOT NULL,
  value_json  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (namespace, key)
);

CREATE TABLE IF NOT EXISTS tool_audit (
  id          TEXT PRIMARY KEY,
  session_id  TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  message_id  TEXT,
  agent_id    TEXT,
  tool_name   TEXT NOT NULL,
  args_json   TEXT NOT NULL,
  decision    TEXT NOT NULL DEFAULT 'auto' CHECK (decision IN ('auto', 'approved', 'denied', 'blocked')),
  approved_by TEXT CHECK (approved_by IS NULL OR approved_by IN ('tui', 'app', 'telegram', 'policy')),
  ok          INTEGER NOT NULL DEFAULT 1,
  status      TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error', 'failed')),
  duration_ms INTEGER NOT NULL,
  exit_code   INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tool_audit_session ON tool_audit(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tool_audit_tool_status ON tool_audit(tool_name, status, created_at);
`;

/** Apply the idempotent Kinoko schema and record SCHEMA_VERSION in schema_migrations. */
export function applySchema(db: Database): void {
  db.exec(SCHEMA_SQL);
  db.run(
    "INSERT OR IGNORE INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)",
    SCHEMA_VERSION,
    Date.now(),
    "Initial Kinoko native kino:db schema (sessions, branches, FTS5, hybrid memories, kv_store, tool_audit)",
  );
}
