import type { FastifyInstance } from "fastify";

import {
  cancelSimOrder,
  deleteTradingPosition,
  getSimAccount,
  getSimOrders,
  placeFundOrder,
  placeStockOrder,
} from "../simTrading";
import {
  confirmRealFundOrders,
  confirmRealStockOrders,
  previewRealFundOrdersFromScreenshot,
  previewRealFundRows,
  previewRealOrdersFromScreenshot,
  previewRealStockRows,
  previewUnifiedRealImportFromScreenshot,
} from "../realTradingImport";
import { StockInputError } from "../stocks";

type PlaceOrderBody = {
  mode?: unknown;
  market?: unknown;
  code?: unknown;
  side?: unknown;
  price?: unknown;
  quantity?: unknown;
  amount?: unknown;
  name?: unknown;
};

type TradingQuery = { market?: string; mode?: string };

export async function tradingRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: TradingQuery }>(
    "/api/trading/account",
    async (request) => {
      return getSimAccount(
        request.query.market ?? "stock",
        request.query.mode ?? "sim"
      );
    }
  );

  app.get<{ Querystring: TradingQuery }>(
    "/api/trading/orders",
    async (request) => {
      const orders = await getSimOrders(
        request.query.market ?? "stock",
        request.query.mode ?? "sim"
      );
      return { orders };
    }
  );

  app.delete<{
    Params: { market: string; code: string };
    Querystring: TradingQuery;
  }>(
    "/api/trading/positions/:market/:code",
    async (request) => {
      return deleteTradingPosition(
        request.params.market,
        request.params.code,
        request.query.mode ?? "sim"
      );
    }
  );

  app.post<{ Body: PlaceOrderBody }>(
    "/api/trading/orders",
    async (request, reply) => {
      const body = request.body ?? {};
      const market = body.market;

      if (body.mode !== undefined && body.mode !== "sim") {
        throw new StockInputError("真实交易尚未接入，请切换到模拟交易");
      }

      if (market !== "stock" && market !== "fund") {
        throw new StockInputError("交易市场仅支持 stock 或 fund");
      }

      const order =
        market === "stock"
          ? await placeStockOrder({
              code: body.code,
              side: body.side,
              price: body.price,
              quantity: body.quantity,
              name: body.name,
            })
          : await placeFundOrder({
              code: body.code,
              side: body.side,
              amount: body.amount,
              quantity: body.quantity,
              name: body.name,
            });

      reply.code(201);
      return { order };
    }
  );

  app.post<{ Params: { market: string; id: string }; Querystring: TradingQuery }>(
    "/api/trading/orders/:market/:id/cancel",
    async (request) => {
      if (request.query.mode !== undefined && request.query.mode !== "sim") {
        throw new StockInputError("真实交易尚未接入，请切换到模拟交易");
      }
      const order = cancelSimOrder(request.params.market, request.params.id);
      return { order };
    }
  );

  // 统一真实交易导入接口：股票/基金共用，支持图片识别预览与 Excel 行数据预览
  app.post<{
    Body: {
      market?: unknown;
      image?: unknown;
      rows?: unknown;
      purchaseRate?: unknown;
    };
  }>(
    "/api/trading/real/import/preview",
    { bodyLimit: 16 * 1024 * 1024 },
    async (request) => {
      const body = request.body ?? {};
      const rawMarket = body.market;
      const market =
        rawMarket === "stock" || rawMarket === "fund"
          ? rawMarket
          : rawMarket === "auto" || rawMarket === undefined
            ? "auto"
            : null;
      if (!market) {
        throw new StockInputError("交易市场仅支持 stock、fund 或 auto");
      }

      if (typeof body.image === "string") {
        const image = body.image;
        if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(image)) {
          throw new StockInputError("请上传 PNG、JPG 或 WebP 格式的成交截图");
        }
        if (image.length > 12 * 1024 * 1024) {
          throw new StockInputError("截图过大，请压缩到 8MB 以内后重试");
        }
        const rateRaw = Number(body.purchaseRate ?? 0);
        const purchaseRatePercent =
          Number.isFinite(rateRaw) && rateRaw >= 0
            ? Math.min(10, rateRaw)
            : 0;
        if (market === "auto") {
          return previewUnifiedRealImportFromScreenshot(image, purchaseRatePercent);
        }
        const result =
          market === "fund"
            ? await previewRealFundOrdersFromScreenshot(image, purchaseRatePercent)
            : await previewRealOrdersFromScreenshot(image);
        return { market, ...result };
      }

      if (market === "auto") {
        throw new StockInputError("表格修正数据时必须指定交易市场");
      }

      if (Array.isArray(body.rows)) {
        const rows = body.rows.map((item) => {
          const row =
            item && typeof item === "object"
              ? (item as Record<string, unknown>)
              : {};
          return {
            code: String(row.code ?? ""),
            name: String(row.name ?? ""),
            price: Number(row.price),
            quantity: Number(row.quantity),
            time: String(row.time ?? ""),
            amount: Number(row.amount),
            confirmDate: String(row.confirmDate ?? ""),
            nav: Number(row.nav),
            ratePercent: Number(row.ratePercent),
            fee: Number(row.fee),
            shares: Number(row.shares),
            status: String(row.status ?? "买入"),
          };
        });
        if (market === "fund") {
          const rateRaw = Number(body.purchaseRate ?? 0);
          const purchaseRatePercent =
            Number.isFinite(rateRaw) && rateRaw >= 0
              ? Math.min(10, rateRaw)
              : 0;
          const result = await previewRealFundRows(rows, purchaseRatePercent);
          return { market, ...result };
        }
        const result = await previewRealStockRows(
          rows.map((row) => ({
            code: row.code,
            name: row.name,
            price: row.price,
            quantity: row.quantity,
            time: row.time,
          }))
        );
        return { market, ...result };
      }

      throw new StockInputError("请上传成交截图或提供可导入的 Excel 数据");
    }
  );

  app.post<{ Body: { market?: unknown; orders?: unknown } }>(
    "/api/trading/real/import/confirm",
    async (request, reply) => {
      const body = request.body ?? {};
      const market = body.market;
      if (market !== "stock" && market !== "fund") {
        throw new StockInputError("交易市场仅支持 stock 或 fund");
      }
      const rawOrders = Array.isArray(body.orders) ? body.orders : [];
      if (market === "fund") {
        const orders = rawOrders.map((item) => {
          const row =
            item && typeof item === "object"
              ? (item as Record<string, unknown>)
              : {};
          return {
            code: String(row.code ?? ""),
            name: String(row.name ?? ""),
            amount: Number(row.amount),
            time: String(row.time ?? ""),
            confirmDate: String(row.confirmDate ?? ""),
            nav: Number(row.nav),
            ratePercent: Number(row.ratePercent),
            fee: Number(row.fee),
            shares: Number(row.shares),
          };
        });
        const result = await confirmRealFundOrders(orders);
        reply.code(201);
        return result;
      }

      const orders = rawOrders.map((item) => {
        const row =
          item && typeof item === "object"
            ? (item as Record<string, unknown>)
            : {};
        return {
          code: String(row.code ?? ""),
          name: String(row.name ?? ""),
          price: Number(row.price),
          quantity: Number(row.quantity),
          time: String(row.time ?? ""),
        };
      });
      const result = await confirmRealStockOrders(orders);
      reply.code(201);
      return result;
    }
  );

}
