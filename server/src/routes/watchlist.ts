import type { FastifyInstance } from "fastify";

import { query } from "../db";
import { realtimeHub } from "../realtime";
import {
  fetchQuote,
  fetchQuotesFast,
  normalizeStockCode,
  StockInputError,
} from "../stocks";

type WatchRow = {
  id: number;
  code: string;
  name: string;
  market: string;
  created_at: string;
};

type AddBody = {
  code?: unknown;
};

export async function watchlistRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/watchlist", async () => {
    const { rows } = await query<WatchRow>(
      "SELECT id, code, name, market, created_at FROM watchlist_items ORDER BY id ASC"
    );

    const quoteMap = await fetchQuotesFast(rows.map((row) => row.code));

    const items = await Promise.all(
      rows.map(async (row) => {
        const result = quoteMap[row.code];
        let name = row.name;

        if (result?.quote && result.quote.name !== row.name) {
          name = result.quote.name;
          await query("UPDATE watchlist_items SET name = $1 WHERE id = $2", [
            name,
            row.id,
          ]);
        }

        return {
          id: Number(row.id),
          code: row.code,
          name,
          market: row.market,
          createdAt: row.created_at,
          quote: result?.quote ?? null,
          error: result?.error ?? null,
        };
      })
    );

    return { items };
  });

  app.post<{ Body: AddBody }>("/api/watchlist", async (request, reply) => {
    const code = normalizeStockCode(
      typeof request.body?.code === "string" ? request.body.code : ""
    );

    const existing = await query<{ id: number }>(
      "SELECT id FROM watchlist_items WHERE code = $1",
      [code]
    );

    if (existing.rowCount && existing.rowCount > 0) {
      throw new StockInputError("该股票已在自选列表中");
    }

    const quote = await fetchQuote(code);

    const { rows } = await query<WatchRow>(
      `INSERT INTO watchlist_items (code, name, market)
       VALUES ($1, $2, $3)
       RETURNING id, code, name, market, created_at`,
      [code, quote.name, code.slice(0, 2)]
    );

    const row = rows[0];

    realtimeHub.notifyWatchlistChanged();

    reply.code(201);
    return {
      item: {
        id: Number(row.id),
        code: row.code,
        name: row.name,
        market: row.market,
        createdAt: row.created_at,
        quote,
        error: null,
      },
    };
  });

  app.delete<{ Params: { id: string } }>(
    "/api/watchlist/:id",
    async (request, reply) => {
      const id = Number(request.params.id);

      if (!Number.isInteger(id) || id <= 0) {
        throw new StockInputError("无效的自选记录编号");
      }

      const result = await query(
        "DELETE FROM watchlist_items WHERE id = $1",
        [id]
      );

      if (!result.rowCount) {
        reply.code(404);
        return { error: "自选记录不存在" };
      }

      realtimeHub.notifyWatchlistChanged();

      return { ok: true };
    }
  );
}
