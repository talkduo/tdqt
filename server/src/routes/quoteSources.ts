import type { FastifyInstance } from "fastify";

import {
  DEFAULT_QUOTE_SOURCE_ORDER,
  getQuoteSourceConfig,
  getQuoteSourceStatusList,
  QUOTE_SOURCE_DEFINITIONS,
  sanitizeQuoteSourceConfig,
  saveQuoteSourceConfig,
} from "../quoteSourceConfig";
import { StockInputError } from "../stocks";

type QuoteSourceSettingsBody = {
  order?: unknown;
  disabled?: unknown;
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
      defaultOrder: DEFAULT_QUOTE_SOURCE_ORDER,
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

      const config = sanitizeQuoteSourceConfig(body);

      if (config.order.every((item) => config.disabled.includes(item))) {
        throw new StockInputError("至少保留一个启用的行情数据源");
      }

      await saveQuoteSourceConfig(config);
      const items = await getQuoteSourceStatusList();

      return {
        items,
        order: config.order,
        disabled: config.disabled,
        defaultOrder: DEFAULT_QUOTE_SOURCE_ORDER,
        message: "行情数据源配置已保存",
      };
    }
  );
}
