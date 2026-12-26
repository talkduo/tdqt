import { stocks } from "stock-api";

export type KlinePeriod = "day" | "week" | "month";
export type KlineAdjust = "none" | "qfq" | "hfq";

export type Quote = {
  code: string;
  name: string;
  now: number;
  low: number;
  high: number;
  percent: number;
  yesterday: number;
  source?: string;
};

export type KlineRow = {
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume?: number;
  source?: string;
};

export class StockInputError extends Error {
  statusCode = 400;
}

export class StockUpstreamError extends Error {
  statusCode = 502;
}

const marketPattern = /^(SH|SZ|HK|US)([A-Z0-9.]+)$/;

export function normalizeStockCode(raw: string): string {
  const value = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");

  if (!value) {
    throw new StockInputError("请输入股票代码，例如 SH510500、SZ000651");
  }

  const prefixed = value.match(marketPattern);

  if (prefixed) {
    const [, market, code] = prefixed;

    if ((market === "SH" || market === "SZ") && !/^\d{6}$/.test(code)) {
      throw new StockInputError(`${market} 市场代码应为 6 位数字，例如 ${market}510500`);
    }

    if (market === "HK" && !/^\d{4,5}$/.test(code)) {
      throw new StockInputError("港股代码应为 4 到 5 位数字，例如 HK02020");
    }

    if (market === "US" && !/^[A-Z0-9.]+$/.test(code)) {
      throw new StockInputError("美股代码格式不正确，例如 USDJI");
    }

    return `${market}${code}`;
  }

  if (/^\d{6}$/.test(value)) {
    if (/^[659]/.test(value)) {
      return `SH${value}`;
    }

    if (/^[0123]/.test(value)) {
      return `SZ${value}`;
    }
  }

  throw new StockInputError(
    "股票代码格式不正确，请输入如 SH510500、SZ000651、HK02020、USDJI"
  );
}

async function withTimeout<T>(promise: Promise<T>, ms = 15000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new StockUpstreamError("行情数据源请求超时，请稍后重试"));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function isValidQuote(stock: Quote | undefined): stock is Quote {
  return Boolean(
    stock &&
      stock.source &&
      stock.source !== "base" &&
      stock.name &&
      stock.name !== "---" &&
      Number.isFinite(stock.now)
  );
}

export async function fetchQuote(code: string): Promise<Quote> {
  let stock: Quote | undefined;

  // 优先走腾讯批量行情接口，通常百毫秒级返回；失败再回退到自动数据源
  try {
    const batch = await withTimeout(stocks.tencent.getStocks([code]), 3500);
    stock = (batch || []).find(
      (item) => item.code === code && isValidQuote(item)
    );
  } catch {
    stock = undefined;
  }

  if (!stock) {
    try {
      stock = await withTimeout(stocks.auto.getStock(code), 10000);
    } catch (error) {
      if (error instanceof StockUpstreamError) {
        throw error;
      }

      throw new StockUpstreamError("行情数据源暂时不可用，请稍后重试");
    }
  }

  if (!isValidQuote(stock)) {
    throw new StockInputError("未找到该股票的行情数据，请检查代码是否正确");
  }

  return {
    code: stock.code,
    name: stock.name,
    now: stock.now,
    low: stock.low,
    high: stock.high,
    percent: stock.percent,
    yesterday: stock.yesterday,
    source: stock.source,
  };
}

export type QuoteResult = {
  quote: Quote | null;
  error: string | null;
};

export async function fetchQuotes(
  codes: string[]
): Promise<Record<string, QuoteResult>> {
  const entries = await Promise.all(
    codes.map(async (code) => {
      try {
        return [code, { quote: await fetchQuote(code), error: null }] as const;
      } catch (error) {
        const message = error instanceof Error ? error.message : "行情获取失败";
        return [code, { quote: null, error: message }] as const;
      }
    })
  );

  return Object.fromEntries(entries);
}

export async function fetchQuotesFast(
  codes: string[]
): Promise<Record<string, QuoteResult>> {
  if (codes.length === 0) {
    return {};
  }

  const found = new Map<string, Quote>();

  try {
    const batch = await withTimeout(stocks.tencent.getStocks(codes), 8000);

    for (const stock of batch || []) {
      if (isValidQuote(stock)) {
        found.set(stock.code, {
          code: stock.code,
          name: stock.name,
          now: stock.now,
          low: stock.low,
          high: stock.high,
          percent: stock.percent,
          yesterday: stock.yesterday,
          source: stock.source,
        });
      }
    }
  } catch {
    // 腾讯批量接口失败时回退到自动数据源逐个获取
  }

  const missing = codes.filter((code) => !found.has(code));
  const fallback = missing.length > 0 ? await fetchQuotes(missing) : {};
  const result: Record<string, QuoteResult> = {};

  for (const code of codes) {
    const quote = found.get(code) ?? fallback[code]?.quote ?? null;
    result[code] = quote
      ? { quote, error: null }
      : {
          quote: null,
          error: fallback[code]?.error ?? "未找到该股票的行情数据",
        };
  }

  return result;
}

export type KlineQuery = {
  period: KlinePeriod;
  adjust: KlineAdjust;
  from?: string;
  to?: string;
  count?: number;
};

const dayMs = 24 * 60 * 60 * 1000;

function utcDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function computeCount(period: KlinePeriod, from?: string): number {
  if (!from) {
    if (period === "day") {
      return 180;
    }

    if (period === "week") {
      return 120;
    }

    return 60;
  }

  const today = new Date();
  const days = Math.max(
    1,
    Math.ceil((today.getTime() - utcDate(from).getTime()) / dayMs)
  );

  let count: number;

  if (period === "day") {
    count = Math.ceil(days * 0.75) + 20;
  } else if (period === "week") {
    count = Math.ceil((days / 7) * 1.3) + 10;
  } else {
    count = Math.ceil((days / 30.4) * 1.3) + 6;
  }

  return Math.min(800, Math.max(20, count));
}

export async function fetchKlines(
  code: string,
  query: KlineQuery
): Promise<KlineRow[]> {
  let rows: KlineRow[];

  const count =
    query.count !== undefined && Number.isFinite(query.count)
      ? Math.min(8000, Math.max(10, Math.floor(query.count)))
      : computeCount(query.period, query.from);

  try {
    rows = await withTimeout(
      stocks.auto.getKlines(code, {
        period: query.period,
        adjust: query.adjust,
        count,
      })
    );
  } catch (error) {
    if (error instanceof StockUpstreamError) {
      throw error;
    }

    throw new StockUpstreamError("K 线数据源暂时不可用，请稍后重试");
  }

  const filtered = (rows || []).filter((row) => {
    if (!row || !row.date) {
      return false;
    }

    if (query.from && row.date < query.from) {
      return false;
    }

    if (query.to && row.date > query.to) {
      return false;
    }

    return [row.open, row.high, row.low, row.close].every((value) =>
      Number.isFinite(value)
    );
  });

  filtered.sort((left, right) => left.date.localeCompare(right.date));

  return filtered;
}
