import { getRawDatabase } from "./db";
import { getCachedQuotes } from "./quoteCache";
import { fetchFundNavHistory, normalizeFundCode } from "./funds";
import {
  fetchQuotesFast,
  normalizeStockCode,
  StockInputError,
  type Quote,
} from "./stocks";

// ============================================================================
// 模拟交易规则常量
//
// 股票规则来源：aaeddy/stock
//   backend/config.py + backend/trading_engine.py + frontend/app.js
//   - 初始资金 100,000 元
//   - 佣金：成交额 × 0.03%（万分之 3），最低 5 元
//   - 买入扣 price*shares + commission；卖出收 price*shares - commission
//   - 持仓成本按成交金额/股数均摊（成本额不含佣金）
//   - 数量必须为 100 股整数倍
//   - 下单先挂委托（买单冻结现金、卖单占用可卖数量，可撤单）；交易时段内按价格主动程度随机撮合：
//     买价越高盘口越多越易成交，卖价越低越易成交，但下跌回撤时卖盘流动性差、折价也可能无法成交
//   - 隔夜委托在开市时模拟集合竞价，按最大可成交量的候选价位确定开盘价
//
// 场外基金规则来源：liujiayii/fund-plan
//   app/domain/config.ts / purchase.ts / redeem.ts / trading-calendar.ts
//   services/trade.ts / services/settle.ts
//   - 初始本金 5,000,000 元
//   - 金额以分、份额 ×10000、净值 ×10000、费率万分之存储，HALF_UP 取整
//   - 北京时间 15:00 前下单吃当日净值，15:00 及以后/非交易日顺延下一交易日
//   - 买入按内扣法：净申购 = 金额 ÷ (1+费率)，费用 = 金额 - 净申购，份额 = 净申购 ÷ 净值
//   - 买单下立即冻结现金，卖单占用份额；pending -> confirmed / cancelled / failed
//   - 赎回按确认日 FIFO 消耗份额批次，按自然日持有期阶梯收赎回费
// ============================================================================

const STOCK_COMMISSION_RATE = 3; // 万分之 3
const STOCK_MIN_COMMISSION_CENTS = 500; // 5 元
const STOCK_LOT_SIZE = 100;

const FUND_MIN_PURCHASE_CENTS = 1000; // 10 元（fund-plan 默认起购金额）
const FUND_PURCHASE_RATE = 0; // 申购费率（万分之），fund-plan 未配置基金时默认 0
const SHARE_SCALE = 10000;
const NAV_SCALE = 10000;
const RATE_SCALE = 10000;

export type TradeMarket = "stock" | "fund";
export type TradingDataMode = "sim" | "real";
export type SimTradeSide = "buy" | "sell";

export interface RedeemTier {
  minDays: number;
  maxDays: number | null;
  rate: number;
}

// fund-plan DEFAULT_REDEEM_TIERS：左闭右开，单位自然日，费率万分之
export const DEFAULT_REDEEM_TIERS: RedeemTier[] = [
  { minDays: 0, maxDays: 7, rate: 150 }, // < 7 天：1.5%
  { minDays: 7, maxDays: 365, rate: 50 }, // 7 天 ~ 不满 1 年：0.5%
  { minDays: 365, maxDays: 730, rate: 25 }, // 1 ~ 不满 2 年：0.25%
  { minDays: 730, maxDays: null, rate: 0 }, // 满 2 年：免赎回费
];

// fund-plan CN_HOLIDAYS（2026 年安排及 2027 元旦顺延）
const CN_HOLIDAYS = new Set<string>([
  "2026-01-01",
  "2026-01-02",
  "2026-02-16",
  "2026-02-17",
  "2026-02-18",
  "2026-02-19",
  "2026-02-20",
  "2026-02-23",
  "2026-04-06",
  "2026-05-01",
  "2026-05-04",
  "2026-05-05",
  "2026-06-19",
  "2026-09-25",
  "2026-10-01",
  "2026-10-02",
  "2026-10-05",
  "2026-10-06",
  "2026-10-07",
  "2026-10-08",
  "2027-01-01",
]);

type SqlParam = string | number | null;

type AccountRow = {
  kind: string;
  cash_cents: number;
  initial_cents: number;
};

type StockPositionRow = {
  code: string;
  name: string;
  shares: number;
  cost_amount_cents: number;
};

type StockOrderRow = {
  id: number;
  code: string;
  name: string;
  side: SimTradeSide;
  price_scaled: number;
  shares: number;
  amount_cents: number;
  commission_cents: number;
  total_cents: number;
  status: string;
  message: string | null;
  deal_price_scaled: number | null;
  created_at: string;
  updated_at: string;
};

type FundHoldingRow = {
  code: string;
  name: string;
  total_shares_scaled: number;
  total_cost_cents: number;
};

type FundLotRow = {
  id: number;
  code: string;
  shares_scaled: number;
  cost_cents: number;
  confirm_date: string;
};

type FundOrderRow = {
  id: number;
  code: string;
  name: string;
  side: SimTradeSide;
  amount_cents: number | null;
  shares_scaled: number | null;
  place_date: string;
  confirm_date: string;
  status: "pending" | "confirmed" | "cancelled" | "failed";
  deal_nav_scaled: number | null;
  deal_shares_scaled: number | null;
  deal_amount_cents: number | null;
  fee_cents: number | null;
  message: string | null;
  created_at: string;
  updated_at: string;
};

export type SimTradeOrder = {
  orderId: string;
  market: TradeMarket;
  code: string;
  name: string;
  side: SimTradeSide;
  type: "market";
  price: number | null;
  quantity: number;
  filledQuantity: number;
  status:
    | "pending"
    | "submitted"
    | "partially_filled"
    | "filled"
    | "cancelled"
    | "rejected";
  message?: string;
  amount?: number;
  fee?: number;
  totalAmount?: number;
  placeDate?: string;
  confirmDate?: string;
  createdAt: string;
  updatedAt: string;
};

export type SimTradePosition = {
  code: string;
  name: string;
  quantity: number;
  availableQuantity: number;
  costPrice: number;
  marketPrice: number;
  marketValue: number;
  profit: number;
};

function rawDb() {
  return getRawDatabase();
}

function execute(
  sql: string,
  params: SqlParam[] = []
): { changes: number; lastInsertRowid: number } {
  const result = rawDb()
    .prepare(sql)
    .run(...params);
  return {
    changes: Number(result.changes),
    lastInsertRowid: Number(result.lastInsertRowid),
  };
}

function selectOne<T>(sql: string, params: SqlParam[] = []): T | undefined {
  return rawDb()
    .prepare(sql)
    .get(...params) as T | undefined;
}

function selectAll<T>(sql: string, params: SqlParam[] = []): T[] {
  return rawDb()
    .prepare(sql)
    .all(...params) as T[];
}

function transaction<T>(fn: () => T): T {
  const db = rawDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// ================================ 数值工具 ================================

/** 正数（非负）BigInt 除法，HALF_UP 四舍五入到整数 */
function roundDiv(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) {
    throw new Error("除数必须为正数");
  }
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const rounded = (abs * 2n + denominator) / (denominator * 2n);
  return Number(negative ? -rounded : rounded);
}

function roundHalfUp(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/**
 * 将用户输入的数字/字符串按指定小数位缩放为安全整数，采用 HALF_UP。
 * 例如金额（分，scale=2）、价格/净值（scale=4）、份额（scale=4）。
 */
function parseDecimalScaled(value: unknown, scale: number, label: string): number {
  let text = "";

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new StockInputError(`${label}必须是有效的数字`);
    }
    text = value.toFixed(Math.min(12, scale + 1));
  } else if (typeof value === "string") {
    text = value.trim();
  }

  if (!/^\d+(\.\d+)?$/.test(text)) {
    throw new StockInputError(`${label}必须是大于 0 的数字`);
  }

  const [integerPart, fractionRaw = ""] = text.split(".");
  const fraction = fractionRaw.padEnd(scale + 1, "0");
  const base = BigInt(integerPart + fraction.slice(0, scale));
  const roundDigit = Number(fraction[scale] ?? "0");
  const scaled = Number(base + (roundDigit >= 5 ? 1n : 0n));

  if (!Number.isSafeInteger(scaled) || scaled <= 0) {
    throw new StockInputError(`${label}必须是大于 0 的数字`);
  }

  return scaled;
}

function centsToYuan(cents: number): number {
  return roundHalfUp(cents) / 100;
}

function scaledToNumber(value: number, scale: number): number {
  return value / scale;
}

function formatScaled(value: number, scale: number, digits: number): string {
  return (value / scale).toFixed(digits);
}

function parseSide(value: unknown): SimTradeSide {
  if (value === "buy" || value === "sell") {
    return value;
  }
  throw new StockInputError("交易方向仅支持买入或卖出");
}

function normalizeMarket(value: unknown): TradeMarket {
  if (value === "stock" || value === "fund") {
    return value;
  }
  throw new StockInputError("交易市场仅支持 stock 或 fund");
}

function normalizeDataMode(value: unknown): TradingDataMode {
  return value === "real" ? "real" : "sim";
}

function tablePrefix(mode: TradingDataMode): string {
  return mode === "real" ? "real_" : "sim_";
}

// ================================ 行情辅助 ================================

async function getQuotesForCodes(
  codes: string[]
): Promise<Record<string, Quote>> {
  if (codes.length === 0) {
    return {};
  }

  const unique = [...new Set(codes)];
  const result: Record<string, Quote> = {};

  try {
    const cached = await getCachedQuotes(unique);
    for (const code of unique) {
      const quote = cached[code]?.quote;
      if (quote && Number.isFinite(quote.now) && quote.now > 0) {
        result[code] = quote;
      }
    }
  } catch {
    // 缓存读取失败时走实时行情
  }

  const missing = unique.filter((code) => !result[code]);
  if (missing.length > 0) {
    try {
      const fetched = await fetchQuotesFast(missing);
      for (const code of missing) {
        const quote = fetched[code]?.quote;
        if (quote && Number.isFinite(quote.now) && quote.now > 0) {
          result[code] = quote;
        }
      }
    } catch {
      // 行情不可用时保留已有缓存
    }
  }

  return result;
}

// ================================ 基金领域计算 ================================

export function toBeijingParts(now: Date): {
  date: string;
  hour: number;
  minute: number;
  weekday: number;
} {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return {
    date: `${year}-${month}-${day}`,
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    weekday: shifted.getUTCDay(),
  };
}

/**
 * 股票交易时段判断（北京时间）：
 * - A 股：工作日 09:30-11:30、13:00-15:00
 * - 港股：工作日 09:30-12:00、13:00-16:00
 * 周末、节假日或时段外下单只挂委托，待开市后撮合成交。
 */
function isStockMarketOpen(code: string, now: Date): boolean {
  const { date, hour, minute, weekday } = toBeijingParts(now);
  if (weekday === 0 || weekday === 6 || CN_HOLIDAYS.has(date)) {
    return false;
  }
  const minutes = hour * 60 + minute;
  if (/^HK/i.test(code)) {
    return (
      (minutes >= 9 * 60 + 30 && minutes < 12 * 60) ||
      (minutes >= 13 * 60 && minutes < 16 * 60)
    );
  }
  return (
    (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) ||
    (minutes >= 13 * 60 && minutes < 15 * 60)
  );
}

function isTradingDay(date: string): boolean {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) {
    return false;
  }
  return !CN_HOLIDAYS.has(date);
}

function addDays(date: string, days: number): string {
  const cursor = new Date(`${date}T00:00:00Z`);
  cursor.setUTCDate(cursor.getUTCDate() + days);
  return cursor.toISOString().slice(0, 10);
}

/** fund-plan resolveConfirmDate：交易日 15:00 前吃当日净值，否则顺延下一交易日 */
export function resolveConfirmDate(now: Date): string {
  const { date, hour } = toBeijingParts(now);
  if (isTradingDay(date) && hour < 15) {
    return date;
  }
  let cursor = date;
  for (let index = 0; index < 30; index += 1) {
    cursor = addDays(cursor, 1);
    if (isTradingDay(cursor)) {
      return cursor;
    }
  }
  throw new Error("未能在 30 天内找到下一交易日，请检查节假日表");
}

/** 自然日差，用于持有期阶梯赎回费率 */
function countDays(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86400000
  );
}

function findRedeemRate(tiers: RedeemTier[], holdDays: number): number {
  for (const tier of tiers) {
    const hitLower = holdDays >= tier.minDays;
    const hitUpper = tier.maxDays === null || holdDays < tier.maxDays;
    if (hitLower && hitUpper) {
      return tier.rate;
    }
  }
  return Math.max(...tiers.map((tier) => tier.rate));
}

/** fund-plan calcPurchase：内扣法，净申购 + 费用 === 申购金额 */
export function calcPurchase(
  amountCents: number,
  navScaled: number,
  purchaseRate: number
): { netAmountCents: number; feeCents: number; sharesScaled: number } {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new Error("申购金额必须为正整数（分）");
  }
  if (!Number.isSafeInteger(navScaled) || navScaled <= 0) {
    throw new Error("确认日净值必须为正数");
  }
  if (purchaseRate < 0) {
    throw new Error("申购费率不能为负");
  }

  const netAmountCents = roundDiv(
    BigInt(amountCents) * BigInt(RATE_SCALE),
    BigInt(RATE_SCALE + purchaseRate)
  );
  const feeCents = amountCents - netAmountCents;
  // 份额×10000 = 净申购金额(分) × 1_000_000 / 净值×10000
  const sharesScaled = roundDiv(
    BigInt(netAmountCents) * 1_000_000n,
    BigInt(navScaled)
  );

  return { netAmountCents, feeCents, sharesScaled };
}

interface RedeemLotResult {
  lotId: number;
  consumedSharesScaled: number;
  holdDays: number;
  rate: number;
  grossCents: number;
  feeCents: number;
  netCents: number;
  costCents: number;
}

interface RedeemResult {
  lotResults: RedeemLotResult[];
  totalGrossCents: number;
  totalFeeCents: number;
  totalNetCents: number;
  totalCostCents: number;
  realizedPnlCents: number;
}

/** fund-plan calcRedeem：FIFO 按批次消耗，每批按自身持有天数查阶梯费率 */
function calcRedeem(
  lots: FundLotRow[],
  redeemSharesScaled: number,
  navScaled: number,
  confirmDate: string,
  tiers: RedeemTier[]
): RedeemResult {
  if (!Number.isSafeInteger(redeemSharesScaled) || redeemSharesScaled <= 0) {
    throw new Error("赎回份额必须为正数");
  }
  if (!Number.isSafeInteger(navScaled) || navScaled <= 0) {
    throw new Error("确认日净值必须为正数");
  }
  if (lots.length === 0) {
    throw new Error("没有可赎回的份额批次");
  }

  const totalAvailable = lots.reduce((sum, lot) => sum + lot.shares_scaled, 0);
  if (redeemSharesScaled > totalAvailable) {
    throw new Error(
      `份额不足：持有 ${formatScaled(totalAvailable, SHARE_SCALE, 2)}，尝试赎回 ${formatScaled(redeemSharesScaled, SHARE_SCALE, 2)}`
    );
  }

  const sorted = [...lots].sort((left, right) => {
    if (left.confirm_date !== right.confirm_date) {
      return left.confirm_date < right.confirm_date ? -1 : 1;
    }
    return left.id - right.id;
  });

  const lotResults: RedeemLotResult[] = [];
  let remaining = redeemSharesScaled;

  for (const lot of sorted) {
    if (remaining <= 0) {
      break;
    }

    const consumed = Math.min(lot.shares_scaled, remaining);
    remaining -= consumed;

    const holdDays = countDays(lot.confirm_date, confirmDate);
    const rate = findRedeemRate(tiers, holdDays);
    // 赎回金额（分）= 份额×10000 × 净值×10000 / 1_000_000
    const grossCents = roundDiv(
      BigInt(consumed) * BigInt(navScaled),
      1_000_000n
    );
    const feeCents = roundDiv(
      BigInt(grossCents) * BigInt(rate),
      BigInt(RATE_SCALE)
    );
    const netCents = grossCents - feeCents;
    const costCents =
      consumed === lot.shares_scaled
        ? lot.cost_cents
        : roundDiv(
            BigInt(lot.cost_cents) * BigInt(consumed),
            BigInt(lot.shares_scaled)
          );

    lotResults.push({
      lotId: lot.id,
      consumedSharesScaled: consumed,
      holdDays,
      rate,
      grossCents,
      feeCents,
      netCents,
      costCents,
    });
  }

  const totalGrossCents = lotResults.reduce((sum, item) => sum + item.grossCents, 0);
  const totalFeeCents = lotResults.reduce((sum, item) => sum + item.feeCents, 0);
  const totalNetCents = lotResults.reduce((sum, item) => sum + item.netCents, 0);
  const totalCostCents = lotResults.reduce((sum, item) => sum + item.costCents, 0);

  return {
    lotResults,
    totalGrossCents,
    totalFeeCents,
    totalNetCents,
    totalCostCents,
    realizedPnlCents: totalNetCents - totalCostCents,
  };
}

// ================================ 账户读取 ================================

function getAccountRow(
  kind: TradeMarket,
  prefix = "sim_"
): AccountRow | undefined {
  return selectOne<AccountRow>(
    `SELECT kind, cash_cents, initial_cents FROM ${prefix}accounts WHERE kind = ?`,
    [kind]
  );
}

// ================================ 股票模拟（aaeddy/stock） ================================

function parseStockShares(value: unknown): number {
  const shares =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value.trim())
        : Number.NaN;

  if (!Number.isInteger(shares) || shares <= 0) {
    throw new StockInputError("股票数量必须为正整数");
  }
  if (shares % STOCK_LOT_SIZE !== 0) {
    throw new StockInputError("交易数量必须是100的整数倍");
  }
  return shares;
}

function calcStockCommission(amountCents: number): number {
  const fee = roundDiv(
    BigInt(amountCents) * BigInt(STOCK_COMMISSION_RATE),
    BigInt(RATE_SCALE)
  );
  return Math.max(fee, STOCK_MIN_COMMISSION_CENTS);
}

function serializeStockOrder(row: StockOrderRow): SimTradeOrder {
  const filled = row.status === "filled";
  const dealPriceScaled =
    filled && row.deal_price_scaled !== null && row.deal_price_scaled > 0
      ? row.deal_price_scaled
      : row.price_scaled;
  return {
    orderId: `stock-${row.id}`,
    market: "stock",
    code: row.code,
    name: row.name || row.code,
    side: row.side,
    type: "market",
    price: scaledToNumber(dealPriceScaled, NAV_SCALE),
    quantity: row.shares,
    filledQuantity: filled ? row.shares : 0,
    status:
      row.status === "filled"
        ? "filled"
        : row.status === "pending"
          ? "pending"
          : row.status === "cancelled"
            ? "cancelled"
            : "rejected",
    message: row.message ?? undefined,
    amount: centsToYuan(row.amount_cents),
    fee: centsToYuan(row.commission_cents),
    totalAmount: centsToYuan(row.total_cents),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getStockOrder(id: number): SimTradeOrder | null {
  const row = selectOne<StockOrderRow>(
    "SELECT * FROM sim_stock_orders WHERE id = ?",
    [id]
  );
  return row ? serializeStockOrder(row) : null;
}

function applyStockBuyFill(
  code: string,
  name: string,
  shares: number,
  amountCents: number,
  nowIso: string
): void {
  const existing = selectOne<StockPositionRow>(
    "SELECT * FROM sim_stock_positions WHERE code = ?",
    [code]
  );

  if (existing) {
    const totalShares = existing.shares + shares;
    const totalCostAmount = existing.cost_amount_cents + amountCents;
    execute(
      `UPDATE sim_stock_positions
       SET name = ?, shares = ?, cost_amount_cents = ?, updated_at = ?
       WHERE code = ?`,
      [name, totalShares, totalCostAmount, nowIso, code]
    );
  } else {
    execute(
      `INSERT INTO sim_stock_positions (code, name, shares, cost_amount_cents, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [code, name, shares, amountCents, nowIso]
    );
  }
}

function applyStockSellPosition(
  code: string,
  position: StockPositionRow,
  shares: number,
  nowIso: string
): void {
  if (shares === position.shares) {
    execute("DELETE FROM sim_stock_positions WHERE code = ?", [code]);
    return;
  }
  // aaeddy/stock 部分卖出：cost_amount -= cost_price * shares
  const costReduction = roundDiv(
    BigInt(position.cost_amount_cents) * BigInt(shares),
    BigInt(position.shares)
  );
  execute(
    `UPDATE sim_stock_positions
     SET shares = ?, cost_amount_cents = ?, updated_at = ?
     WHERE code = ?`,
    [
      position.shares - shares,
      position.cost_amount_cents - costReduction,
      nowIso,
      code,
    ]
  );
}

function getPendingStockSellShares(code: string, prefix = "sim_"): number {
  const row = selectOne<{ total: number | null }>(
    `SELECT COALESCE(SUM(shares), 0) AS total
     FROM ${prefix}stock_orders
     WHERE code = ? AND side = 'sell' AND status = 'pending'`,
    [code]
  );
  return Number(row?.total ?? 0);
}

export async function placeStockOrder(input: {
  code: unknown;
  side: unknown;
  price?: unknown;
  quantity?: unknown;
  name?: unknown;
}): Promise<SimTradeOrder> {
  const code = normalizeStockCode(String(input.code ?? ""));
  if (/^OF\d{6}$/.test(code)) {
    throw new StockInputError("场外基金请使用基金模拟交易");
  }
  const side = parseSide(input.side);
  const shares = parseStockShares(input.quantity);
  const hasPrice =
    input.price !== undefined &&
    input.price !== null &&
    String(input.price).trim() !== "";

  let quote: Quote | undefined;
  const quotes = await getQuotesForCodes([code]);
  quote = quotes[code];

  if (!hasPrice && !quote) {
    throw new StockInputError("暂时无法获取当前行情价格，请填写委托价格后重试");
  }

  const priceScaled = hasPrice
    ? parseDecimalScaled(input.price, 4, "委托价格")
    : parseDecimalScaled(quote!.now, 4, "当前行情价格");
  const name =
    quote?.name ||
    (typeof input.name === "string" && input.name.trim()
      ? input.name.trim()
      : code);

  const amountCents = roundDiv(
    BigInt(priceScaled) * BigInt(shares),
    100n
  );
  const commissionCents = calcStockCommission(amountCents);
  const totalCents =
    side === "buy" ? amountCents + commissionCents : amountCents - commissionCents;
  const now = new Date();
  const nowIso = now.toISOString();
  const marketOpen = isStockMarketOpen(code, now);

  if (marketOpen) {
    // 开市时先尝试撮合此前休市期间挂下的股票委托
    await settlePendingStockOrders().catch(() => undefined);
  }

  const orderId = transaction(() => {
    const account = getAccountRow("stock");
    if (!account) {
      throw new Error("股票模拟账户不存在");
    }

    if (side === "buy") {
      if (totalCents > account.cash_cents) {
        throw new StockInputError(
          `资金不足：可用 ${centsToYuan(account.cash_cents).toFixed(2)} 元，需要 ${centsToYuan(totalCents).toFixed(2)} 元`
        );
      }

      // 委托挂单即冻结对应现金，成交后再转为持仓；撤单退回冻结现金
      execute(
        "UPDATE sim_accounts SET cash_cents = cash_cents - ?, updated_at = ? WHERE kind = 'stock'",
        [totalCents, nowIso]
      );

      const inserted = execute(
        `INSERT INTO sim_stock_orders
          (code, name, side, price_scaled, shares, amount_cents, commission_cents, total_cents, status, message, created_at, updated_at)
         VALUES (?, ?, 'buy', ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        [
          code,
          name,
          priceScaled,
          shares,
          amountCents,
          commissionCents,
          totalCents,
          marketOpen ? "已报单，等待撮合" : "休市期间委托，开市后成交",
          nowIso,
          nowIso,
        ]
      );

      return inserted.lastInsertRowid;
    }

    const position = selectOne<StockPositionRow>(
      "SELECT * FROM sim_stock_positions WHERE code = ?",
      [code]
    );

    if (!position) {
      throw new StockInputError("未持有该股票");
    }
    const pendingSellShares = getPendingStockSellShares(code);
    const availableShares = Math.max(0, position.shares - pendingSellShares);
    if (shares > availableShares) {
      throw new StockInputError(
        pendingSellShares > 0
          ? "可用持仓数量不足（部分持仓已被挂单占用）"
          : "持仓数量不足"
      );
    }

    const inserted = execute(
      `INSERT INTO sim_stock_orders
        (code, name, side, price_scaled, shares, amount_cents, commission_cents, total_cents, status, message, created_at, updated_at)
       VALUES (?, ?, 'sell', ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      [
        code,
        name || position.name,
        priceScaled,
        shares,
        amountCents,
        commissionCents,
        totalCents,
        marketOpen ? "已报单，等待撮合" : "休市期间委托，开市后成交",
        nowIso,
        nowIso,
      ]
    );

    return inserted.lastInsertRowid;
  });

  // 开市时立即尝试一次撮合（挂单价越主动、越接近/穿过盘口成交概率越高）
  await settlePendingStockOrders().catch(() => undefined);

  const order = getStockOrder(orderId);
  if (!order) {
    throw new Error("创建股票委托失败");
  }
  return order;
}

function wasCreatedBeforeTodayOpen(createdAt: string, now: Date): boolean {
  const created = new Date(createdAt);
  if (!Number.isFinite(created.getTime())) {
    return false;
  }
  const createdParts = toBeijingParts(created);
  const todayParts = toBeijingParts(now);
  if (createdParts.date < todayParts.date) {
    return true;
  }
  if (createdParts.date > todayParts.date) {
    return false;
  }
  return createdParts.hour * 60 + createdParts.minute < 9 * 60 + 30;
}

/** 回撤/下跌压力：跌幅越深、距日内高点回撤越大，卖盘流动性越差 */
function computeStockStress(quote: Quote | undefined, refPrice: number): number {
  if (!quote) {
    return 0;
  }
  const percent = Number.isFinite(quote.percent) ? quote.percent : 0;
  const decline = Math.max(0, -percent);
  const high = quote.high && quote.high > 0 ? quote.high : refPrice;
  const drawdown =
    refPrice > 0 && high > refPrice ? (high - refPrice) / high : 0;
  return Math.max(0, Math.min(1, decline * 18 + drawdown * 10));
}

/**
 * 连续竞价随机成交概率：
 * - 买入价越高于盘口价，成交概率越高；卖出价越低于盘口价，成交概率越高
 * - 下跌/回撤压力越大，卖单越难成交，大幅折价也可能无人接盘而挂单被套
 */
function calcStockFillProbability(
  side: SimTradeSide,
  orderPrice: number,
  refPrice: number,
  stress: number
): number {
  if (!(orderPrice > 0) || !(refPrice > 0)) {
    return 0;
  }
  const diff =
    side === "buy"
      ? (orderPrice - refPrice) / refPrice
      : (refPrice - orderPrice) / refPrice;
  let probability = 0.16 + diff * 40;
  probability = Math.max(0.02, Math.min(0.95, probability));

  if (side === "sell") {
    const stressFactor = Math.max(0.05, 1 - stress * 0.95);
    probability *= stressFactor;
    if (stress > 0.5 && diff > 0.02) {
      // 急跌时即使大幅折价也可能缺少买盘，挂单被套
      probability *= 0.4;
    }
    probability = Math.min(0.9, probability);
  } else if (stress > 0.85) {
    probability *= 0.85;
  }

  return Math.max(0.01, Math.min(0.95, probability));
}

function fillStockOrderAtPrice(
  order: StockOrderRow,
  dealPriceScaled: number,
  message: string,
  nowIso: string
): void {
  transaction(() => {
    const current = selectOne<StockOrderRow>(
      "SELECT * FROM sim_stock_orders WHERE id = ? AND status = 'pending'",
      [order.id]
    );
    if (!current) {
      return;
    }

    const amountCents = roundDiv(
      BigInt(dealPriceScaled) * BigInt(current.shares),
      100n
    );
    const commissionCents = calcStockCommission(amountCents);
    const actualTotalCents =
      current.side === "buy"
        ? amountCents + commissionCents
        : amountCents - commissionCents;

    if (current.side === "buy") {
      const refund = current.total_cents - actualTotalCents;
      if (refund !== 0) {
        if (refund < 0) {
          const account = getAccountRow("stock");
          if (!account || account.cash_cents + refund < 0) {
            throw new Error("资金不足");
          }
        }
        execute(
          "UPDATE sim_accounts SET cash_cents = cash_cents + ?, updated_at = ? WHERE kind = 'stock'",
          [refund, nowIso]
        );
      }
      applyStockBuyFill(
        current.code,
        current.name,
        current.shares,
        amountCents,
        nowIso
      );
      execute(
        `UPDATE sim_stock_orders
         SET status = 'filled', deal_price_scaled = ?, amount_cents = ?,
             commission_cents = ?, total_cents = ?, message = ?, updated_at = ?
         WHERE id = ? AND status = 'pending'`,
        [
          dealPriceScaled,
          amountCents,
          commissionCents,
          actualTotalCents,
          message,
          nowIso,
          current.id,
        ]
      );
      return;
    }

    const position = selectOne<StockPositionRow>(
      "SELECT * FROM sim_stock_positions WHERE code = ?",
      [current.code]
    );
    if (!position || position.shares < current.shares) {
      execute(
        "UPDATE sim_stock_orders SET status = 'rejected', message = ?, updated_at = ? WHERE id = ?",
        ["持仓不足，委托失败", nowIso, current.id]
      );
      return;
    }

    execute(
      "UPDATE sim_accounts SET cash_cents = cash_cents + ?, updated_at = ? WHERE kind = 'stock'",
      [actualTotalCents, nowIso]
    );
    applyStockSellPosition(current.code, position, current.shares, nowIso);
    execute(
      `UPDATE sim_stock_orders
       SET status = 'filled', deal_price_scaled = ?, amount_cents = ?,
           commission_cents = ?, total_cents = ?, message = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
      [
        dealPriceScaled,
        amountCents,
        commissionCents,
        actualTotalCents,
        message,
        nowIso,
        current.id,
      ]
    );
  });
}

/**
 * 模拟开盘集合竞价：把隔夜挂单与随机合成的对手盘按候选价位撮合，
 * 选择成交量最大的价位作为开盘价（成交量相同取最接近昨收的价位）。
 */
function computeStockOpeningPrice(
  orders: StockOrderRow[],
  quote: Quote | undefined
): number | null {
  const refPrice =
    quote && quote.yesterday > 0
      ? quote.yesterday
      : quote && quote.now > 0
        ? quote.now
        : orders.length > 0
          ? scaledToNumber(orders[0].price_scaled, NAV_SCALE)
          : 0;
  if (!(refPrice > 0)) {
    return null;
  }

  const randomLots = () => 100 * (3 + Math.floor(Math.random() * 13));
  const imbalance = 0.85 + Math.random() * 0.3;
  const synBuyBase = randomLots() * imbalance;
  const synSellBase = randomLots() / imbalance;

  const candidatePrices = new Set<number>();
  for (let index = -10; index <= 10; index += 1) {
    candidatePrices.add(refPrice * (1 + index * 0.005));
  }
  for (const order of orders) {
    const price = scaledToNumber(order.price_scaled, NAV_SCALE);
    candidatePrices.add(
      Math.max(refPrice * 0.85, Math.min(refPrice * 1.15, price))
    );
  }

  let bestPrice = refPrice;
  let bestMatched = -1;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const rawPrice of candidatePrices) {
    const price = Math.max(0.001, rawPrice);
    const rel = (price - refPrice) / refPrice;
    const synBuy = synBuyBase * Math.exp(-35 * rel);
    const synSell = synSellBase * Math.exp(35 * rel);
    let ourBuy = 0;
    let ourSell = 0;
    for (const order of orders) {
      const limit = scaledToNumber(order.price_scaled, NAV_SCALE);
      if (order.side === "buy" && limit >= price) {
        ourBuy += order.shares;
      } else if (order.side === "sell" && limit <= price) {
        ourSell += order.shares;
      }
    }
    const matched = Math.min(synBuy + ourBuy, synSell + ourSell);
    const distance = Math.abs(price - refPrice);
    if (
      matched > bestMatched + 1e-6 ||
      (Math.abs(matched - bestMatched) <= 1e-6 && distance < bestDistance)
    ) {
      bestMatched = matched;
      bestDistance = distance;
      bestPrice = price;
    }
  }

  const tick = refPrice >= 10 ? 100 : 10; // 0.01 / 0.001
  const scaled = Math.round(bestPrice * NAV_SCALE);
  const rounded = Math.max(tick, Math.round(scaled / tick) * tick);
  return rounded;
}

/**
 * 股票待成交委托撮合：
 * 1. 隔夜委托在开市时先进行模拟集合竞价，按最大成交量确定开盘价；
 * 2. 盘中按委托价相对盘口价、市场回撤压力的随机概率成交，不保证即时成交。
 */
export async function settlePendingStockOrders(): Promise<void> {
  const now = new Date();
  const nowIso = now.toISOString();
  const pending = selectAll<StockOrderRow>(
    "SELECT * FROM sim_stock_orders WHERE status = 'pending' ORDER BY id ASC"
  );
  if (pending.length === 0) {
    return;
  }

  const openOrders = pending.filter((order) =>
    isStockMarketOpen(order.code, now)
  );
  if (openOrders.length === 0) {
    return;
  }

  const quotes = await getQuotesForCodes(openOrders.map((order) => order.code));
  const byCode = new Map<string, StockOrderRow[]>();
  for (const order of openOrders) {
    const list = byCode.get(order.code);
    if (list) {
      list.push(order);
    } else {
      byCode.set(order.code, [order]);
    }
  }

  for (const [code, list] of byCode) {
    const quote = quotes[code];
    if (!quote) {
      continue;
    }

    // 1) 开盘集合竞价（隔夜挂单）
    const auctionOrders = list.filter((order) =>
      wasCreatedBeforeTodayOpen(order.created_at, now)
    );
    if (auctionOrders.length > 0) {
      const openScaled = computeStockOpeningPrice(auctionOrders, quote);
      if (openScaled && openScaled > 0) {
        const openPrice = scaledToNumber(openScaled, NAV_SCALE);
        const stress = computeStockStress(quote, openPrice);
        const stressFactor = Math.max(0.1, 1 - stress * 0.9);
        const sorted = [...auctionOrders].sort((a, b) => {
          if (a.side !== b.side) {
            return a.side === "buy" ? -1 : 1;
          }
          return a.side === "buy"
            ? b.price_scaled - a.price_scaled
            : a.price_scaled - b.price_scaled;
        });

        for (const order of sorted) {
          const limit = scaledToNumber(order.price_scaled, NAV_SCALE);
          const eligible =
            order.side === "buy" ? limit >= openPrice : limit <= openPrice;
          if (!eligible) {
            continue;
          }
          const probability =
            order.side === "buy"
              ? Math.min(
                  0.92,
                  0.75 + Math.max(0, (limit - openPrice) / openPrice) * 5
                )
              : Math.min(0.85, 0.72 * stressFactor);
          if (Math.random() < probability) {
            fillStockOrderAtPrice(order, openScaled, "开盘成交", nowIso);
          }
        }
      }
    }

    // 2) 盘中连续撮合：未成交委托继续按价格主动程度随机成交
    const stillPending = selectAll<StockOrderRow>(
      "SELECT * FROM sim_stock_orders WHERE code = ? AND status = 'pending' ORDER BY id ASC",
      [code]
    );
    if (stillPending.length === 0) {
      continue;
    }
    const currentRef = quote.now > 0 ? quote.now : quote.yesterday;
    if (!(currentRef > 0)) {
      continue;
    }
    const stress = computeStockStress(quote, currentRef);
    for (const order of stillPending) {
      const limit = scaledToNumber(order.price_scaled, NAV_SCALE);
      const probability = calcStockFillProbability(
        order.side,
        limit,
        currentRef,
        stress
      );
      if (Math.random() < probability) {
        fillStockOrderAtPrice(order, order.price_scaled, "盘中成交", nowIso);
      }
    }
  }
}

function cancelStockOrder(id: number): SimTradeOrder {
  const nowIso = new Date().toISOString();

  transaction(() => {
    const order = selectOne<StockOrderRow>(
      "SELECT * FROM sim_stock_orders WHERE id = ?",
      [id]
    );
    if (!order) {
      throw new StockInputError("委托不存在");
    }
    if (order.status !== "pending") {
      throw new StockInputError("仅待成交委托可撤单");
    }

    execute(
      "UPDATE sim_stock_orders SET status = 'cancelled', message = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
      ["已撤单", nowIso, id]
    );

    // 买单撤单退回冻结现金；卖单挂单占用的可卖数量随撤单自动释放
    if (order.side === "buy" && order.total_cents > 0) {
      execute(
        "UPDATE sim_accounts SET cash_cents = cash_cents + ?, updated_at = ? WHERE kind = 'stock'",
        [order.total_cents, nowIso]
      );
    }
  });

  const order = getStockOrder(id);
  if (!order) {
    throw new StockInputError("委托不存在");
  }
  return order;
}

// ================================ 场外基金模拟（liujiayii/fund-plan） ================================

export function normalizeSimFundCode(raw: unknown): string {
  const text = String(raw ?? "")
    .trim()
    .toUpperCase();

  if (/^\d{6}$/.test(text)) {
    return `OF${text}`;
  }
  if (!/^OF\d{6}$/.test(text)) {
    throw new StockInputError(
      "场外基金代码格式应为 OF 加 6 位数字，例如 OF005866"
    );
  }
  return text;
}

function serializeFundOrder(row: FundOrderRow): SimTradeOrder {
  const statusMap: Record<FundOrderRow["status"], SimTradeOrder["status"]> = {
    pending: "pending",
    confirmed: "filled",
    cancelled: "cancelled",
    failed: "rejected",
  };

  const quantity =
    row.side === "sell"
      ? scaledToNumber(row.shares_scaled ?? 0, SHARE_SCALE)
      : scaledToNumber(row.deal_shares_scaled ?? 0, SHARE_SCALE);

  const filledQuantity =
    row.status === "confirmed"
      ? row.side === "sell"
        ? scaledToNumber(row.shares_scaled ?? 0, SHARE_SCALE)
        : scaledToNumber(row.deal_shares_scaled ?? 0, SHARE_SCALE)
      : 0;

  let amount: number | undefined;
  if (row.side === "buy") {
    amount =
      row.status === "confirmed"
        ? centsToYuan(row.deal_amount_cents ?? row.amount_cents ?? 0)
        : centsToYuan(row.amount_cents ?? 0);
  } else if (row.status === "confirmed") {
    amount = centsToYuan(row.deal_amount_cents ?? 0);
  }

  return {
    orderId: `fund-${row.id}`,
    market: "fund",
    code: row.code,
    name: row.name || row.code,
    side: row.side,
    type: "market",
    price:
      row.deal_nav_scaled === null || row.deal_nav_scaled === undefined
        ? null
        : scaledToNumber(row.deal_nav_scaled, NAV_SCALE),
    quantity,
    filledQuantity,
    status: statusMap[row.status],
    message: row.message ?? undefined,
    amount,
    fee: row.fee_cents === null ? undefined : centsToYuan(row.fee_cents),
    placeDate: row.place_date,
    confirmDate: row.confirm_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getFundOrder(id: number): SimTradeOrder | null {
  const row = selectOne<FundOrderRow>(
    "SELECT * FROM sim_fund_orders WHERE id = ?",
    [id]
  );
  return row ? serializeFundOrder(row) : null;
}

export async function placeFundOrder(input: {
  code: unknown;
  side: unknown;
  amount?: unknown;
  quantity?: unknown;
  name?: unknown;
}): Promise<SimTradeOrder> {
  const code = normalizeSimFundCode(input.code);
  const side = parseSide(input.side);
  const now = new Date();
  const nowIso = now.toISOString();
  const { date: placeDate } = toBeijingParts(now);
  const confirmDate = resolveConfirmDate(now);

  const quotes = await getQuotesForCodes([code]);
  const quote = quotes[code];
  const name =
    quote?.name ||
    (typeof input.name === "string" && input.name.trim()
      ? input.name.trim()
      : `基金${normalizeFundCode(code)}`);

  if (side === "buy") {
    const amountCents = parseDecimalScaled(input.amount, 2, "申购金额");

    if (amountCents < FUND_MIN_PURCHASE_CENTS) {
      throw new StockInputError(
        `申购金额不能低于 ${(FUND_MIN_PURCHASE_CENTS / 100).toFixed(0)} 元`
      );
    }

    const orderId = transaction(() => {
      const account = getAccountRow("fund");
      if (!account) {
        throw new Error("基金模拟账户不存在");
      }
      if (account.cash_cents < amountCents) {
        throw new StockInputError(
          `现金不足：可用 ${centsToYuan(account.cash_cents).toFixed(2)} 元，需要 ${centsToYuan(amountCents).toFixed(2)} 元`
        );
      }

      // 买入立即冻结现金
      execute(
        "UPDATE sim_accounts SET cash_cents = cash_cents - ?, updated_at = ? WHERE kind = 'fund'",
        [amountCents, nowIso]
      );

      const inserted = execute(
        `INSERT INTO sim_fund_orders
          (code, name, side, amount_cents, place_date, confirm_date, status, message, created_at, updated_at)
         VALUES (?, ?, 'buy', ?, ?, ?, 'pending', ?, ?, ?)`,
        [
          code,
          name,
          amountCents,
          placeDate,
          confirmDate,
          `申购待 ${confirmDate} 净值确认`,
          nowIso,
          nowIso,
        ]
      );

      return inserted.lastInsertRowid;
    });

    await settlePendingFundOrders().catch(() => undefined);
    const order = getFundOrder(orderId);
    if (!order) {
      throw new Error("创建基金申购委托失败");
    }
    return order;
  }

  const sharesScaled = parseDecimalScaled(input.quantity, 4, "赎回份额");

  const orderId = transaction(() => {
    const holding = selectOne<FundHoldingRow>(
      "SELECT * FROM sim_fund_holdings WHERE code = ?",
      [code]
    );
    if (!holding || holding.total_shares_scaled <= 0) {
      throw new StockInputError(`没有 ${name} 的持仓，无法赎回`);
    }

    const pendingRow = selectOne<{ total: number | null }>(
      `SELECT COALESCE(SUM(shares_scaled), 0) AS total
       FROM sim_fund_orders
       WHERE code = ? AND side = 'sell' AND status = 'pending'`,
      [code]
    );
    const pendingShares = Number(pendingRow?.total ?? 0);
    const available = holding.total_shares_scaled - pendingShares;

    if (sharesScaled > available) {
      throw new StockInputError(
        `份额不足：持有 ${formatScaled(holding.total_shares_scaled, SHARE_SCALE, 2)} 份，可用 ${formatScaled(available, SHARE_SCALE, 2)} 份`
      );
    }

    // 赎回下单占用份额，不预先入账
    const inserted = execute(
      `INSERT INTO sim_fund_orders
        (code, name, side, shares_scaled, place_date, confirm_date, status, message, created_at, updated_at)
       VALUES (?, ?, 'sell', ?, ?, ?, 'pending', ?, ?, ?)`,
      [
        code,
        name || holding.name,
        sharesScaled,
        placeDate,
        confirmDate,
        `赎回待 ${confirmDate} 净值确认`,
        nowIso,
        nowIso,
      ]
    );

    return inserted.lastInsertRowid;
  });

  await settlePendingFundOrders().catch(() => undefined);
  const order = getFundOrder(orderId);
  if (!order) {
    throw new Error("创建基金赎回委托失败");
  }
  return order;
}

export function cancelFundOrder(id: number): SimTradeOrder {
  const nowIso = new Date().toISOString();

  transaction(() => {
    const order = selectOne<FundOrderRow>(
      "SELECT * FROM sim_fund_orders WHERE id = ?",
      [id]
    );
    if (!order) {
      throw new StockInputError("委托不存在");
    }
    if (order.status !== "pending") {
      throw new StockInputError("仅待确认的委托可以撤单");
    }

    execute(
      `UPDATE sim_fund_orders
       SET status = 'cancelled', message = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
      ["已撤单", nowIso, id]
    );

    // 买单撤单退回冻结现金；卖单占用份额随撤单释放
    if (order.side === "buy" && order.amount_cents && order.amount_cents > 0) {
      execute(
        "UPDATE sim_accounts SET cash_cents = cash_cents + ?, updated_at = ? WHERE kind = 'fund'",
        [order.amount_cents, nowIso]
      );
    }
  });

  const order = getFundOrder(id);
  if (!order) {
    throw new StockInputError("委托不存在");
  }
  return order;
}

export function cancelSimOrder(
  marketInput: unknown,
  orderId: unknown
): SimTradeOrder {
  const market = normalizeMarket(marketInput);
  const id = parseOrderId(orderId);

  if (market === "stock") {
    return cancelStockOrder(id);
  }

  return cancelFundOrder(id);
}

function parseOrderId(value: unknown): number {
  const text = String(value ?? "").trim();
  const match = text.match(/^fund-(\d+)$/) ?? text.match(/^stock-(\d+)$/);
  const id = Number(match ? match[1] : text);

  if (!Number.isInteger(id) || id <= 0) {
    throw new StockInputError("无效的委托编号");
  }
  return id;
}

async function fetchFundNavScaled(
  watchCode: string,
  date: string
): Promise<number | null> {
  try {
    const fundCode = normalizeFundCode(watchCode);
    const history = await fetchFundNavHistory(fundCode, date, date);
    const point = history.items.find((item) => item.date === date);
    if (!point || !Number.isFinite(point.nav) || point.nav <= 0) {
      return null;
    }
    return parseDecimalScaled(point.nav, 4, "基金净值");
  } catch {
    return null;
  }
}

/**
 * 基金待确认委托撮合：只处理确认日 <= 今天（北京时间）且已有当日净值的委托，
 * 按确认日/委托号顺序结算；净值未公布的保持 pending 等下次重试。
 */
export async function settlePendingFundOrders(): Promise<void> {
  const today = toBeijingParts(new Date()).date;
  const pending = selectAll<FundOrderRow>(
    `SELECT * FROM sim_fund_orders
     WHERE status = 'pending' AND confirm_date <= ?
     ORDER BY confirm_date ASC, id ASC`,
    [today]
  );

  if (pending.length === 0) {
    return;
  }

  const navCache = new Map<string, number | null>();

  for (const order of pending) {
    const key = `${order.code}:${order.confirm_date}`;
    if (!navCache.has(key)) {
      navCache.set(key, await fetchFundNavScaled(order.code, order.confirm_date));
    }

    const navScaled = navCache.get(key);
    if (!navScaled) {
      continue;
    }

    try {
      if (order.side === "buy") {
        settleFundBuy(order, navScaled);
      } else {
        settleFundSell(order, navScaled);
      }
    } catch {
      // 技术异常保持 pending，下次重试
    }
  }
}

function failFundOrderInTx(order: FundOrderRow, reason: string): void {
  const nowIso = new Date().toISOString();
  execute(
    `UPDATE sim_fund_orders
     SET status = 'failed', message = ?, updated_at = ?
     WHERE id = ? AND status = 'pending'`,
    [reason, nowIso, order.id]
  );

  // 买单失败退回冻结现金
  if (order.side === "buy" && order.amount_cents && order.amount_cents > 0) {
    execute(
      "UPDATE sim_accounts SET cash_cents = cash_cents + ?, updated_at = ? WHERE kind = 'fund'",
      [order.amount_cents, nowIso]
    );
  }
}

function settleFundBuy(order: FundOrderRow, navScaled: number): void {
  const amountCents = order.amount_cents;
  if (!amountCents || amountCents <= 0) {
    transaction(() => failFundOrderInTx(order, "买单缺少有效申购金额"));
    return;
  }

  transaction(() => {
    const current = selectOne<FundOrderRow>(
      "SELECT * FROM sim_fund_orders WHERE id = ? AND status = 'pending'",
      [order.id]
    );
    if (!current || current.amount_cents !== amountCents) {
      return;
    }

    const calc = calcPurchase(amountCents, navScaled, FUND_PURCHASE_RATE);
    const nowIso = new Date().toISOString();

    execute(
      `UPDATE sim_fund_orders
       SET status = 'confirmed', deal_nav_scaled = ?, deal_shares_scaled = ?,
           deal_amount_cents = ?, fee_cents = ?, message = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
      [
        navScaled,
        calc.sharesScaled,
        calc.netAmountCents,
        calc.feeCents,
        `申购确认：${formatScaled(calc.sharesScaled, SHARE_SCALE, 2)} 份，费用 ${centsToYuan(calc.feeCents).toFixed(2)} 元`,
        nowIso,
        order.id,
      ]
    );

    // 买入批次成本记录原始申购金额（含申购费），与 fund-plan settleBuyOrder 一致
    execute(
      `INSERT INTO sim_fund_lots
        (code, shares_scaled, cost_cents, confirm_date, order_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        order.code,
        calc.sharesScaled,
        amountCents,
        order.confirm_date,
        order.id,
        nowIso,
      ]
    );

    execute(
      `INSERT INTO sim_fund_holdings
        (code, name, total_shares_scaled, total_cost_cents, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET
         name = excluded.name,
         total_shares_scaled = sim_fund_holdings.total_shares_scaled + excluded.total_shares_scaled,
         total_cost_cents = sim_fund_holdings.total_cost_cents + excluded.total_cost_cents,
         updated_at = excluded.updated_at`,
      [
        order.code,
        order.name,
        calc.sharesScaled,
        amountCents,
        nowIso,
      ]
    );
  });
}

function settleFundSell(order: FundOrderRow, navScaled: number): void {
  const sharesScaled = order.shares_scaled;
  if (!sharesScaled || sharesScaled <= 0) {
    transaction(() => failFundOrderInTx(order, "卖单缺少有效赎回份额"));
    return;
  }

  transaction(() => {
    const current = selectOne<FundOrderRow>(
      "SELECT * FROM sim_fund_orders WHERE id = ? AND status = 'pending'",
      [order.id]
    );
    if (!current) {
      return;
    }

    const holding = selectOne<FundHoldingRow>(
      "SELECT * FROM sim_fund_holdings WHERE code = ?",
      [order.code]
    );
    if (!holding) {
      failFundOrderInTx(order, "没有可赎回的持仓");
      return;
    }

    const lots = selectAll<FundLotRow>(
      `SELECT id, code, shares_scaled, cost_cents, confirm_date
       FROM sim_fund_lots
       WHERE code = ? AND confirm_date <= ?
       ORDER BY confirm_date ASC, id ASC`,
      [order.code, order.confirm_date]
    );

    const totalLotShares = lots.reduce((sum, lot) => sum + lot.shares_scaled, 0);
    if (totalLotShares < sharesScaled) {
      failFundOrderInTx(order, "可用份额不足，赎回失败");
      return;
    }

    const calc = calcRedeem(
      lots,
      sharesScaled,
      navScaled,
      order.confirm_date,
      DEFAULT_REDEEM_TIERS
    );
    const nowIso = new Date().toISOString();
    const usedByLot = new Map(
      calc.lotResults.map((item) => [item.lotId, item])
    );

    for (const lot of lots) {
      const used = usedByLot.get(lot.id);
      if (!used) {
        continue;
      }
      const remainingShares = lot.shares_scaled - used.consumedSharesScaled;
      const remainingCost = lot.cost_cents - used.costCents;
      if (remainingShares <= 0) {
        execute("DELETE FROM sim_fund_lots WHERE id = ?", [lot.id]);
      } else {
        execute(
          "UPDATE sim_fund_lots SET shares_scaled = ?, cost_cents = ? WHERE id = ?",
          [remainingShares, remainingCost, lot.id]
        );
      }
    }

    const remainingShares = holding.total_shares_scaled - sharesScaled;
    const remainingCost = holding.total_cost_cents - calc.totalCostCents;

    if (remainingShares <= 0) {
      execute("DELETE FROM sim_fund_holdings WHERE code = ?", [order.code]);
    } else {
      execute(
        `UPDATE sim_fund_holdings
         SET total_shares_scaled = ?, total_cost_cents = ?, updated_at = ?
         WHERE code = ?`,
        [remainingShares, remainingCost, nowIso, order.code]
      );
    }

    execute(
      "UPDATE sim_accounts SET cash_cents = cash_cents + ?, updated_at = ? WHERE kind = 'fund'",
      [calc.totalNetCents, nowIso]
    );

    execute(
      `UPDATE sim_fund_orders
       SET status = 'confirmed', deal_nav_scaled = ?, deal_shares_scaled = ?,
           deal_amount_cents = ?, fee_cents = ?, message = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
      [
        navScaled,
        sharesScaled,
        calc.totalGrossCents,
        calc.totalFeeCents,
        `赎回确认：到账 ${centsToYuan(calc.totalNetCents).toFixed(2)} 元，赎回费 ${centsToYuan(calc.totalFeeCents).toFixed(2)} 元，已实现盈亏 ${centsToYuan(calc.realizedPnlCents).toFixed(2)} 元`,
        nowIso,
        order.id,
      ]
    );
  });
}

// ================================ 查询与账户 ================================

async function getStockPositions(
  prefix = "sim_"
): Promise<SimTradePosition[]> {
  const rows = selectAll<StockPositionRow>(
    `SELECT code, name, shares, cost_amount_cents
     FROM ${prefix}stock_positions
     WHERE shares > 0
     ORDER BY code ASC`
  );
  if (rows.length === 0) {
    return [];
  }
  const pendingSellRows = selectAll<{ code: string; total: number }>(
    `SELECT code, COALESCE(SUM(shares), 0) AS total
     FROM ${prefix}stock_orders
     WHERE side = 'sell' AND status = 'pending'
     GROUP BY code`
  );
  const pendingSellMap = new Map(
    pendingSellRows.map((row) => [row.code, Number(row.total)])
  );
  const quotes = await getQuotesForCodes(rows.map((row) => row.code));

  return rows.map((row) => {
    const quote = quotes[row.code];
    const costAmount = centsToYuan(row.cost_amount_cents);
    const costPrice = row.shares > 0 ? costAmount / row.shares : 0;
    const marketPrice =
      quote && Number.isFinite(quote.now) && quote.now > 0
        ? quote.now
        : costPrice;
    const marketValue = row.shares * marketPrice;
    const pendingSell = pendingSellMap.get(row.code) ?? 0;

    return {
      code: row.code,
      name: row.name || quote?.name || row.code,
      quantity: row.shares,
      availableQuantity: Math.max(0, row.shares - pendingSell),
      costPrice,
      marketPrice,
      marketValue,
      profit: marketValue - costAmount,
    };
  });
}

async function getFundPositions(
  prefix = "sim_"
): Promise<SimTradePosition[]> {
  const rows = selectAll<FundHoldingRow>(
    `SELECT code, name, total_shares_scaled, total_cost_cents
     FROM ${prefix}fund_holdings
     WHERE total_shares_scaled > 0
     ORDER BY code ASC`
  );
  if (rows.length === 0) {
    return [];
  }

  const pendingSellRows = selectAll<{ code: string; total: number }>(
    `SELECT code, COALESCE(SUM(shares_scaled), 0) AS total
     FROM ${prefix}fund_orders
     WHERE side = 'sell' AND status = 'pending'
     GROUP BY code`
  );
  const pendingSellMap = new Map(
    pendingSellRows.map((row) => [row.code, Number(row.total)])
  );
  const quotes = await getQuotesForCodes(rows.map((row) => row.code));

  return rows.map((row) => {
    const quote = quotes[row.code];
    const quantity = scaledToNumber(row.total_shares_scaled, SHARE_SCALE);
    const costAmount = centsToYuan(row.total_cost_cents);
    const costPrice = quantity > 0 ? costAmount / quantity : 0;
    const marketPrice =
      quote && Number.isFinite(quote.now) && quote.now > 0
        ? quote.now
        : costPrice;
    const marketValue = quantity * marketPrice;
    const pendingSell = pendingSellMap.get(row.code) ?? 0;
    const availableQuantity = scaledToNumber(
      Math.max(0, row.total_shares_scaled - pendingSell),
      SHARE_SCALE
    );

    return {
      code: row.code,
      name: row.name || quote?.name || row.code,
      quantity,
      availableQuantity,
      costPrice,
      marketPrice,
      marketValue,
      profit: marketValue - costAmount,
    };
  });
}

function listStockOrders(prefix = "sim_"): SimTradeOrder[] {
  return selectAll<StockOrderRow>(
    `SELECT * FROM ${prefix}stock_orders ORDER BY id DESC LIMIT 500`
  ).map(serializeStockOrder);
}

function listFundOrders(prefix = "sim_"): SimTradeOrder[] {
  return selectAll<FundOrderRow>(
    `SELECT * FROM ${prefix}fund_orders ORDER BY id DESC LIMIT 500`
  ).map(serializeFundOrder);
}

export async function getSimOrders(
  marketInput: unknown,
  modeInput: unknown = "sim"
): Promise<SimTradeOrder[]> {
  const market = normalizeMarket(marketInput);
  const mode = normalizeDataMode(modeInput);
  const prefix = tablePrefix(mode);

  if (market === "fund" && mode === "sim") {
    await settlePendingFundOrders().catch(() => undefined);
  }
  if (market === "stock" && mode === "sim") {
    await settlePendingStockOrders().catch(() => undefined);
  }
  return market === "fund"
    ? listFundOrders(prefix)
    : listStockOrders(prefix);
}

export async function deleteTradingPosition(
  marketInput: unknown,
  codeInput: unknown,
  modeInput: unknown = "sim"
): Promise<{ code: string; deleted: boolean }> {
  const market = normalizeMarket(marketInput);
  const mode = normalizeDataMode(modeInput);
  const prefix = tablePrefix(mode);
  const code = String(codeInput ?? "").trim().toUpperCase();
  if (!code) {
    throw new StockInputError("缺少要删除的持仓代码");
  }
  const nowIso = new Date().toISOString();

  return transaction(() => {
    if (market === "stock") {
      const position = selectOne<StockPositionRow>(
        `SELECT * FROM ${prefix}stock_positions WHERE code = ?`,
        [code]
      );
      if (!position) {
        throw new StockInputError("未找到对应的股票持仓");
      }
      execute(`DELETE FROM ${prefix}stock_positions WHERE code = ?`, [code]);
      if (mode === "real") {
        // 真实持仓来自导入订单，删除持仓时同步移除对应订单与图表标记，之后可重新导入
        execute(`DELETE FROM ${prefix}stock_orders WHERE code = ?`, [code]);
      }
      const account = getAccountRow("stock", prefix);
      if (account) {
        if (mode === "real") {
          // 真实持仓成本已计入初始本金，删除持仓时同步扣减，避免总收益被错误拉低
          execute(
            `UPDATE ${prefix}accounts SET initial_cents = ?, updated_at = ? WHERE kind = 'stock'`,
            [Math.max(0, account.initial_cents - position.cost_amount_cents), nowIso]
          );
        } else {
          // 模拟盘删除持仓按持仓成本退回可用资金
          execute(
            `UPDATE ${prefix}accounts SET cash_cents = cash_cents + ?, updated_at = ? WHERE kind = 'stock'`,
            [position.cost_amount_cents, nowIso]
          );
        }
      }
      return { code, deleted: true };
    }

    const holding = selectOne<FundHoldingRow>(
      `SELECT * FROM ${prefix}fund_holdings WHERE code = ?`,
      [code]
    );
    if (!holding) {
      throw new StockInputError("未找到对应的基金持仓");
    }
    execute(`DELETE FROM ${prefix}fund_holdings WHERE code = ?`, [code]);
    execute(`DELETE FROM ${prefix}fund_lots WHERE code = ?`, [code]);
    if (mode === "real") {
      // 真实持仓来自导入订单，删除持仓时同步移除对应订单与图表标记，之后可重新导入
      execute(`DELETE FROM ${prefix}fund_orders WHERE code = ?`, [code]);
    }
    const account = getAccountRow("fund", prefix);
    if (account) {
      if (mode === "real") {
        execute(
          `UPDATE ${prefix}accounts SET initial_cents = ?, updated_at = ? WHERE kind = 'fund'`,
          [Math.max(0, account.initial_cents - holding.total_cost_cents), nowIso]
        );
      } else {
        execute(
          `UPDATE ${prefix}accounts SET cash_cents = cash_cents + ?, updated_at = ? WHERE kind = 'fund'`,
          [holding.total_cost_cents, nowIso]
        );
      }
    }
    return { code, deleted: true };
  });
}

export async function getSimAccount(
  marketInput: unknown,
  modeInput: unknown = "sim"
) {
  const market = normalizeMarket(marketInput);
  const mode = normalizeDataMode(modeInput);
  const prefix = tablePrefix(mode);

  if (market === "fund" && mode === "sim") {
    await settlePendingFundOrders().catch(() => undefined);
  }
  if (market === "stock" && mode === "sim") {
    await settlePendingStockOrders().catch(() => undefined);
  }

  const account = getAccountRow(market, prefix);
  if (!account) {
    if (mode === "real") {
      // 真实交易预留：未接入真实账户时返回空白账户，与模拟账户数据隔离
      return {
        account: {
          mode: "real" as const,
          market,
          connected: false,
          availableCash: 0,
          frozenCash: 0,
          marketValue: 0,
          totalAssets: 0,
          initialCapital: 0,
          totalProfit: 0,
          positions: [],
        },
        orders: [],
      };
    }
    throw new Error("模拟交易账户不存在");
  }

  const positions =
    market === "stock"
      ? await getStockPositions(prefix)
      : await getFundPositions(prefix);
  const orders =
    market === "stock" ? listStockOrders(prefix) : listFundOrders(prefix);
  const marketValue = positions.reduce((sum, item) => sum + item.marketValue, 0);

  let frozenCash = 0;
  if (market === "fund") {
    const pendingBuy = selectOne<{ total: number | null }>(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM ${prefix}fund_orders
       WHERE side = 'buy' AND status = 'pending'`
    );
    frozenCash = centsToYuan(Number(pendingBuy?.total ?? 0));
  } else if (market === "stock") {
    const pendingBuy = selectOne<{ total: number | null }>(
      `SELECT COALESCE(SUM(total_cents), 0) AS total
       FROM ${prefix}stock_orders
       WHERE side = 'buy' AND status = 'pending'`
    );
    frozenCash = centsToYuan(Number(pendingBuy?.total ?? 0));
  }

  const availableCash = centsToYuan(account.cash_cents);
  const initialCapital = centsToYuan(account.initial_cents);
  const totalAssets = availableCash + marketValue + frozenCash;

  return {
    account: {
      mode,
      market,
      connected: true,
      availableCash,
      frozenCash,
      marketValue,
      totalAssets,
      initialCapital,
      totalProfit: totalAssets - initialCapital,
      positions,
    },
    orders,
  };
}
