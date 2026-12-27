CREATE TABLE IF NOT EXISTS fund_drawdown_cache (
  code TEXT NOT NULL,
  window_years INTEGER NOT NULL,
  max_drawdown REAL NOT NULL,
  peak_date TEXT NOT NULL,
  peak_nav REAL NOT NULL,
  trough_date TEXT NOT NULL,
  trough_nav REAL NOT NULL,
  current_drawdown REAL NOT NULL,
  recovery_from_trough REAL NOT NULL,
  repaired INTEGER NOT NULL,
  latest_date TEXT NOT NULL,
  latest_nav REAL NOT NULL,
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (code, window_years)
);
