import type { FastifyInstance } from "fastify";

import {
  getAiSettings,
  isAiConfigured,
  runAiSearch,
  runChartChat,
  saveAiSettings,
  testAiConnection,
  type ChartChatTurn,
} from "../ai";
import {
  normalizeStockCode,
  StockInputError,
  type KlineAdjust,
  type KlinePeriod,
} from "../stocks";

type AiSettingsBody = {
  baseUrl?: unknown;
  apiKey?: unknown;
  model?: unknown;
};

const MASKED_API_KEY = "************";

function serializeSettings(settings: {
  baseUrl: string;
  apiKey: string;
  model: string;
}) {
  return {
    baseUrl: settings.baseUrl,
    model: settings.model,
    hasApiKey: Boolean(settings.apiKey),
    apiKeyMask: settings.apiKey ? MASKED_API_KEY : "",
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

    // 前端回显的多个 * 或全是 * 的输入视为未修改密钥
    const apiKey =
      apiKeyInput && !/^\*+$/.test(apiKeyInput)
        ? apiKeyInput
        : existing.apiKey;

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

  app.post<{
    Body: {
      code?: unknown;
      name?: unknown;
      period?: unknown;
      adjust?: unknown;
      from?: unknown;
      to?: unknown;
      messages?: unknown;
    };
  }>("/api/ai/chart-chat", async (request) => {
    const body = request.body ?? {};
    const code = normalizeStockCode(
      typeof body.code === "string" ? body.code : ""
    );
    const periodRaw = typeof body.period === "string" ? body.period : "day";
    const period: KlinePeriod =
      periodRaw === "week" || periodRaw === "month" ? periodRaw : "day";
    const adjustRaw = typeof body.adjust === "string" ? body.adjust : "none";
    const adjust: KlineAdjust =
      adjustRaw === "qfq" || adjustRaw === "hfq" ? adjustRaw : "none";
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    const parseDate = (value: unknown, label: string): string | undefined => {
      if (value === undefined || value === null || value === "") {
        return undefined;
      }

      if (
        typeof value !== "string" ||
        !datePattern.test(value) ||
        Number.isNaN(Date.parse(`${value}T00:00:00Z`))
      ) {
        throw new StockInputError(`${label}格式不正确，应为 YYYY-MM-DD`);
      }

      return value;
    };
    const from = parseDate(body.from, "开始日期");
    const to = parseDate(body.to, "结束日期");

    if (from && to && from > to) {
      throw new StockInputError("开始日期不能晚于结束日期");
    }

    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const turns: ChartChatTurn[] = [];

    for (const item of rawMessages) {
      if (!item || typeof item !== "object") {
        continue;
      }

      const record = item as { role?: unknown; content?: unknown };
      const role = record.role === "assistant" ? "assistant" : "user";
      const content =
        typeof record.content === "string" ? record.content.trim() : "";

      if (!content) {
        continue;
      }

      if (content.length > 6000) {
        throw new StockInputError("单条消息内容过长，请控制在 6000 字以内");
      }

      turns.push({ role, content });
    }

    const trimmedTurns = turns.slice(-12);

    if (
      trimmedTurns.length === 0 ||
      trimmedTurns[trimmedTurns.length - 1].role !== "user"
    ) {
      throw new StockInputError("请输入要询问 AI 的问题");
    }

    const result = await runChartChat(
      {
        code,
        name:
          typeof body.name === "string" && body.name.trim()
            ? body.name.trim()
            : undefined,
        period,
        adjust,
        from,
        to,
      },
      trimmedTurns
    );

    return result;
  });
}
