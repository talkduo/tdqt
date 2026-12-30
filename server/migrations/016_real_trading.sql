-- 真实交易预留表结构，与模拟交易 sim_* 表完全隔离。
-- 真实交易接入后可直接写入以下表，后端按 mode 选择前缀读取，模拟/真实数据互不影响。
CREATE TABLE IF NOT EXISTS real_accounts (
  kind TEXT PRIMARY KEY CHECK (kind IN ('stock', 'fund')),
  cash_cents INTEGER NOT NULL,
  initial_cents INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS real_stock_positions (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  shares INTEGER NOT NULL,
  cost_amount_cents INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS real_stock_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  price_scaled INTEGER NOT NULL,
  shares INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  commission_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'filled',
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_real_stock_orders_created_at
  ON real_stock_orders(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS real_fund_holdings (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  total_shares_scaled INTEGER NOT NULL DEFAULT 0,
  total_cost_cents INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS real_fund_lots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  shares_scaled INTEGER NOT NULL,
  cost_cents INTEGER NOT NULL,
  confirm_date TEXT NOT NULL,
  order_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_real_fund_lots_code
  ON real_fund_lots(code, confirm_date, id);

CREATE TABLE IF NOT EXISTS real_fund_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  amount_cents INTEGER,
  shares_scaled INTEGER,
  place_date TEXT NOT NULL,
  confirm_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'failed')),
  deal_nav_scaled INTEGER,
  deal_shares_scaled INTEGER,
  deal_amount_cents INTEGER,
  fee_cents INTEGER,
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_real_fund_orders_status
  ON real_fund_orders(status, confirm_date, id);
