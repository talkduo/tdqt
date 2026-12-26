import type { FastifyInstance } from "fastify";

import { fetchIntraday } from "../intraday";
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

export async function stocksRoutes(app: FastifyInstance): Promise<void> {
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
