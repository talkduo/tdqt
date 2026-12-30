import type { FastifyInstance } from "fastify";

import { query } from "../db";
import { getCachedQuotes, refreshQuotesAndCache, saveQuotes } from "../quoteCache";
import { realtimeHub } from "../realtime";
import {
  fundWatchCode,
  getFundDirectoryMap,
  isExchangeTradedFund,
} from "../funds";
import { fetchQuote, normalizeStockCode, StockInputError } from "../stocks";

type WatchRow = {
  id: number;
  code: string;
  name: string;
  market: string;
  created_at: string;
};

type AddBody = {
  code?: unknown;
  assetType?: unknown;
};

type FundDirectoryMap = Awaited<ReturnType<typeof getFundDirectoryMap>>;

function resolveAssetType(
  code: string,
  fundMap: FundDirectoryMap | null
): "stock" | "fund" {
  if (/^OF\d{6}$/.test(code)) {
    return "fund";
  }

  const match = code.match(/^(?:SH|SZ)(\d{6})$/);

  if (match && fundMap?.has(match[1]) && isExchangeTradedFund(match[1], "", "")) {
    return "fund";
  }

  return "stock";
}

const quoteFreshMs = 3000;

export async function watchlistRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/watchlist", async () => {
    const { rows } = await query<WatchRow>(
      "SELECT id, code, name, market, created_at FROM watchlist_items ORDER BY id ASC"
    );
    const codes = rows.map((row) => row.code);

    // 列表直接从 SQLite 读取缓存行情，避免等待上游接口阻塞页面加载
    const cached = await getCachedQuotes(codes);
    const now = Date.now();
    const needRefresh = rows.some((row) => {
      const entry = cached[row.code];

      if (!entry) {
        return true;
      }

      const updatedAt = Date.parse(entry.updatedAt);
      return !Number.isFinite(updatedAt) || now - updatedAt > quoteFreshMs;
    });

    if (needRefresh && codes.length > 0) {
      void refreshQuotesAndCache(codes).catch(() => {
        // 后台刷新失败时保留已有缓存
      });
      realtimeHub.kick();
    }

    const fundMap = rows.some((row) => !row.code.startsWith("OF"))
      ? await getFundDirectoryMap().catch(() => null)
      : null;

    const items = await Promise.all(
      rows.map(async (row) => {
        const entry = cached[row.code];
        let name = row.name;

        if (entry?.quote.name && entry.quote.name !== row.name) {
          name = entry.quote.name;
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
          assetType: resolveAssetType(row.code, fundMap),
          createdAt: row.created_at,
          quote: entry?.quote ?? null,
          quoteUpdatedAt: entry?.updatedAt ?? null,
          error: null,
        };
      })
    );

    return { items };
  });

  app.post<{ Body: AddBody }>("/api/watchlist", async (request, reply) => {
    const rawCode = typeof request.body?.code === "string" ? request.body.code : "";
    const trimmedRaw = rawCode.trim();
    let code = normalizeStockCode(rawCode);
    let quote;
    let autoFundDirectory: FundDirectoryMap | null = null;

    try {
      quote = await fetchQuote(code);
    } catch (error) {
      // 用户直接输入 6 位基金代码时先按 A 股代码尝试；若行情不存在且基金目录中存在该代码，
      // 自动按场外基金（OF）解析，例如 013954 -> OF013954。
      const fundMap = /^\d{6}$/.test(trimmedRaw)
        ? await getFundDirectoryMap().catch(() => null)
        : null;
      autoFundDirectory = fundMap;

      if (fundMap?.has(trimmedRaw)) {
        const fundCode = fundWatchCode(trimmedRaw);
        try {
          quote = await fetchQuote(fundCode);
          code = fundCode;
        } catch {
          throw error;
        }
      } else {
        throw error;
      }
    }

    const existing = await query<{ id: number }>(
      "SELECT id FROM watchlist_items WHERE code = $1",
      [code]
    );

    if (existing.rowCount && existing.rowCount > 0) {
      throw new StockInputError("该股票或基金已在自选列表中");
    }

    const { rows } = await query<WatchRow>(
      `INSERT INTO watchlist_items (code, name, market)
       VALUES ($1, $2, $3)
       RETURNING id, code, name, market, created_at`,
      [code, quote.name, code.slice(0, 2)]
    );

    saveQuotes([quote]);

    const hintedType =
      request.body?.assetType === "fund" || request.body?.assetType === "stock"
        ? request.body.assetType
        : null;
    const fundMap =
      hintedType === "fund"
        ? null
        : autoFundDirectory ??
          (code.startsWith("OF")
            ? null
            : await getFundDirectoryMap().catch(() => null));
    const assetType =
      hintedType ?? resolveAssetType(code, fundMap);

    const row = rows[0];

    realtimeHub.notifyWatchlistChanged();

    reply.code(201);
    return {
      item: {
        id: Number(row.id),
        code: row.code,
        name: row.name,
        market: row.market,
        assetType,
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
