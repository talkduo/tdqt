CREATE TABLE IF NOT EXISTS fund_high_cache (
  code TEXT NOT NULL,
  lookback_years INTEGER NOT NULL,
  high_nav REAL NOT NULL,
  high_date TEXT NOT NULL,
  latest_date TEXT NOT NULL,
  latest_nav REAL NOT NULL,
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (code, lookback_years)
);

DELETE FROM workflow_code_templates WHERE name = 'fund_year_high_filter';
