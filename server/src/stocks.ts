import { stocks } from "stock-api";
import { fetchFundQuote, fetchFundQuotes, isFundWatchCode } from "./funds";
import { fetchSinaQuotes, fetchTencentQuotes } from "./tencentQuote";

export type KlinePeriod = "day" | "week" | "month";
export type KlineAdjust = "none" | "qfq" | "hfq";

export type OrderBookLevel = {
  price: number | null;
  volume: number | null;
};

export type Quote = {
  code: string;
  name: string;
  now: number;
  low: number;
  high: number;
  percent: number;
  yesterday: number;
  source?: string;
  open?: number | null;
  change?: number | null;
  turnover?: number | null;
  pe?: number | null;
  avgPrice?: number | null;
  volume?: number | null;
  amount?: number | null;
  marketCap?: number | null;
  floatMarketCap?: number | null;
  amplitude?: number | null;
  pb?: number | null;
  volumeRatio?: number | null;
  limitUp?: number | null;
  limitDown?: number | null;
  bids?: OrderBookLevel[];
  asks?: OrderBookLevel[];
  timestamp?: string | null;
  board?: string | null;
  currency?: string | null;
  assetType?: "stock" | "fund";
  fundCode?: string;
  fundType?: string;
  unitNav?: number;
  accumulatedNav?: number;
  navDate?: string;
  moneyFund?: boolean;
  sevenDayYield?: number;
  tenThousandYield?: number;
  iopv?: number;
  latestNav?: number;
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
    throw new StockInputError(
      "请输入股票或基金代码，例如 SH510500、SZ000651、OF000001"
    );
  }

  if (/^OF\d{6}$/.test(value)) {
    return value;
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

type QuoteSourceName = "tencent" | "sina" | "eastmoney" | "auto";

const quoteSourceOrder: QuoteSourceName[] = [
  "tencent",
  "sina",
  "eastmoney",
  "auto",
];
const quoteSourceCooldownMs = 30_000;
const quoteSourceDownUntil = new Map<QuoteSourceName, number>();

function quoteSourceReady(source: QuoteSourceName): boolean {
  return Date.now() >= (quoteSourceDownUntil.get(source) ?? 0);
}

function markQuoteSourceDown(source: QuoteSourceName): void {
  quoteSourceDownUntil.set(source, Date.now() + quoteSourceCooldownMs);
}

function convertProviderQuote(
  stock: Quote | null | undefined,
  code: string,
  source: QuoteSourceName
): Quote | null {
  if (
    !stock ||
    !stock.name ||
    stock.name === "---" ||
    !Number.isFinite(stock.now) ||
    stock.now <= 0
  ) {
    return null;
  }

  return {
    ...stock,
    code,
    name: stock.name,
    now: stock.now,
    low: Number.isFinite(stock.low) ? stock.low : stock.now,
    high: Number.isFinite(stock.high) ? stock.high : stock.now,
    percent: Number.isFinite(stock.percent) ? stock.percent : 0,
    yesterday:
      Number.isFinite(stock.yesterday) && stock.yesterday > 0
        ? stock.yesterday
        : stock.now,
    source,
  };
}

async function fetchStockQuotesByChain(
  codes: string[]
): Promise<Map<string, Quote>> {
  const found = new Map<string, Quote>();
  let missing = [...codes];

  for (const source of quoteSourceOrder) {
    if (missing.length === 0) {
      break;
    }

    if (!quoteSourceReady(source)) {
      continue;
    }

    let gotAny = false;

    try {
      if (source === "tencent") {
        const batch = await fetchTencentQuotes(missing, 5000);

        for (const code of missing) {
          const stock = batch[code];

          if (stock && isValidQuote(stock)) {
            found.set(code, stock);
            gotAny = true;
          }
        }
      } else if (source === "sina") {
        const batch = await fetchSinaQuotes(missing, 5000);

        for (const code of missing) {
          const stock = batch[code];

          if (stock && isValidQuote(stock)) {
            found.set(code, stock);
            gotAny = true;
          }
        }
      } else {
        const provider =
          source === "eastmoney" ? stocks.eastmoney : stocks.auto;
        const list = await withTimeout(provider.getStocks(missing), 8000);

        for (const entry of list) {
          const rawCode = String(entry?.code ?? "").toUpperCase();
          let code = rawCode;

          try {
            code = normalizeStockCode(rawCode);
          } catch {
            // 保留原始代码，按后缀匹配
          }

          if (!missing.includes(code)) {
            const matched = missing.find(
              (candidate) =>
                candidate === code || candidate.endsWith(rawCode)
            );

            if (!matched) {
              continue;
            }

            code = matched;
          }

          const quote = convertProviderQuote(entry, code, source);

          if (quote) {
            found.set(code, quote);
            gotAny = true;
          }
        }
      }
    } catch {
      // 当前数据源不可用，切换下一个
    }

    if (!gotAny) {
      markQuoteSourceDown(source);
    }

    missing = codes.filter((code) => !found.has(code));
  }

  return found;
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
  if (isFundWatchCode(code)) {
    return fetchFundQuote(code);
  }

  const found = await fetchStockQuotesByChain([code]);
  const stock = found.get(code);

  if (!stock || !isValidQuote(stock)) {
    throw new StockUpstreamError("所有行情数据源均不可用，请稍后重试");
  }

  return stock;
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

  const fundCodes = codes.filter((code) => isFundWatchCode(code));
  const stockCodes = codes.filter((code) => !isFundWatchCode(code));
  const found =
    stockCodes.length > 0
      ? await fetchStockQuotesByChain(stockCodes)
      : new Map<string, Quote>();
  const result: Record<string, QuoteResult> = {};

  for (const code of stockCodes) {
    const quote = found.get(code) ?? null;
    result[code] = quote
      ? { quote, error: null }
      : {
          quote: null,
          error: "所有行情数据源均不可用",
        };
  }

  if (fundCodes.length > 0) {
    const fundResults = await fetchFundQuotes(fundCodes);

    for (const code of fundCodes) {
      result[code] = fundResults[code] ?? {
        quote: null,
        error: "未找到该基金的净值数据",
      };
    }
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

async function fetchTencentAdjustedKlines(
  code: string,
  period: KlinePeriod,
  adjust: Exclude<KlineAdjust, "none">,
  count: number
): Promise<KlineRow[]> {
  const apiCode = code.toLowerCase();
  const param = `${apiCode},${period},,,${count},${adjust}`;
  const hosts = [
    `https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=${param}`,
    `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get?param=${param}`,
  ];
  let payload: { data?: Record<string, Record<string, unknown>> } | null = null;
  let lastError: unknown = null;

  for (const url of hosts) {
    try {
      const response = await fetch(url, {
        headers: {
          Referer: "https://gu.qq.com/",
          "User-Agent":
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
        },
        signal: AbortSignal.timeout(12000),
      });

      if (!response.ok) {
        lastError = new StockUpstreamError(
          `K 线数据源返回异常（HTTP ${response.status}）`
        );
        continue;
      }

      const text = await response.text();

      if (text.trimStart().startsWith("<")) {
        lastError = new StockUpstreamError("K 线数据源被上游防火墙拦截");
        continue;
      }

      const parsed = JSON.parse(text) as {
        data?: Record<string, Record<string, unknown>>;
      };

      if (parsed.data?.[apiCode]) {
        payload = parsed;
        break;
      }
    } catch (error) {
      lastError = error;
    }
  }

  if (!payload) {
    throw lastError instanceof Error
      ? lastError
      : new StockUpstreamError("K 线数据源暂时不可用");
  }

  const node = payload.data?.[apiCode];
  const candidateKeys = [
    `${adjust}${period}`,
    `${adjust}_${period}`,
    period,
  ];
  let rows: unknown[] = [];

  for (const key of candidateKeys) {
    const value = node?.[key];

    if (Array.isArray(value) && value.length > 0) {
      rows = value;
      break;
    }
  }

  return rows
    .map((entry) => {
      if (!Array.isArray(entry)) {
        return null;
      }

      const [date, open, close, high, low, volume] = entry as unknown[];
      const row: KlineRow = {
        date: String(date ?? ""),
        open: Number(open),
        close: Number(close),
        high: Number(high),
        low: Number(low),
        source: "tencent",
      };

      if (volume !== undefined && volume !== null) {
        row.volume = Number(volume);
      }

      return row;
    })
    .filter((row): row is KlineRow => {
      if (!row || !row.date) {
        return false;
      }

      return [row.open, row.close, row.high, row.low].every((value) =>
        Number.isFinite(value)
      );
    });
}

export async function fetchKlines(
  code: string,
  query: KlineQuery
): Promise<KlineRow[]> {
  let rows: KlineRow[] = [];

  const count =
    query.count !== undefined && Number.isFinite(query.count)
      ? Math.min(8000, Math.max(10, Math.floor(query.count)))
      : computeCount(query.period, query.from);

  try {
    if (query.adjust !== "none") {
      // stock-api 的腾讯复权接口域名可能被 WAF 拦截，优先走可用的腾讯复权行情域名
      try {
        rows = await withTimeout(
          fetchTencentAdjustedKlines(code, query.period, query.adjust, count)
        );
      } catch {
        rows = [];
      }
    }

    if (rows.length === 0) {
      rows = await withTimeout(
        stocks.auto.getKlines(code, {
          period: query.period,
          adjust: query.adjust,
          count,
        })
      );
    }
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
