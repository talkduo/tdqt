import type { FastifyInstance } from "fastify";

import {
  DEFAULT_QUOTE_REFRESH_INTERVAL_MS,
  DEFAULT_QUOTE_SOURCE_ORDER,
  getQuoteSourceConfig,
  getQuoteSourceStatusList,
  MAX_QUOTE_REFRESH_INTERVAL_MS,
  MIN_QUOTE_REFRESH_INTERVAL_MS,
  QUOTE_SOURCE_DEFINITIONS,
  sanitizeQuoteSourceConfig,
  saveQuoteSourceConfig,
} from "../quoteSourceConfig";
import { realtimeHub } from "../realtime";
import { StockInputError } from "../stocks";

type QuoteSourceSettingsBody = {
  order?: unknown;
  disabled?: unknown;
  refreshIntervalMs?: unknown;
};

export async function quoteSourceSettingsRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get("/api/settings/quote-sources", async () => {
    const [items, config] = await Promise.all([
      getQuoteSourceStatusList(),
      getQuoteSourceConfig(),
    ]);

    return {
      items,
      order: config.order,
      disabled: config.disabled,
      refreshIntervalMs: config.refreshIntervalMs,
      defaultOrder: DEFAULT_QUOTE_SOURCE_ORDER,
      defaultRefreshIntervalMs: DEFAULT_QUOTE_REFRESH_INTERVAL_MS,
    };
  });

  app.put<{ Body: QuoteSourceSettingsBody }>(
    "/api/settings/quote-sources",
    async (request) => {
      const body = request.body ?? {};
      const knownIds = new Set(
        QUOTE_SOURCE_DEFINITIONS.map((item) => item.id as string)
      );

      if (
        !Array.isArray(body.order) ||
        body.order.some(
          (item) => typeof item !== "string" || !knownIds.has(item)
        )
      ) {
        throw new StockInputError("数据源优先级配置不正确");
      }

      if (
        body.disabled !== undefined &&
        (!Array.isArray(body.disabled) ||
          body.disabled.some(
            (item) => typeof item !== "string" || !knownIds.has(item)
          ))
      ) {
        throw new StockInputError("数据源启用状态配置不正确");
      }

      if (body.refreshIntervalMs !== undefined) {
        const value = Number(body.refreshIntervalMs);

        if (
          !Number.isFinite(value) ||
          value < MIN_QUOTE_REFRESH_INTERVAL_MS ||
          value > MAX_QUOTE_REFRESH_INTERVAL_MS
        ) {
          throw new StockInputError(
            `行情请求频率需在 ${MIN_QUOTE_REFRESH_INTERVAL_MS}–${MAX_QUOTE_REFRESH_INTERVAL_MS} 毫秒之间`
          );
        }
      }

      const existing = await getQuoteSourceConfig();
      const config = sanitizeQuoteSourceConfig({
        ...body,
        refreshIntervalMs:
          body.refreshIntervalMs ?? existing.refreshIntervalMs,
      });

      if (config.order.every((item) => config.disabled.includes(item))) {
        throw new StockInputError("至少保留一个启用的行情数据源");
      }

      await saveQuoteSourceConfig(config);
      realtimeHub.kick();
      const items = await getQuoteSourceStatusList();

      return {
        items,
        order: config.order,
        disabled: config.disabled,
        refreshIntervalMs: config.refreshIntervalMs,
        defaultOrder: DEFAULT_QUOTE_SOURCE_ORDER,
        defaultRefreshIntervalMs: DEFAULT_QUOTE_REFRESH_INTERVAL_MS,
        message: "行情数据源与请求频率已保存",
      };
    }
  );
}
