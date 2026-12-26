CREATE TABLE IF NOT EXISTS ai_search_tasks (
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL,
  status TEXT NOT NULL,
  stage TEXT,
  answer TEXT NOT NULL DEFAULT '',
  steps TEXT NOT NULL DEFAULT '[]',
  items TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_search_tasks_updated_at
  ON ai_search_tasks (updated_at DESC);

CREATE TABLE IF NOT EXISTS chart_chat_sessions (
  context_key TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  period TEXT NOT NULL,
  range_from TEXT,
  range_to TEXT,
  messages TEXT NOT NULL DEFAULT '[]',
  pending INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
