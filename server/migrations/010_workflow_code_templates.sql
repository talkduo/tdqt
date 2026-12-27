CREATE TABLE IF NOT EXISTS workflow_code_templates (
  name TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  code TEXT NOT NULL,
  params_json TEXT NOT NULL DEFAULT '{}',
  usage_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
