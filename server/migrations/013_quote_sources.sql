CREATE TABLE IF NOT EXISTS quote_source_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  order_json TEXT NOT NULL,
  disabled_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
