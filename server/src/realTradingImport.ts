import {
  extractFundOrdersFromScreenshot,
  extractOrdersFromScreenshotUnified,
  extractTradeOrdersFromScreenshot,
  type ExtractedFundOrder,
  type ExtractedTradeOrder,
} from "./ai";
import { getRawDatabase } from "./db";
import {
  fetchFundRecentNav,
  fundWatchCode,
  getFundDirectoryMap,
} from "./funds";
import { realtimeHub } from "./realtime";
import {
  calcPurchase,
  resolveConfirmDate,
  toBeijingParts,
} from "./simTrading";
import {
  fetchQuotesFast,
  normalizeStockCode,
  StockInputError,
} from "./stocks";

const PRICE_SCALE = 10000;

function ensureWatchlistRows(
  db: ReturnType<typeof getRawDatabase>,
  entries: Array<{ code: string; name: string }>
): number {
  const findExisting = db.prepare("SELECT id FROM watchlist_items WHERE code = ?");
  const insertWatch = db.prepare(
    `INSERT INTO watchlist_items (code, name, market, created_at)
     VALUES (?, ?, ?, ?)`
  );
  let added = 0;
  const nowIso = new Date().toISOString();
  const seen = new Set<string>();

  for (const entry of entries) {
    if (!entry.code || seen.has(entry.code)) {
      continue;
    }
    seen.add(entry.code);
    if (findExisting.get(entry.code)) {
      continue;
    }
    insertWatch.run(
      entry.code,
      entry.name || entry.code,
      entry.code.slice(0, 2),
      nowIso
    );
    added += 1;
  }

  return added;
}

export type RealImportResult = {
  imported: number;
  skipped: number;
  warnings: string[];
  addedWatchlist: number;
  orders: Array<{
    id: number;
    code: string;
    name: string;
    price: number;
    quantity: number;
    time: string;
  }>;
};

type DbOrderRow = {
  id: number;
  code: string;
  name: string;
  price_scaled: number;
  shares: number;
  created_at: string;
};

function beijingDateString(date: Date): string {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function parseScreenshotTime(raw: string | null, now: Date): string {
  const fallback = now.toISOString();
  if (!raw) {
    return fallback;
  }

  let text = raw
    .trim()
    .replace(/年|月/g, "-")
    .replace(/日/g, " ")
    .replace(/\//g, "-")
    .replace(/：/g, ":")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) {
    return fallback;
  }

  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(text)) {
    text = `${beijingDateString(now)} ${text}`;
  }

  const dateTimeMatch = text.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (!dateTimeMatch) {
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
  }

  const [, year, month, day, hour = "15", minute = "0", second = "0"] =
    dateTimeMatch;
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}T${hour.padStart(2, "0")}:${minute}:${second}+08:00`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

function normalizeScreenshotCode(raw: string): string {
  let value = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");

  // 支持 600519.SH / 01810.HK / 00700.HK 这类带后缀格式
  const suffixMatch = value.match(/^(\d{4,6})\.(SH|SZ|HK)$/);
  if (suffixMatch) {
    value = `${suffixMatch[2]}${suffixMatch[1]}`;
  } else if (/^\d{4,5}$/.test(value)) {
    // 港股常见 4~5 位数字代码，统一补足 5 位并加 HK 前缀
    value = `HK${value.padStart(5, "0")}`;
  }

  return normalizeStockCode(value);
}

export type RealStockImportPreviewOrder = {
  code: string;
  name: string;
  price: number;
  quantity: number;
  time: string;
  amount: number;
  duplicate: boolean;
};

export type RealStockImportPreview = {
  warnings: string[];
  skipped: number;
  orders: RealStockImportPreviewOrder[];
};

export type RealStockConfirmOrder = {
  code: string;
  name: string;
  price: number;
  quantity: number;
  time: string;
};

type PreparedStockEntry = {
  code: string;
  name: string;
  priceScaled: number;
  shares: number;
  createdAt: string;
};

async function prepareStockEntries(
  extracted: ExtractedTradeOrder[],
  now: Date,
  warnings: string[]
): Promise<{
  normalized: PreparedStockEntry[];
  quoteNames: Map<string, string>;
  skipped: number;
}> {
  const normalized: PreparedStockEntry[] = [];
  let skipped = 0;

  for (const entry of extracted) {
    const rawCode = entry.code || "";
    const rawQuantity = Number(entry.quantity);
    const price = Number(entry.price);
    if (!Number.isFinite(price) || price <= 0) {
      warnings.push(`忽略无效价格记录：${entry.name || rawCode}`);
      skipped += 1;
      continue;
    }
    if (!Number.isFinite(rawQuantity) || rawQuantity <= 0) {
      warnings.push(`忽略无效数量记录：${entry.name || rawCode}`);
      skipped += 1;
      continue;
    }

    let code = "";
    if (rawCode) {
      try {
        code = normalizeScreenshotCode(rawCode);
      } catch {
        warnings.push(`代码无法识别：${rawCode}${entry.name ? `（${entry.name}）` : ""}`);
        skipped += 1;
        continue;
      }
    }

    const priceScaled = Math.max(1, Math.round(price * PRICE_SCALE));
    const shares = Math.max(1, Math.round(rawQuantity));
    normalized.push({
      code,
      name: entry.name || "",
      priceScaled,
      shares,
      createdAt: parseScreenshotTime(entry.time, now),
    });
  }

  // 截图只给名称时，通过行情接口补齐代码；只有代码时补齐名称
  const codesNeedingName = Array.from(
    new Set(normalized.filter((entry) => entry.code && !entry.name).map((entry) => entry.code))
  );
  const quoteNames = new Map<string, string>();
  if (codesNeedingName.length > 0) {
    try {
      const quotes = await fetchQuotesFast(codesNeedingName);
      for (const code of codesNeedingName) {
        const name = quotes[code]?.quote?.name;
        if (name) {
          quoteNames.set(code, name);
        }
      }
    } catch {
      // 行情补齐名称失败时继续使用代码作为名称
    }
  }

  if (normalized.some((entry) => !entry.code)) {
    warnings.push("部分记录缺少股票代码且无法自动补齐，已跳过");
  }

  return { normalized, quoteNames, skipped };
}

export async function previewRealOrdersFromScreenshot(
  imageDataUrl: string
): Promise<RealStockImportPreview> {
  const extracted = await extractTradeOrdersFromScreenshot(imageDataUrl);
  return previewExtractedRealOrders(extracted);
}

export async function previewUnifiedRealImportFromScreenshot(
  imageDataUrl: string,
  purchaseRatePercent = 0
): Promise<
  | ({ market: "stock" } & RealStockImportPreview)
  | ({ market: "fund" } & RealFundImportPreview)
> {
  const extracted = await extractOrdersFromScreenshotUnified(imageDataUrl);
  if (extracted.market === "fund") {
    const preview = await previewExtractedRealFundOrders(
      extracted.orders,
      purchaseRatePercent
    );
    return { market: "fund", ...preview };
  }
  const preview = await previewExtractedRealOrders(extracted.orders);
  return { market: "stock", ...preview };
}

export async function previewExtractedRealOrders(
  extracted: ExtractedTradeOrder[]
): Promise<RealStockImportPreview> {
  if (extracted.length === 0) {
    throw new StockInputError(
      "未能从截图中识别到有效的买入成交记录，请更换更清晰的委托/成交列表截图"
    );
  }

  const now = new Date();
  const warnings: string[] = [];
  const { normalized, quoteNames, skipped } = await prepareStockEntries(
    extracted,
    now,
    warnings
  );
  const db = getRawDatabase();
  const findDuplicate = db.prepare(
    `SELECT id FROM real_stock_orders
     WHERE code = ? AND side = 'buy' AND price_scaled = ? AND shares = ? AND substr(created_at, 1, 16) = substr(?, 1, 16)
     LIMIT 1`
  );

  const orders: RealStockImportPreviewOrder[] = normalized
    .filter((entry) => entry.code)
    .map((entry) => {
      const name = entry.name || quoteNames.get(entry.code) || entry.code;
      const amountCents = Number(
        (BigInt(entry.priceScaled) * BigInt(entry.shares) + 50n) / 100n
      );
      return {
        code: entry.code,
        name,
        price: entry.priceScaled / PRICE_SCALE,
        quantity: entry.shares,
        time: entry.createdAt,
        amount: amountCents / 100,
        duplicate: Boolean(
          findDuplicate.get(
            entry.code,
            entry.priceScaled,
            entry.shares,
            entry.createdAt
          )
        ),
      };
    });

  if (orders.length === 0) {
    throw new StockInputError(
      warnings[warnings.length - 1] ||
        "未能从截图中识别到有效的买入成交记录，请更换更清晰的委托/成交列表截图"
    );
  }

  return { warnings, skipped, orders };
}

export async function previewRealStockRows(
  rows: RealStockConfirmOrder[]
): Promise<RealStockImportPreview> {
  const extracted: ExtractedTradeOrder[] = rows.map((row) => ({
    code: String(row.code || ""),
    name: String(row.name || ""),
    price: Number(row.price),
    quantity: Number(row.quantity),
    time: row.time ? String(row.time) : null,
  }));
  return previewExtractedRealOrders(extracted);
}

export async function confirmRealStockOrders(
  orders: RealStockConfirmOrder[]
): Promise<RealImportResult> {
  if (!Array.isArray(orders) || orders.length === 0) {
    throw new StockInputError("请先识别并确认有效的股票订单预览");
  }
  const extracted: ExtractedTradeOrder[] = orders.map((order) => ({
    code: String(order.code || ""),
    name: String(order.name || ""),
    price: Number(order.price),
    quantity: Number(order.quantity),
    time: order.time ? String(order.time) : null,
  }));
  return importExtractedRealOrders(extracted);
}

export async function importRealOrdersFromScreenshot(
  imageDataUrl: string
): Promise<RealImportResult> {
  const extracted = await extractTradeOrdersFromScreenshot(imageDataUrl);
  return importExtractedRealOrders(extracted);
}

export async function importExtractedRealOrders(
  extracted: ExtractedTradeOrder[]
): Promise<RealImportResult> {
  if (extracted.length === 0) {
    throw new StockInputError(
      "未能从截图中识别到有效的买入成交记录，请更换更清晰的委托/成交列表截图"
    );
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const warnings: string[] = [];
  const { normalized, quoteNames, skipped: invalidSkipped } = await prepareStockEntries(
    extracted,
    now,
    warnings
  );

  const db = getRawDatabase();
  const importedIds: number[] = [];
  let skipped = invalidSkipped;
  let importedCostCents = 0;

  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT OR IGNORE INTO real_accounts (kind, cash_cents, initial_cents, updated_at)
       VALUES ('stock', 0, 0, ?)`
    ).run(nowIso);

    const findDuplicate = db.prepare(
      `SELECT id FROM real_stock_orders
       WHERE code = ? AND side = 'buy' AND price_scaled = ? AND shares = ? AND substr(created_at, 1, 16) = substr(?, 1, 16)
       LIMIT 1`
    );
    const insertOrder = db.prepare(
      `INSERT INTO real_stock_orders
        (code, name, side, price_scaled, shares, amount_cents, commission_cents, total_cents,
         status, message, deal_price_scaled, created_at, updated_at)
       VALUES (?, ?, 'buy', ?, ?, ?, 0, ?, 'filled', '截图识别导入（已确认锁定）', ?, ?, ?)`
    );
    const findPosition = db.prepare(
      `SELECT shares, cost_amount_cents FROM real_stock_positions WHERE code = ?`
    );
    const insertPosition = db.prepare(
      `INSERT INTO real_stock_positions (code, name, shares, cost_amount_cents, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    );
    const updatePosition = db.prepare(
      `UPDATE real_stock_positions
       SET name = ?, shares = ?, cost_amount_cents = ?, updated_at = ?
       WHERE code = ?`
    );

    for (const entry of normalized) {
      if (!entry.code) {
        continue;
      }

      const existing = findDuplicate.get(
        entry.code,
        entry.priceScaled,
        entry.shares,
        entry.createdAt
      );
      if (existing) {
        skipped += 1;
        continue;
      }

      const name = entry.name || quoteNames.get(entry.code) || entry.code;
      const amountCents = Number(
        (BigInt(entry.priceScaled) * BigInt(entry.shares) + 50n) / 100n
      );
      const inserted = insertOrder.run(
        entry.code,
        name,
        entry.priceScaled,
        entry.shares,
        amountCents,
        amountCents,
        entry.priceScaled,
        entry.createdAt,
        nowIso
      );
      const orderId = Number(inserted.lastInsertRowid);
      importedIds.push(orderId);
      importedCostCents += amountCents;

      const position = findPosition.get(entry.code) as
        | { shares: number; cost_amount_cents: number }
        | undefined;
      if (position) {
        updatePosition.run(
          name,
          position.shares + entry.shares,
          position.cost_amount_cents + amountCents,
          nowIso,
          entry.code
        );
      } else {
        insertPosition.run(entry.code, name, entry.shares, amountCents, nowIso);
      }
    }

    if (importedCostCents > 0) {
      // 真实交易截图导入没有现金流水，初始本金按导入成本累计，总盈亏即持仓浮动盈亏
      db.prepare(
        `UPDATE real_accounts
         SET initial_cents = initial_cents + ?, updated_at = ?
         WHERE kind = 'stock'`
      ).run(importedCostCents, nowIso);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  // 无论本次是否新增订单，都把本次识别到的股票以及已有真实持仓同步进自选，
  // 这样重复上传历史截图也能补齐遗漏的自选，保证自选与持仓数量对齐
  const watchEntries = new Map<string, string>();
  for (const entry of normalized) {
    if (entry.code) {
      watchEntries.set(entry.code, entry.name || quoteNames.get(entry.code) || entry.code);
    }
  }
  const positionRows = db
    .prepare("SELECT code, name FROM real_stock_positions")
    .all() as unknown as Array<{ code: string; name: string }>;
  for (const row of positionRows) {
    watchEntries.set(row.code, row.name);
  }
  const addedWatchlist = ensureWatchlistRows(
    db,
    Array.from(watchEntries, ([code, name]) => ({ code, name }))
  );
  if (addedWatchlist > 0) {
    realtimeHub.notifyWatchlistChanged();
  }

  if (importedIds.length === 0) {
    return { imported: 0, skipped, warnings, addedWatchlist, orders: [] };
  }

  const placeholders = importedIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT id, code, name, price_scaled, shares, created_at
       FROM real_stock_orders WHERE id IN (${placeholders}) ORDER BY id ASC`
    )
    .all(...importedIds) as unknown as DbOrderRow[];

  return {
    imported: rows.length,
    skipped,
    warnings,
    addedWatchlist,
    orders: rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      price: row.price_scaled / PRICE_SCALE,
      quantity: row.shares,
      time: row.created_at,
    })),
  };
}

export type RealFundImportResult = {
  imported: number;
  skipped: number;
  warnings: string[];
  addedWatchlist: number;
  orders: Array<{
    id: number;
    code: string;
    name: string;
    amount: number;
    fee: number;
    nav: number;
    shares: number;
    confirmDate: string;
    time: string;
  }>;
};

type DbFundOrderRow = {
  id: number;
  code: string;
  name: string;
  amount_cents: number | null;
  fee_cents: number | null;
  deal_nav_scaled: number | null;
  deal_shares_scaled: number | null;
  confirm_date: string;
  created_at: string;
};

function normalizeFundNameKey(value: string): string {
  return value
    .replace(/[（）()\s·\-—、,，.。/]/g, "")
    .toUpperCase();
}

function extractFundCodeFromRaw(raw: string): string | null {
  const value = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  const direct = value.match(/^(?:OF)?(\d{6})$/);
  if (direct) {
    return direct[1];
  }
  const loose = value.match(/(\d{6})/);
  return loose ? loose[1] : null;
}

function fundShareClass(name: string): string {
  const raw = name.trim();
  if (!/[A-Za-z]$/.test(raw)) {
    return "";
  }
  const last = raw.slice(-1).toUpperCase();
  const prev = raw.length > 1 ? raw.slice(-2, -1) : "";
  // 排除 ETF/LOF/QDII 等英文后缀结尾，只把 A/C/E 等份额类别视为份额字母
  if (/[A-Za-z]/.test(prev)) {
    return "";
  }
  return /^[A-Z]$/.test(last) ? last : "";
}

function bigramSet(value: string): Set<string> {
  const set = new Set<string>();
  for (let index = 0; index < value.length - 1; index += 1) {
    set.add(value.slice(index, index + 2));
  }
  return set;
}

function diceSimilarity(left: string, right: string): number {
  if (!left || !right) {
    return 0;
  }
  if (left === right) {
    return 1;
  }
  const a = bigramSet(left);
  const b = bigramSet(right);
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let overlap = 0;
  for (const item of a) {
    if (b.has(item)) {
      overlap += 1;
    }
  }
  return (2 * overlap) / (a.size + b.size);
}

async function resolveFundCodes(
  entries: ExtractedFundOrder[],
  warnings: string[]
): Promise<Map<ExtractedFundOrder, string>> {
  const resolved = new Map<ExtractedFundOrder, string>();
  const needsDirectory = entries.filter((entry) => !extractFundCodeFromRaw(entry.code));
  let directoryEntries: Array<[string, { name: string }]> = [];

  if (needsDirectory.length > 0) {
    try {
      const directory = await getFundDirectoryMap();
      directoryEntries = Array.from(directory.entries());
    } catch {
      warnings.push("基金目录获取失败，无法按名称匹配基金代码");
    }
  }

  const exactMap = new Map<string, string>();
  for (const [code, meta] of directoryEntries) {
    const key = normalizeFundNameKey(meta.name || "");
    if (key) {
      exactMap.set(key, code);
    }
  }

  for (const entry of entries) {
    const direct = extractFundCodeFromRaw(entry.code);
    if (direct) {
      resolved.set(entry, direct);
      continue;
    }
    const key = normalizeFundNameKey(entry.name);
    if (!key) {
      continue;
    }
    const exact = exactMap.get(key);
    if (exact) {
      resolved.set(entry, exact);
      continue;
    }
    // 名称存在少量识别差异时做包含匹配，但仅接受唯一命中
    const candidates = directoryEntries.filter(([, meta]) => {
      const dirKey = normalizeFundNameKey(meta.name || "");
      return dirKey.includes(key) || key.includes(dirKey);
    });
    if (candidates.length === 1) {
      resolved.set(entry, candidates[0][0]);
      continue;
    }

    // 平台展示名常与基金官方简称不同（如“企业精选灵活配置混合” vs “混合”），
    // 按份额类别（A/C 等）筛选后做字符二元组相似度匹配，仅接受唯一且明显更接近的结果
    const queryClass = fundShareClass(entry.name);
    const withClass = directoryEntries.filter(
      ([, meta]) => fundShareClass(meta.name || "") === queryClass
    );
    const pool = withClass.length > 0 ? withClass : directoryEntries;
    const scored = pool
      .map(([code, meta]) => ({
        code,
        score: diceSimilarity(key, normalizeFundNameKey(meta.name || "")),
      }))
      .sort((left, right) => right.score - left.score);
    const best = scored[0];
    const second = scored[1];
    if (
      best &&
      best.score >= 0.55 &&
      (!second || best.score - second.score >= 0.03)
    ) {
      resolved.set(entry, best.code);
    } else {
      warnings.push(
        `未能匹配基金代码：${entry.name || entry.code}${best && second && Math.abs(best.score - second.score) < 0.03 ? "（存在多个相近基金）" : ""}`
      );
    }
  }

  return resolved;
}

type PreparedFundOrder = {
  code: string;
  name: string;
  amountCents: number;
  placeDate: string;
  confirmDate: string;
  navScaled: number;
  sharesScaled: number;
  netAmountCents: number;
  feeCents: number;
  ratePercent: number;
  createdAt: string;
};

export type RealFundImportPreviewOrder = {
  code: string;
  name: string;
  amount: number;
  time: string;
  confirmDate: string;
  nav: number;
  ratePercent: number;
  fee: number;
  shares: number;
  duplicate: boolean;
};

export type RealFundImportPreview = {
  warnings: string[];
  skipped: number;
  orders: RealFundImportPreviewOrder[];
};

export type RealFundConfirmOrder = {
  code: string;
  name: string;
  amount: number;
  time: string;
  confirmDate: string;
  nav: number;
  ratePercent: number;
  fee: number;
  shares: number;
};

function clampRatePercent(value: number): number {
  return Number.isFinite(value) ? Math.min(10, Math.max(0, value)) : 0;
}

async function prepareFundOrders(
  extracted: ExtractedFundOrder[],
  purchaseRatePercent = 0
): Promise<{
  prepared: PreparedFundOrder[];
  warnings: string[];
  skipped: number;
}> {
  if (extracted.length === 0) {
    throw new StockInputError(
      "未能从截图中识别到基金买入记录，请更换更清晰的交易记录截图"
    );
  }

  const safeRatePercent = clampRatePercent(purchaseRatePercent);
  // 接口按百分比传入（如 0.15 表示 0.15%），内部费率为万分之（15）
  const purchaseRateBp = Math.round(safeRatePercent * 100);
  const now = new Date();
  const warnings: string[] = [];
  let skipped = 0;

  const candidates: ExtractedFundOrder[] = [];
  for (const entry of extracted) {
    const status = entry.status || "";
    if (/关闭|撤单|撤销|取消|失败|拒绝/.test(status)) {
      skipped += 1;
      warnings.push(`已忽略非正常成交记录：${entry.name || entry.code}（${status}）`);
      continue;
    }
    if (!Number.isFinite(entry.amount) || entry.amount <= 0) {
      skipped += 1;
      warnings.push(`忽略无效金额记录：${entry.name || entry.code}`);
      continue;
    }
    candidates.push(entry);
  }

  if (candidates.length === 0) {
    throw new StockInputError(
      warnings[0] || "截图中没有可导入的基金买入记录（已过滤交易关闭等记录）"
    );
  }

  const codeMap = await resolveFundCodes(candidates, warnings);
  const navCache = new Map<string, Array<{ date: string; nav: number }>>();
  const prepared: PreparedFundOrder[] = [];

  for (const entry of candidates) {
    const fundCode = codeMap.get(entry);
    if (!fundCode) {
      skipped += 1;
      continue;
    }
    const watchCode = fundWatchCode(fundCode);
    const createdAt = parseScreenshotTime(entry.time, now);
    const orderDate = new Date(createdAt);
    const orderParts = toBeijingParts(orderDate);
    let confirmDate = resolveConfirmDate(orderDate);

    let navPoints = navCache.get(fundCode);
    if (!navPoints) {
      try {
        navPoints = await fetchFundRecentNav(fundCode, 160);
        navCache.set(fundCode, navPoints);
      } catch {
        navPoints = [];
      }
    }

    let navPoint: { date: string; nav: number } | undefined = navPoints.find(
      (point) => point.date === confirmDate
    );
    if (!navPoint) {
      // 净值可能因 QDII 确认较晚尚未在确认日公布，顺延到其后最近一个已公布净值日
      const laterPoint = navPoints.find((point) => point.date > confirmDate);
      if (laterPoint) {
        const diffDays = Math.round(
          (Date.parse(`${laterPoint.date}T00:00:00Z`) -
            Date.parse(`${confirmDate}T00:00:00Z`)) /
            86400000
        );
        if (diffDays <= 14) {
          warnings.push(
            `${entry.name || fundCode} 确认日 ${confirmDate} 净值未公布，顺延按 ${laterPoint.date} 净值估算`
          );
          confirmDate = laterPoint.date;
          navPoint = laterPoint;
        }
      }
    }

    if (!navPoint || !Number.isFinite(navPoint.nav) || navPoint.nav <= 0) {
      skipped += 1;
      warnings.push(
        `未获取到 ${entry.name || fundCode} 在 ${confirmDate} 的基金净值，暂无法折算份额`
      );
      continue;
    }

    const amountCents = Math.round(entry.amount * 100);
    if (amountCents <= 0) {
      skipped += 1;
      continue;
    }
    const navScaled = Math.max(1, Math.round(navPoint.nav * 10000));
    // C 类份额通常不收申购费，自动按 0 费率计算；A 类/QDII 等按页面填写费率
    const effectiveRateBp =
      fundShareClass(entry.name || "") === "C" ? 0 : purchaseRateBp;
    const calc = calcPurchase(amountCents, navScaled, effectiveRateBp);

    prepared.push({
      code: watchCode,
      name: entry.name || `${fundCode}基金`,
      amountCents,
      placeDate: orderParts.date,
      confirmDate,
      navScaled,
      sharesScaled: calc.sharesScaled,
      netAmountCents: calc.netAmountCents,
      feeCents: calc.feeCents,
      ratePercent: effectiveRateBp / 100,
      createdAt,
    });
  }

  if (prepared.length === 0) {
    throw new StockInputError(
      warnings[warnings.length - 1] ||
        "未能计算出有效的基金确认份额，请检查截图或净值数据"
    );
  }

  return { prepared, warnings, skipped };
}

export async function previewRealFundOrdersFromScreenshot(
  imageDataUrl: string,
  purchaseRatePercent = 0
): Promise<RealFundImportPreview> {
  const extracted = await extractFundOrdersFromScreenshot(imageDataUrl);
  return previewExtractedRealFundOrders(extracted, purchaseRatePercent);
}

export async function previewExtractedRealFundOrders(
  extracted: ExtractedFundOrder[],
  purchaseRatePercent = 0
): Promise<RealFundImportPreview> {
  const { prepared, warnings, skipped } = await prepareFundOrders(
    extracted,
    purchaseRatePercent
  );
  const db = getRawDatabase();
  const findDuplicate = db.prepare(
    `SELECT id FROM real_fund_orders
     WHERE code = ? AND side = 'buy' AND amount_cents = ? AND substr(created_at, 1, 16) = substr(?, 1, 16)
     LIMIT 1`
  );

  return {
    warnings,
    skipped,
    orders: prepared.map((order) => ({
      code: order.code,
      name: order.name,
      amount: order.amountCents / 100,
      time: order.createdAt,
      confirmDate: order.confirmDate,
      nav: order.navScaled / 10000,
      ratePercent: order.ratePercent,
      fee: order.feeCents / 100,
      shares: order.sharesScaled / 10000,
      duplicate: Boolean(
        findDuplicate.get(order.code, order.amountCents, order.createdAt)
      ),
    })),
  };
}

export async function previewRealFundRows(
  rows: Array<Partial<RealFundConfirmOrder> & { status?: string }>,
  purchaseRatePercent = 0
): Promise<RealFundImportPreview> {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) {
    throw new StockInputError("Excel 中没有可导入的基金记录");
  }

  // 导出的 Excel 通常包含完整确认结果（确认日/净值/费用/份额），直接保留；
  // 只提供基础字段的 Excel 则按截图识别相同的规则重新匹配净值并估算份额。
  const complete = list.every((row) => {
    const code = extractFundCodeFromRaw(String(row.code ?? ""));
    const amount = Number(row.amount);
    const nav = Number(row.nav);
    const fee = Number(row.fee);
    const shares = Number(row.shares);
    const confirmDate = String(row.confirmDate ?? "").trim();
    return (
      Boolean(code) &&
      Number.isFinite(amount) &&
      amount > 0 &&
      Number.isFinite(nav) &&
      nav > 0 &&
      Number.isFinite(fee) &&
      fee >= 0 &&
      Number.isFinite(shares) &&
      shares > 0 &&
      /^\d{4}-\d{2}-\d{2}$/.test(confirmDate)
    );
  });

  if (!complete) {
    const extracted: ExtractedFundOrder[] = list.map((row) => ({
      code: String(row.code ?? ""),
      name: String(row.name ?? ""),
      amount: Number(row.amount),
      time: row.time ? String(row.time) : null,
      status: row.status ? String(row.status) : "买入",
    }));
    return previewExtractedRealFundOrders(extracted, purchaseRatePercent);
  }

  const now = new Date();
  const db = getRawDatabase();
  const findDuplicate = db.prepare(
    `SELECT id FROM real_fund_orders
     WHERE code = ? AND side = 'buy' AND amount_cents = ? AND substr(created_at, 1, 16) = substr(?, 1, 16)
     LIMIT 1`
  );
  const orders: RealFundImportPreviewOrder[] = list.map((row) => {
    const fundCode = extractFundCodeFromRaw(String(row.code ?? "")) as string;
    const code = fundWatchCode(fundCode);
    const name = String(row.name || "").trim() || `${fundCode}基金`;
    const amountCents = Math.round(Number(row.amount) * 100);
    const navScaled = Math.max(1, Math.round(Number(row.nav) * 10000));
    const ratePercent = clampRatePercent(Number(row.ratePercent));
    const feeCents = Math.round(Number(row.fee) * 100);
    const sharesScaled = Math.max(1, Math.round(Number(row.shares) * 10000));
    const createdAt = parseScreenshotTime(
      row.time ? String(row.time) : null,
      now
    );
    const confirmDate = String(row.confirmDate ?? "").trim();
    return {
      code,
      name,
      amount: amountCents / 100,
      time: createdAt,
      confirmDate,
      nav: navScaled / 10000,
      ratePercent,
      fee: feeCents / 100,
      shares: sharesScaled / 10000,
      duplicate: Boolean(
        findDuplicate.get(code, amountCents, createdAt)
      ),
    };
  });

  return { warnings: [], skipped: 0, orders };
}

export async function confirmRealFundOrders(
  orders: RealFundConfirmOrder[]
): Promise<RealFundImportResult> {
  if (!Array.isArray(orders) || orders.length === 0) {
    throw new StockInputError("请先识别并确认有效的基金申购订单预览");
  }

  const now = new Date();
  const warnings: string[] = [];
  let skipped = 0;
  const prepared: PreparedFundOrder[] = [];

  for (const row of orders) {
    const fundCode = extractFundCodeFromRaw(row.code);
    if (!fundCode) {
      skipped += 1;
      warnings.push(`基金代码无效：${row.code || "（空）"}`);
      continue;
    }
    const name = String(row.name || "").trim() || `${fundCode}基金`;
    const amount = Number(row.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      skipped += 1;
      warnings.push(`忽略无效金额记录：${name}`);
      continue;
    }
    const amountCents = Math.round(amount * 100);
    if (amountCents <= 0) {
      skipped += 1;
      warnings.push(`忽略无效金额记录：${name}`);
      continue;
    }

    const nav = Number(row.nav);
    if (!Number.isFinite(nav) || nav <= 0) {
      skipped += 1;
      warnings.push(`确认净值无效：${name}`);
      continue;
    }
    const navScaled = Math.max(1, Math.round(nav * 10000));
    const ratePercent = clampRatePercent(Number(row.ratePercent));
    const rateBp = Math.round(ratePercent * 100);
    const createdAt = parseScreenshotTime(row.time || null, now);
    const orderDate = new Date(createdAt);
    const placeDate = toBeijingParts(orderDate).date;
    let confirmDate = String(row.confirmDate || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(confirmDate)) {
      confirmDate = resolveConfirmDate(orderDate);
    }

    // 预览中手动修正过的申购费/份额以用户确认为准；缺失时按金额、净值、费率重算
    const feeInput = Number(row.fee);
    const sharesInput = Number(row.shares);
    let feeCents: number;
    let sharesScaled: number;
    let netAmountCents: number;
    if (
      Number.isFinite(feeInput) &&
      feeInput >= 0 &&
      Number.isFinite(sharesInput) &&
      sharesInput > 0
    ) {
      feeCents = Math.round(feeInput * 100);
      if (feeCents >= amountCents) {
        skipped += 1;
        warnings.push(`申购费不能大于等于申购金额：${name}`);
        continue;
      }
      sharesScaled = Math.round(sharesInput * 10000);
      if (sharesScaled <= 0) {
        skipped += 1;
        warnings.push(`确认份额必须大于 0：${name}`);
        continue;
      }
      netAmountCents = amountCents - feeCents;
    } else {
      const calc = calcPurchase(amountCents, navScaled, rateBp);
      feeCents = calc.feeCents;
      sharesScaled = calc.sharesScaled;
      netAmountCents = calc.netAmountCents;
    }

    prepared.push({
      code: fundWatchCode(fundCode),
      name,
      amountCents,
      placeDate,
      confirmDate,
      navScaled,
      sharesScaled,
      netAmountCents,
      feeCents,
      ratePercent,
      createdAt,
    });
  }

  if (prepared.length === 0) {
    throw new StockInputError(
      warnings[warnings.length - 1] || "没有可确认的有效基金申购记录"
    );
  }

  return persistPreparedFundOrders(prepared, warnings, skipped);
}

export async function importRealFundOrdersFromScreenshot(
  imageDataUrl: string,
  purchaseRatePercent = 0
): Promise<RealFundImportResult> {
  const extracted = await extractFundOrdersFromScreenshot(imageDataUrl);
  return importExtractedRealFundOrders(extracted, purchaseRatePercent);
}

export async function importExtractedRealFundOrders(
  extracted: ExtractedFundOrder[],
  purchaseRatePercent = 0
): Promise<RealFundImportResult> {
  const { prepared, warnings, skipped } = await prepareFundOrders(
    extracted,
    purchaseRatePercent
  );
  return persistPreparedFundOrders(prepared, warnings, skipped);
}

function persistPreparedFundOrders(
  prepared: PreparedFundOrder[],
  warnings: string[],
  skippedInput: number
): RealFundImportResult {
  const nowIso = new Date().toISOString();
  let skipped = skippedInput;
  const db = getRawDatabase();
  const importedIds: number[] = [];
  let importedCostCents = 0;

  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT OR IGNORE INTO real_accounts (kind, cash_cents, initial_cents, updated_at)
       VALUES ('fund', 0, 0, ?)`
    ).run(nowIso);

    const findDuplicate = db.prepare(
      `SELECT id FROM real_fund_orders
       WHERE code = ? AND side = 'buy' AND amount_cents = ? AND substr(created_at, 1, 16) = substr(?, 1, 16)
       LIMIT 1`
    );
    const insertOrder = db.prepare(
      `INSERT INTO real_fund_orders
        (code, name, side, amount_cents, shares_scaled, place_date, confirm_date, status,
         deal_nav_scaled, deal_shares_scaled, deal_amount_cents, fee_cents, message, created_at, updated_at)
       VALUES (?, ?, 'buy', ?, NULL, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertLot = db.prepare(
      `INSERT INTO real_fund_lots
        (code, shares_scaled, cost_cents, confirm_date, order_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const upsertHolding = db.prepare(
      `INSERT INTO real_fund_holdings
        (code, name, total_shares_scaled, total_cost_cents, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET
         name = excluded.name,
         total_shares_scaled = real_fund_holdings.total_shares_scaled + excluded.total_shares_scaled,
         total_cost_cents = real_fund_holdings.total_cost_cents + excluded.total_cost_cents,
         updated_at = excluded.updated_at`
    );

    for (const order of prepared) {
      const existing = findDuplicate.get(
        order.code,
        order.amountCents,
        order.createdAt
      );
      if (existing) {
        skipped += 1;
        continue;
      }

      const navYuan = (order.navScaled / 10000).toFixed(4);
      const shares = order.sharesScaled / 10000;
      const message =
        `截图识别导入（已确认锁定）：按 ${order.confirmDate} 净值 ${navYuan} 确认，` +
        `申购费率 ${order.ratePercent}%，申购费 ${(order.feeCents / 100).toFixed(2)} 元，` +
        `确认份额 ${shares.toFixed(2)} 份`;
      const inserted = insertOrder.run(
        order.code,
        order.name,
        order.amountCents,
        order.placeDate,
        order.confirmDate,
        order.navScaled,
        order.sharesScaled,
        order.netAmountCents,
        order.feeCents,
        message,
        order.createdAt,
        nowIso
      );
      const orderId = Number(inserted.lastInsertRowid);
      importedIds.push(orderId);
      importedCostCents += order.amountCents;

      insertLot.run(
        order.code,
        order.sharesScaled,
        order.amountCents,
        order.confirmDate,
        orderId,
        nowIso
      );
      upsertHolding.run(
        order.code,
        order.name,
        order.sharesScaled,
        order.amountCents,
        nowIso
      );
    }

    if (importedCostCents > 0) {
      db.prepare(
        `UPDATE real_accounts
         SET initial_cents = initial_cents + ?, updated_at = ?
         WHERE kind = 'fund'`
      ).run(importedCostCents, nowIso);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  // 无论本次是否新增订单，都把本次识别到的基金以及已有真实基金持仓同步进自选，
  // 这样重复上传历史截图也能补齐遗漏的自选，保证自选与持仓数量对齐
  const watchEntries = new Map<string, string>();
  for (const order of prepared) {
    watchEntries.set(order.code, order.name);
  }
  const holdingRows = db
    .prepare("SELECT code, name FROM real_fund_holdings")
    .all() as unknown as Array<{ code: string; name: string }>;
  for (const row of holdingRows) {
    watchEntries.set(row.code, row.name);
  }
  const addedWatchlist = ensureWatchlistRows(
    db,
    Array.from(watchEntries, ([code, name]) => ({ code, name }))
  );
  if (addedWatchlist > 0) {
    realtimeHub.notifyWatchlistChanged();
  }

  if (importedIds.length === 0) {
    return { imported: 0, skipped, warnings, addedWatchlist, orders: [] };
  }

  const placeholders = importedIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT id, code, name, amount_cents, fee_cents, deal_nav_scaled,
              deal_shares_scaled, confirm_date, created_at
       FROM real_fund_orders WHERE id IN (${placeholders}) ORDER BY id ASC`
    )
    .all(...importedIds) as unknown as DbFundOrderRow[];

  return {
    imported: rows.length,
    skipped,
    warnings,
    addedWatchlist,
    orders: rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      amount: (row.amount_cents ?? 0) / 100,
      fee: (row.fee_cents ?? 0) / 100,
      nav: (row.deal_nav_scaled ?? 0) / 10000,
      shares: (row.deal_shares_scaled ?? 0) / 10000,
      confirmDate: row.confirm_date,
      time: row.created_at,
    })),
  };
}
