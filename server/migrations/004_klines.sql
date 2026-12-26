CREATE TABLE IF NOT EXISTS kline_cache (
  code TEXT NOT NULL,
  period TEXT NOT NULL,
  adjust TEXT NOT NULL,
  date TEXT NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume REAL,
  source TEXT,
  PRIMARY KEY (code, period, adjust, date)
);

CREATE TABLE IF NOT EXISTS kline_cache_meta (
  code TEXT NOT NULL,
  period TEXT NOT NULL,
  adjust TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (code, period, adjust)
);
