import { getRawDatabase, query } from "./db";
import { fetchQuotesFast, type Quote, type QuoteResult } from "./stocks";

export type CachedQuoteEntry = {
  quote: Quote;
  updatedAt: string;
};

type QuoteCacheRow = {
  code: string;
  name: string;
  now: number;
  low: number;
  high: number;
  percent: number;
  yesterday: number;
  source: string | null;
  detail: string | null;
  updated_at: string;
};

const detailKeys = [
  "open",
  "change",
  "turnover",
  "pe",
  "avgPrice",
  "volume",
  "amount",
  "marketCap",
  "floatMarketCap",
  "amplitude",
  "pb",
  "volumeRatio",
  "limitUp",
  "limitDown",
  "bids",
  "asks",
  "timestamp",
  "board",
  "currency",
  "assetType",
  "fundCode",
  "fundType",
  "unitNav",
  "accumulatedNav",
  "navDate",
  "moneyFund",
  "sevenDayYield",
  "tenThousandYield",
  "iopv",
  "latestNav",
] as const;

function serializeDetail(quote: Quote): string | null {
  const detail: Record<string, unknown> = {};

  for (const key of detailKeys) {
    const value = quote[key];

    if (value !== undefined && value !== null) {
      detail[key] = value;
    }
  }

  return Object.keys(detail).length > 0 ? JSON.stringify(detail) : null;
}

function parseDetail(detail: string | null): Partial<Quote> {
  if (!detail) {
    return {};
  }

  try {
    const parsed = JSON.parse(detail) as Record<string, unknown>;
    const result: Record<string, unknown> = {};

    for (const key of detailKeys) {
      if (key in parsed) {
        result[key] = parsed[key];
      }
    }

    return result as Partial<Quote>;
  } catch {
    return {};
  }
}

const refreshing = new Map<string, Promise<Record<string, QuoteResult>>>();

export function saveQuotes(quotes: Array<Quote | null | undefined>): string | null {
  const valid = quotes.filter(
    (quote): quote is Quote =>
      Boolean(quote && quote.code && Number.isFinite(quote.now))
  );

  if (valid.length === 0) {
    return null;
  }

  const db = getRawDatabase();
  const statement = db.prepare(
    `INSERT INTO quote_cache (
       code, name, now, low, high, percent, yesterday, source, detail, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(code) DO UPDATE SET
       name = excluded.name,
       now = excluded.now,
       low = excluded.low,
       high = excluded.high,
       percent = excluded.percent,
       yesterday = excluded.yesterday,
       source = excluded.source,
       detail = excluded.detail,
       updated_at = excluded.updated_at`
  );
  const updatedAt = new Date().toISOString();

  db.exec("BEGIN");
  try {
    for (const quote of valid) {
      statement.run(
        quote.code,
        quote.name,
        quote.now,
        quote.low,
        quote.high,
        quote.percent,
        quote.yesterday,
        quote.source ?? null,
        serializeDetail(quote),
        updatedAt
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return updatedAt;
}

export async function getCachedQuotes(
  codes: string[]
): Promise<Record<string, CachedQuoteEntry>> {
  if (codes.length === 0) {
    return {};
  }

  const placeholders = codes.map((_code, index) => `$${index + 1}`).join(", ");
  const { rows } = await query<QuoteCacheRow>(
    `SELECT code, name, now, low, high, percent, yesterday, source, detail, updated_at
     FROM quote_cache
     WHERE code IN (${placeholders})`,
    codes
  );
  const result: Record<string, CachedQuoteEntry> = {};

  for (const row of rows) {
    result[row.code] = {
      quote: {
        code: row.code,
        name: row.name,
        now: row.now,
        low: row.low,
        high: row.high,
        percent: row.percent,
        yesterday: row.yesterday,
        ...(row.source ? { source: row.source } : {}),
        ...parseDetail(row.detail),
      },
      updatedAt: row.updated_at,
    };
  }

  return result;
}

export function refreshQuotesAndCache(
  codes: string[]
): Promise<Record<string, QuoteResult>> {
  const unique = [...new Set(codes)].sort();
  const key = unique.join(",");
  const existing = refreshing.get(key);

  if (existing) {
    return existing;
  }

  const task = fetchQuotesFast(unique)
    .then((result) => {
      saveQuotes(
        Object.values(result).map((entry) => entry.quote ?? undefined)
      );
      return result;
    })
    .finally(() => {
      refreshing.delete(key);
    });
  refreshing.set(key, task);
  return task;
}
