import type { FastifyInstance } from "fastify";

import {
  getAiSettings,
  isAiConfigured,
  runAiSearch,
  saveAiSettings,
  testAiConnection,
} from "../ai";
import { StockInputError } from "../stocks";

type AiSettingsBody = {
  baseUrl?: unknown;
  apiKey?: unknown;
  model?: unknown;
};

function serializeSettings(settings: {
  baseUrl: string;
  apiKey: string;
  model: string;
}) {
  return {
    baseUrl: settings.baseUrl,
    model: settings.model,
    hasApiKey: Boolean(settings.apiKey),
    configured: isAiConfigured(settings),
  };
}

export async function aiRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/settings/ai", async () => {
    const settings = await getAiSettings();
    return serializeSettings(settings);
  });

  app.put<{ Body: AiSettingsBody }>("/api/settings/ai", async (request) => {
    const existing = await getAiSettings();
    const body = request.body ?? {};
    const baseUrl =
      typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
    const model = typeof body.model === "string" ? body.model.trim() : "";
    const apiKeyInput =
      typeof body.apiKey === "string" ? body.apiKey.trim() : "";

    if (!baseUrl) {
      throw new StockInputError("请填写 AI 接口地址，例如 https://api.openai.com/v1");
    }

    let parsedUrl: URL;

    try {
      parsedUrl = new URL(baseUrl);
    } catch {
      throw new StockInputError("AI 接口地址格式不正确，需以 http:// 或 https:// 开头");
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new StockInputError("AI 接口地址需以 http:// 或 https:// 开头");
    }

    if (!model) {
      throw new StockInputError("请填写模型名称，例如 gpt-4o-mini");
    }

    const apiKey = apiKeyInput || existing.apiKey;

    if (!apiKey) {
      throw new StockInputError("请填写 API Key");
    }

    const settings = {
      baseUrl: baseUrl.replace(/\/+$/, ""),
      apiKey,
      model,
    };

    await saveAiSettings(settings);

    return {
      ...serializeSettings(settings),
      message: "AI 接口配置已保存",
    };
  });

  app.post("/api/settings/ai/test", async () => {
    const settings = await getAiSettings();
    const reply = await testAiConnection(settings);

    return {
      ok: true,
      message: `连接成功，模型返回：${reply.slice(0, 60)}`,
    };
  });

  app.post<{ Body: { query?: unknown } }>(
    "/api/ai/search",
    async (request) => {
      const body = request.body ?? {};
      const queryText =
        typeof body.query === "string" ? body.query.trim() : "";

      if (!queryText) {
        throw new StockInputError("请输入检索需求，例如：2个月涨跌幅在2%到3%之间的股票");
      }

      if (queryText.length > 500) {
        throw new StockInputError("检索需求不能超过 500 个字符");
      }

      return runAiSearch(queryText);
    }
  );
}
