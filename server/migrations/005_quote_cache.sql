CREATE TABLE IF NOT EXISTS quote_cache (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  now REAL NOT NULL,
  low REAL NOT NULL,
  high REAL NOT NULL,
  percent REAL NOT NULL,
  yesterday REAL NOT NULL,
  source TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quote_cache_updated_at
  ON quote_cache (updated_at);

CREATE INDEX IF NOT EXISTS idx_alert_rules_enabled
  ON alert_rules (enabled);

CREATE INDEX IF NOT EXISTS idx_alert_rules_code_enabled
  ON alert_rules (code, enabled);
