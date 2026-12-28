import type { FastifyInstance } from "fastify";

import { fetchIntraday } from "../intraday";
import { fetchTencentQuotes } from "../tencentQuote";
import { getMarketSnapshot } from "../screener";
import { getCachedKlines } from "../klines";
import {
  type KlineAdjust,
  type KlinePeriod,
  normalizeStockCode,
  StockInputError,
} from "../stocks";

type KlineQuerystring = {
  period?: string;
  adjust?: string;
  from?: string;
  to?: string;
  full?: string;
};

const periods: KlinePeriod[] = ["day", "week", "month"];
const adjusts: KlineAdjust[] = ["none", "qfq", "hfq"];
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(value: string | undefined, label: string): string | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }

  if (!datePattern.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new StockInputError(`${label}格式不正确，应为 YYYY-MM-DD`);
  }

  return value;
}

const boardLabels: Record<string, string> = {
  main: "主板",
  chinext: "创业板",
  star: "科创板",
};

function splitStockCode(rawCode: string, market: string): { full: string; bare: string } {
  const upper = rawCode.toUpperCase();
  if (/^(SH|SZ)\d{6}$/.test(upper)) {
    return { full: upper, bare: upper.slice(2) };
  }
  const bare = upper.replace(/^(SH|SZ)/, "");
  return { full: `${market}${bare}`, bare };
}

type StockDirectoryItem = {
  code: string;
  bareCode: string;
  name: string;
  market: string;
  board: string;
  boardLabel: string;
  price: number | null;
  percent: number | null;
  exchangeTraded: boolean;
};

const popularHkStocks: StockDirectoryItem[] = [
  { code: "HK01810", bareCode: "01810", name: "小米集团-W", market: "HK", board: "hk", boardLabel: "港股", price: null, percent: null, exchangeTraded: true },
  { code: "HK00700", bareCode: "00700", name: "腾讯控股", market: "HK", board: "hk", boardLabel: "港股", price: null, percent: null, exchangeTraded: true },
  { code: "HK09988", bareCode: "09988", name: "阿里巴巴-W", market: "HK", board: "hk", boardLabel: "港股", price: null, percent: null, exchangeTraded: true },
  { code: "HK03690", bareCode: "03690", name: "美团-W", market: "HK", board: "hk", boardLabel: "港股", price: null, percent: null, exchangeTraded: true },
  { code: "HK09618", bareCode: "09618", name: "京东集团-SW", market: "HK", board: "hk", boardLabel: "港股", price: null, percent: null, exchangeTraded: true },
  { code: "HK01211", bareCode: "01211", name: "比亚迪股份", market: "HK", board: "hk", boardLabel: "港股", price: null, percent: null, exchangeTraded: true },
  { code: "HK00941", bareCode: "00941", name: "中国移动", market: "HK", board: "hk", boardLabel: "港股", price: null, percent: null, exchangeTraded: true },
  { code: "HK02020", bareCode: "02020", name: "安踏体育", market: "HK", board: "hk", boardLabel: "港股", price: null, percent: null, exchangeTraded: true },
];

const hkSearchCache = new Map<
  string,
  { at: number; items: StockDirectoryItem[] }
>();

function shouldSearchHK(keyword: string): boolean {
  const upper = keyword.trim().toUpperCase();
  if (!upper || /^(SH|SZ|OF)/.test(upper)) return false;
  if (upper.startsWith("HK")) return true;
  if (/[\u4e00-\u9fff]/.test(keyword)) return true;
  return /^\d{4,5}$/.test(upper) && upper.startsWith("0");
}

function decodeUnicodeEscapes(text: string): string {
  return text.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );
}

function formatHkName(rawName: string): string {
  const trimmed = rawName.trim();
  const match = trimmed.match(/^(.+?)([a-z]{1,2})$/);
  if (!match) return trimmed;
  return `${match[1]}-${match[2].toUpperCase()}`;
}

async function searchHkStocks(
  rawKeyword: string,
  limit: number
): Promise<StockDirectoryItem[]> {
  const upper = rawKeyword.trim().toUpperCase();
  const isPrefix = upper.startsWith("HK");
  let query = isPrefix ? rawKeyword.trim().slice(2).trim() : rawKeyword.trim();
  const cacheKey = `${rawKeyword.trim().toUpperCase()}|${limit}`;
  const cached = hkSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) {
    return cached.items;
  }

  if (!query) {
    const items = popularHkStocks.slice(0, limit);
    hkSearchCache.set(cacheKey, { at: Date.now(), items });
    return items;
  }

  if (/^\d{1,5}$/.test(query)) {
    query = query.padStart(5, "0");
  }

  let items: StockDirectoryItem[] = [];
  try {
    const response = await fetch(
      `https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(query)}&t=hk`,
      {
        signal: AbortSignal.timeout(3500),
        headers: {
          Referer: "https://gu.qq.com/",
          "User-Agent": "Mozilla/5.0",
        },
      }
    );
    if (response.ok) {
      const text = decodeUnicodeEscapes(await response.text());
      const match = text.match(/v_hint="([^"]*)"/);
      const segments = match ? match[1].split("^").filter(Boolean) : [];
      const seen = new Set<string>();
      const rawEntries: Array<{ code: string; name: string }> = [];
      for (const segment of segments) {
        const parts = segment.split("~");
        if (parts.length < 5) continue;
        if (parts[0].toLowerCase() !== "hk") continue;
        if (parts[4].toUpperCase() !== "GP") continue;
        const code = parts[1].trim().padStart(5, "0");
        const name = parts[2].trim();
        if (!/^\d{5}$/.test(code) || !name || seen.has(code)) continue;
        seen.add(code);
        rawEntries.push({ code, name });
        if (rawEntries.length >= Math.max(limit, 8)) break;
      }

      let quotes: Awaited<ReturnType<typeof fetchTencentQuotes>> = {};
      if (rawEntries.length > 0) {
        try {
          quotes = await fetchTencentQuotes(
            rawEntries.map((entry) => `HK${entry.code}`),
            700
          );
        } catch {
          quotes = {};
        }
      }

      items = rawEntries.slice(0, limit).map((entry) => {
        const fullCode = `HK${entry.code}`;
        const quote = quotes[fullCode];
        return {
          code: fullCode,
          bareCode: entry.code,
          name: quote?.name || formatHkName(entry.name),
          market: "HK",
          board: "hk",
          boardLabel: "港股",
          price: quote?.now ?? null,
          percent: quote?.percent ?? null,
          exchangeTraded: true,
        };
      });
    }
  } catch {
    return [];
  }

  if (items.length === 0 && isPrefix && /^\d{1,5}$/.test(query)) {
    // 代码精确但腾讯联想暂不可用时，至少返回代码本身（通过行情接口补名称）
    try {
      const fullCode = `HK${query}`;
      const quotes = await fetchTencentQuotes([fullCode], 700);
      const quote = quotes[fullCode];
      if (quote?.name) {
        items = [
          {
            code: fullCode,
            bareCode: query,
            name: quote.name,
            market: "HK",
            board: "hk",
            boardLabel: "港股",
            price: quote.now,
            percent: quote.percent,
            exchangeTraded: true,
          },
        ];
      }
    } catch {
      // 忽略补全失败
    }
  }

  hkSearchCache.set(cacheKey, { at: Date.now(), items });
  return items;
}

let stockDirectoryCache:
  | { at: number; items: StockDirectoryItem[] }
  | null = null;
let stockDirectoryInflight: Promise<StockDirectoryItem[]> | null = null;

async function loadStockDirectory(force = false): Promise<StockDirectoryItem[]> {
  if (!force && stockDirectoryCache) {
    return stockDirectoryCache.items;
  }

  if (stockDirectoryInflight) {
    return stockDirectoryInflight;
  }

  stockDirectoryInflight = (async () => {
    const snapshot = await getMarketSnapshot();
    const items: StockDirectoryItem[] = snapshot.map((item) => {
      const split = splitStockCode(item.code, item.market);
      return {
        code: split.full,
        bareCode: split.bare,
        name: item.name,
        market: item.market,
        board: item.board,
        boardLabel: boardLabels[item.board] ?? item.board,
        price: item.price,
        percent: item.percent,
        exchangeTraded: true,
      };
    });
    stockDirectoryCache = { at: Date.now(), items };
    return items;
  })().finally(() => {
    stockDirectoryInflight = null;
  });

  return stockDirectoryInflight;
}

export async function warmStockSearchCache(): Promise<void> {
  try {
    await loadStockDirectory(true);
  } catch {
    // 预热失败不影响服务，首次搜索时重试
  }
}

export async function searchStocksByKeyword(
  rawKeyword: string,
  rawLimit = 20
): Promise<{
  items: Array<{
    code: string;
    stockCode: string;
    name: string;
    market: string;
    board: string;
    boardLabel: string;
    price: number | null;
    percent: number | null;
    exchangeTraded: boolean;
  }>;
}> {
  const keyword = rawKeyword.trim().toUpperCase();
  const limit = Math.min(50, Math.max(1, Math.floor(rawLimit) || 20));
  if (!keyword) return { items: [] };

  const prefixMatch = keyword.match(/^(SH|SZ)(.*)$/);
  const marketFilter = prefixMatch ? prefixMatch[1] : "";
  const codeQuery = prefixMatch ? prefixMatch[2].trim() : keyword;

  let directory: StockDirectoryItem[] = [];
  const hkOnly = keyword.startsWith("HK");
  const needHK = shouldSearchHK(keyword);
  const hkPromise = needHK ? searchHkStocks(keyword, limit).catch(() => []) : Promise.resolve([]);
  if (!hkOnly) {
    if (stockDirectoryCache) {
      directory = stockDirectoryCache.items;
      // 过期后在后台刷新，避免下拉搜索被行情快照刷新阻塞
      if (Date.now() - stockDirectoryCache.at > 10 * 60 * 1000) {
        void loadStockDirectory(true).catch(() => undefined);
      }
    } else {
      directory = await loadStockDirectory(true);
    }
  }

  const scored = directory
    .filter((item) => {
      if (marketFilter && item.market !== marketFilter) return false;
      return true;
    })
    .map((item) => {
      const code = item.bareCode;
      const name = item.name.toUpperCase();
      let score = 0;

      if (codeQuery) {
        if (code === codeQuery) score = 120;
        else if (code.startsWith(codeQuery)) score = 95;
        else if (code.includes(codeQuery)) score = 80;
      }
      if (name === keyword) score = Math.max(score, 115);
      else if (name === codeQuery) score = Math.max(score, 110);
      else if (name.includes(keyword) || (codeQuery && name.includes(codeQuery))) {
        score = Math.max(score, 65);
      }
      return { item, score };
    })
    .filter((entry) => entry.score > 0);

  scored.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    if (left.item.bareCode.length !== right.item.bareCode.length) {
      return left.item.bareCode.length - right.item.bareCode.length;
    }
    return left.item.bareCode.localeCompare(right.item.bareCode);
  });

  const aItems = scored.slice(0, limit).map(({ item }) => ({
    code: item.code,
    stockCode: item.bareCode,
    name: item.name,
    market: item.market,
    board: item.board,
    boardLabel: item.boardLabel,
    price: item.price,
    percent: item.percent,
    exchangeTraded: true,
  }));
  const hkItems = await hkPromise;
  const hkMapped = hkItems.map((item) => ({
    code: item.code,
    stockCode: item.bareCode,
    name: item.name,
    market: item.market,
    board: item.board,
    boardLabel: item.boardLabel,
    price: item.price,
    percent: item.percent,
    exchangeTraded: true,
  }));
  const merged = hkOnly ? [...hkMapped, ...aItems] : [...aItems, ...hkMapped];
  const uniqueItems = new Map<string, (typeof merged)[number]>();
  for (const item of merged) {
    if (!uniqueItems.has(item.code)) uniqueItems.set(item.code, item);
  }

  return { items: Array.from(uniqueItems.values()).slice(0, limit) };
}

export async function stocksRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { q?: string; limit?: string } }>(
    "/api/stocks/search",
    async (request) => {
      const keyword = request.query.q ?? "";
      const rawLimit = Number(request.query.limit ?? 20);
      return searchStocksByKeyword(keyword, Number.isFinite(rawLimit) ? rawLimit : 20);
    }
  );

  app.get<{ Params: { code: string }; Querystring: KlineQuerystring }>(
    "/api/stocks/:code/klines",
    async (request) => {
      const code = normalizeStockCode(request.params.code);
      const query = request.query;

      const period = (query.period || "day") as KlinePeriod;
      if (!periods.includes(period)) {
        throw new StockInputError("K 线周期仅支持 day、week、month");
      }

      const adjust = (query.adjust || "none") as KlineAdjust;
      if (!adjusts.includes(adjust)) {
        throw new StockInputError("复权方式仅支持 none、qfq、hfq");
      }

      const full = query.full === "1" || query.full === "true";
      const from = full ? undefined : parseDate(query.from, "开始日期");
      const to = full ? undefined : parseDate(query.to, "结束日期");

      if (from && to && from > to) {
        throw new StockInputError("开始日期不能晚于结束日期");
      }

      const items = await getCachedKlines(code, { period, adjust, from, to });

      return {
        code,
        period,
        adjust,
        full,
        from: from ?? null,
        to: to ?? null,
        items,
      };
    }
  );

  app.get<{ Params: { code: string }; Querystring: { days?: string } }>(
    "/api/stocks/:code/intraday",
    async (request) => {
      const code = normalizeStockCode(request.params.code);
      const days = request.query.days === "5" ? 5 : 1;
      const result = await fetchIntraday(code, days);

      return {
        code,
        days,
        prevClose: result.prevClose,
        updatedAt: result.updatedAt,
        items: result.items,
      };
    }
  );
}
