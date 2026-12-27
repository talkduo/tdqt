import type { FastifyInstance } from "fastify";

import {
  fetchFundNavHistory,
  normalizeFundCode,
  searchFunds,
} from "../funds";
import { StockInputError } from "../stocks";

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(value: string | undefined, label: string): string | undefined {
  if (!value) {
    return undefined;
  }

  if (!datePattern.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new StockInputError(`${label}格式不正确，应为 YYYY-MM-DD`);
  }

  return value;
}

export async function fundsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { q?: string; limit?: string } }>(
    "/api/funds/search",
    async (request) => {
      const keyword = request.query.q ?? "";
      const limit = Number(request.query.limit ?? 20);
      const items = await searchFunds(
        keyword,
        Number.isFinite(limit) ? limit : 20
      );
      return { items };
    }
  );

  app.get<{
    Params: { code: string };
    Querystring: { from?: string; to?: string };
  }>("/api/funds/:code/nav", async (request) => {
    const code = normalizeFundCode(request.params.code);
    const from = parseDate(request.query.from, "开始日期");
    const to = parseDate(request.query.to, "结束日期");

    if (from && to && from > to) {
      throw new StockInputError("开始日期不能晚于结束日期");
    }

    const history = await fetchFundNavHistory(code, from, to);
    return history;
  });
}
