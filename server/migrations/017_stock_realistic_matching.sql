-- 股票模拟撮合：记录实际成交价（开盘集合竞价可能与委托价不同）。
ALTER TABLE sim_stock_orders ADD COLUMN deal_price_scaled INTEGER;

ALTER TABLE real_stock_orders ADD COLUMN deal_price_scaled INTEGER;

UPDATE sim_stock_orders
SET deal_price_scaled = price_scaled
WHERE status = 'filled' AND deal_price_scaled IS NULL;

UPDATE real_stock_orders
SET deal_price_scaled = price_scaled
WHERE status = 'filled' AND deal_price_scaled IS NULL;
