-- 模拟交易表结构。
-- 股票规则来源：aaeddy/stock（初始 10 万元、佣金万 3 最低 5 元、100 股整数倍、即时成交）。
-- 场外基金规则来源：liujiayii/fund-plan（初始 500 万元、T+1 净值确认、内扣申购费、
-- FIFO 份额批次与持有期阶梯赎回费）。
CREATE TABLE IF NOT EXISTS sim_accounts (
  kind TEXT PRIMARY KEY CHECK (kind IN ('stock', 'fund')),
  cash_cents INTEGER NOT NULL,
  initial_cents INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO sim_accounts (kind, cash_cents, initial_cents)
VALUES ('stock', 10000000, 10000000);

INSERT OR IGNORE INTO sim_accounts (kind, cash_cents, initial_cents)
VALUES ('fund', 500000000, 500000000);

CREATE TABLE IF NOT EXISTS sim_stock_positions (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  shares INTEGER NOT NULL,
  cost_amount_cents INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sim_stock_orders (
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

CREATE INDEX IF NOT EXISTS idx_sim_stock_orders_created_at
  ON sim_stock_orders(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS sim_fund_holdings (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  total_shares_scaled INTEGER NOT NULL DEFAULT 0,
  total_cost_cents INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sim_fund_lots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  shares_scaled INTEGER NOT NULL,
  cost_cents INTEGER NOT NULL,
  confirm_date TEXT NOT NULL,
  order_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_sim_fund_lots_code
  ON sim_fund_lots(code, confirm_date, id);

CREATE TABLE IF NOT EXISTS sim_fund_orders (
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

CREATE INDEX IF NOT EXISTS idx_sim_fund_orders_status
  ON sim_fund_orders(status, confirm_date, id);
