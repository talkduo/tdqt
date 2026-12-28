import type { FastifyInstance } from "fastify";

import { fetchIntraday } from "../intraday";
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
  const snapshot = await getMarketSnapshot();

  const scored = snapshot
    .filter((item) => {
      if (marketFilter && item.market !== marketFilter) return false;
      return true;
    })
    .map((item) => {
      const code = splitStockCode(item.code, item.market).bare;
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
    if (left.item.code.length !== right.item.code.length) {
      return left.item.code.length - right.item.code.length;
    }
    return left.item.code.localeCompare(right.item.code);
  });

  return {
    items: scored.slice(0, limit).map(({ item }) => {
      const split = splitStockCode(item.code, item.market);
      return {
        code: split.full,
        stockCode: split.bare,
        name: item.name,
      market: item.market,
      board: item.board,
      boardLabel: boardLabels[item.board] ?? item.board,
        price: item.price,
        percent: item.percent,
        exchangeTraded: true,
      };
    }),
  };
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
