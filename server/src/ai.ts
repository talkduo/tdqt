import { query } from "./db";
import { getCachedKlines } from "./klines";
import {
  getMarketStatus,
  screenStocks,
  type ScreenFilters,
  type StockSnapshot,
} from "./screener";
import {
  fetchFundNavHistory,
  fetchFundQuote,
  isFundWatchCode,
  normalizeFundCode,
} from "./funds";
import {
  screenFunds,
  type FundScreenHooks,
} from "./fundScreener";
import {
  fetchKlines,
  fetchQuotesFast,
  normalizeStockCode,
  StockInputError,
  StockUpstreamError,
  type KlineAdjust,
  type KlinePeriod,
} from "./stocks";
import { executeWorkflowPlan } from "./workflow/engine";
import {
  getCodeTemplate,
  listCodeTemplates,
  saveCodeTemplate,
} from "./workflow/codeTemplates";
import { planWorkflowWithAi } from "./workflow/planner";
import {
  screenStableStocks,
  type StableStockHooks,
} from "./stockStability";
import {
  formatGlossaryAnswer,
  lookupGlossaryQuery,
  searchGlossary,
} from "./glossary";
import { precheckSearchQuery } from "./searchGuard";
import { matchWorkflowTemplate } from "./workflow/templates";
import type {
  WorkflowPlan,
  WorkflowRow,
  WorkflowStep,
  WorkflowStepSummary,
} from "./workflow/types";

export type AiSettings = {
  baseUrl: string;
  apiKey: string;
  model: string;
};

export type AiSearchItem = {
  code: string;
  name: string;
  market: string;
  price: number | null;
  percent: number | null;
  change60d: number | null;
  note?: string;
};

export type AiSearchStep = {
  tool: string;
  summary: string;
};

export type AiSearchResult = {
  answer: string;
  items: AiSearchItem[];
  steps: AiSearchStep[];
};

export type AiSearchProgress = {
  signal?: AbortSignal;
  onStage?: (stage: string) => void;
  onItems?: (items: AiSearchItem[], mode: "replace" | "append") => void;
  onSteps?: (steps: AiSearchStep[]) => void;
};

export type ChartChatContext = {
  code: string;
  name?: string;
  period: KlinePeriod;
  adjust: KlineAdjust;
  from?: string;
  to?: string;
  assetType?: "stock" | "fund";
};

export type ChartChatTurn = {
  role: "user" | "assistant";
  content: string;
};

export type ChartChatResult = {
  answer: string;
  steps: AiSearchStep[];
};

type ChatToolCall = {
  id: string;
  type: string;
  function: { name: string; arguments: string };
};

type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
};

type VisionContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

type VisionMessage = {
  role: "system" | "user" | "assistant";
  content: string | VisionContentPart[] | null;
};

export type ExtractedTradeOrder = {
  code: string;
  name: string;
  price: number;
  quantity: number;
  time: string | null;
};

type ToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

type SettingsRow = {
  base_url: string;
  api_key: string;
  model: string;
};

export async function getAiSettings(): Promise<AiSettings> {
  const { rows } = await query<SettingsRow>(
    "SELECT base_url, api_key, model FROM ai_settings WHERE id = 1"
  );
  const row = rows[0];

  return {
    baseUrl: row?.base_url ?? "",
    apiKey: row?.api_key ?? "",
    model: row?.model ?? "",
  };
}

export async function saveAiSettings(settings: AiSettings): Promise<void> {
  await query(
    `INSERT INTO ai_settings (id, base_url, api_key, model, updated_at)
     VALUES (1, $1, $2, $3, $4)
     ON CONFLICT(id) DO UPDATE SET
       base_url = excluded.base_url,
       api_key = excluded.api_key,
       model = excluded.model,
       updated_at = excluded.updated_at`,
    [
      settings.baseUrl.trim().replace(/\/+$/, ""),
      settings.apiKey,
      settings.model.trim(),
      new Date().toISOString(),
    ]
  );
}

export function isAiConfigured(settings: AiSettings): boolean {
  return Boolean(
    settings.baseUrl.trim() && settings.apiKey.trim() && settings.model.trim()
  );
}

function aiMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function chatCompletion(
  settings: AiSettings,
  messages: Array<ChatMessage | VisionMessage>,
  tools?: ToolDefinition[],
  timeoutMs = 60000
): Promise<ChatMessage> {
  const endpoint = `${settings.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;
  let response: Response;

  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${settings.apiKey.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: settings.model.trim(),
        messages,
        temperature: 0.1,
        ...(tools && tools.length > 0
          ? { tools, tool_choice: "auto" }
          : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const cause = (error as { cause?: { message?: string } }).cause?.message;
    throw new StockUpstreamError(
      `AI 接口连接失败：${cause || aiMessage(error)}`
    );
  }

  const text = await response.text();

  if (!response.ok) {
    let detail = text.slice(0, 300);

    try {
      const parsed = JSON.parse(text) as {
        error?: { message?: string } | string;
        message?: string;
      };
      const message =
        typeof parsed.error === "string"
          ? parsed.error
          : parsed.error?.message || parsed.message;
      if (message) {
        detail = message;
      }
    } catch {
      // 保留原始响应片段
    }

    throw new StockUpstreamError(
      `AI 接口返回错误（HTTP ${response.status}）：${detail}`
    );
  }

  let payload: {
    choices?: Array<{ message?: ChatMessage }>;
    error?: { message?: string };
  };

  try {
    payload = JSON.parse(text);
  } catch {
    throw new StockUpstreamError("AI 接口返回内容不是合法 JSON");
  }

  if (payload.error?.message) {
    throw new StockUpstreamError(`AI 接口返回错误：${payload.error.message}`);
  }

  const message = payload.choices?.[0]?.message;

  if (!message) {
    throw new StockUpstreamError("AI 接口返回中没有 choices[0].message");
  }

  return message;
}

type ChatStreamOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  stopAfterFirstContent?: boolean;
};

type StreamDeltaToolCall = {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
};

type StreamPayload = {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: StreamDeltaToolCall[];
    };
    message?: ChatMessage;
    finish_reason?: string | null;
  }>;
  error?: { message?: string };
};

function parseAiErrorDetail(text: string): string {
  let detail = text.slice(0, 300);

  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: string } | string;
      message?: string;
    };
    const message =
      typeof parsed.error === "string"
        ? parsed.error
        : parsed.error?.message || parsed.message;
    if (message) {
      detail = message;
    }
  } catch {
    // 保留原始响应片段
  }

  return detail;
}

async function chatCompletionStream(
  settings: AiSettings,
  messages: ChatMessage[],
  tools?: ToolDefinition[],
  options: ChatStreamOptions = {}
): Promise<ChatMessage> {
  const endpoint = `${settings.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;
  const timeoutMs = options.timeoutMs ?? 90000;
  const controller = new AbortController();
  let timedOut = false;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  let stopAfterContent = false;

  try {
    let response: Response;

    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${settings.apiKey.trim()}`,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          model: settings.model.trim(),
          messages,
          temperature: 0.1,
          stream: true,
          ...(tools && tools.length > 0
            ? { tools, tool_choice: "auto" }
            : {}),
        }),
        signal: controller.signal,
      });
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new StockUpstreamError("检索任务已取消");
      }

      if (timedOut) {
        throw new StockUpstreamError("AI 接口请求超时");
      }

      const cause = (error as { cause?: { message?: string } }).cause
        ?.message;
      throw new StockUpstreamError(
        `AI 接口连接失败：${cause || aiMessage(error)}`
      );
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new StockUpstreamError(
        `AI 接口返回错误（HTTP ${response.status}）：${parseAiErrorDetail(text)}`
      );
    }

    const contentType = response.headers.get("content-type") || "";

    if (!contentType.includes("text/event-stream") || !response.body) {
      const text = await response.text();
      let payload: {
        choices?: Array<{ message?: ChatMessage }>;
        error?: { message?: string };
      };

      try {
        payload = JSON.parse(text);
      } catch {
        throw new StockUpstreamError("AI 接口返回内容不是合法 JSON");
      }

      if (payload.error?.message) {
        throw new StockUpstreamError(
          `AI 接口返回错误：${payload.error.message}`
        );
      }

      const message = payload.choices?.[0]?.message;

      if (!message) {
        throw new StockUpstreamError("AI 接口返回中没有 choices[0].message");
      }

      return message;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    const toolCallMap = new Map<
      number,
      { id: string; name: string; arguments: string }
    >();

    const consumeLine = (line: string): boolean => {
      const trimmed = line.trim();

      if (!trimmed.startsWith("data:")) {
        return false;
      }

      const data = trimmed.slice(5).trim();

      if (!data) {
        return false;
      }

      if (data === "[DONE]") {
        return true;
      }

      let payload: StreamPayload;

      try {
        payload = JSON.parse(data) as StreamPayload;
      } catch {
        return false;
      }

      if (payload.error?.message) {
        throw new StockUpstreamError(
          `AI 接口返回错误：${payload.error.message}`
        );
      }

      const delta = payload.choices?.[0]?.delta;

      if (!delta) {
        return false;
      }

      if (typeof delta.content === "string" && delta.content) {
        content += delta.content;

        if (
          options.stopAfterFirstContent &&
          toolCallMap.size === 0 &&
          !Array.isArray(delta.tool_calls)
        ) {
          stopAfterContent = true;
          return true;
        }
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const [fallbackIndex, part] of delta.tool_calls.entries()) {
          const index =
            typeof part.index === "number" ? part.index : fallbackIndex;
          let entry = toolCallMap.get(index);

          if (!entry) {
            entry = { id: "", name: "", arguments: "" };
            toolCallMap.set(index, entry);
          }

          if (part.id) {
            entry.id = part.id;
          }

          if (part.function?.name) {
            entry.name += part.function.name;
          }

          if (typeof part.function?.arguments === "string") {
            entry.arguments += part.function.arguments;
          }
        }
      }

      return false;
    };

    let finished = false;

    while (!finished) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;

      try {
        chunk = await reader.read();
      } catch (error) {
        if (stopAfterContent) {
          break;
        }

        if (externalSignal?.aborted) {
          throw new StockUpstreamError("检索任务已取消");
        }

        if (timedOut) {
          throw new StockUpstreamError("AI 接口请求超时");
        }

        throw new StockUpstreamError(
          `AI 接口流式读取失败：${aiMessage(error)}`
        );
      }

      if (chunk.done) {
        break;
      }

      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (consumeLine(line)) {
          finished = true;
          break;
        }
      }
    }

    if (buffer.trim()) {
      consumeLine(buffer);
    }

    if (stopAfterContent) {
      controller.abort();
      try {
        await reader.cancel();
      } catch {
        // 忽略取消流时的异常
      }
    }

    const toolCalls: ChatToolCall[] = [...toolCallMap.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([index, entry]) => ({
        id: entry.id || `call_${index}`,
        type: "function",
        function: {
          name: entry.name,
          arguments: entry.arguments,
        },
      }));

    return {
      role: "assistant",
      content: content || null,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    };
  } finally {
    clearTimeout(timeoutTimer);

    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function testAiConnection(
  settings: AiSettings
): Promise<string> {
  if (!isAiConfigured(settings)) {
    throw new StockInputError("请先完善并保存 AI 接口地址、API Key 和模型名称");
  }

  try {
    const message = await chatCompletion(
      settings,
      [{ role: "user", content: "请只回复 OK" }],
      undefined,
      30000
    );

    return (message.content || "").trim() || "OK";
  } catch (error) {
    if (error instanceof StockUpstreamError) {
      throw error;
    }

    throw new StockUpstreamError(`AI 接口测试失败：${aiMessage(error)}`);
  }
}

function numArg(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function strArg(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function compactSnapshot(item: StockSnapshot) {
  return {
    code: item.code,
    name: item.name,
    market: item.market,
    board: item.board,
    price: item.price,
    percent: item.percent,
    amplitude: item.amplitude,
    volume: item.volume,
    amount: item.amount,
    turnover: item.turnover,
    pe: item.pe,
    pb: item.pb,
    marketCap: item.marketCap,
    change60d: item.change60d,
    changeYtd: item.changeYtd,
    high: item.high,
    low: item.low,
  };
}

function marketCapArg(value: unknown): number | undefined {
  const parsed = numArg(value);

  if (parsed === undefined || parsed === null) {
    return undefined;
  }

  // 工具约定单位为元；若模型传入“亿元”量级的数值（如 500），转换为元
  if (parsed > 0 && parsed < 1_000_000) {
    return parsed * 100_000_000;
  }

  return parsed;
}

function extractScreenArgs(args: Record<string, unknown>): ScreenFilters {
  return {
    market: strArg(args.market),
    board: strArg(args.board),
    keyword: strArg(args.keyword),
    excludeSt:
      typeof args.excludeSt === "boolean" ? args.excludeSt : undefined,
    priceMin: numArg(args.priceMin),
    priceMax: numArg(args.priceMax),
    percentMin: numArg(args.percentMin),
    percentMax: numArg(args.percentMax),
    amplitudeMin: numArg(args.amplitudeMin),
    amplitudeMax: numArg(args.amplitudeMax),
    change60dMin: numArg(args.change60dMin),
    change60dMax: numArg(args.change60dMax),
    changeYtdMin: numArg(args.changeYtdMin),
    changeYtdMax: numArg(args.changeYtdMax),
    volumeMin: numArg(args.volumeMin),
    volumeMax: numArg(args.volumeMax),
    amountMin: numArg(args.amountMin),
    amountMax: numArg(args.amountMax),
    turnoverMin: numArg(args.turnoverMin),
    turnoverMax: numArg(args.turnoverMax),
    peMin: numArg(args.peMin),
    peMax: numArg(args.peMax),
    pbMin: numArg(args.pbMin),
    pbMax: numArg(args.pbMax),
    marketCapMin: marketCapArg(args.marketCapMin),
    marketCapMax: marketCapArg(args.marketCapMax),
    sortBy: strArg(args.sortBy),
    sortOrder: args.sortOrder === "asc" ? "asc" : "desc",
    limit: numArg(args.limit),
  };
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await task(items[index]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );

  return results;
}

type LevelMatchDetail = {
  level: number;
  date: string;
  field: string;
  value: number;
};

type LevelMatchItem = AiSearchItem & {
  matchedLevels: LevelMatchDetail[];
  barsChecked: number;
};

type MatchExecutionHooks = {
  signal?: AbortSignal;
  onStart?: (candidateCount: number) => void;
  onProgress?: (checked: number, total: number, matched: number) => void;
  onMatch?: (match: LevelMatchItem) => void;
};

const filterProperties = {
  market: { type: "string", description: "市场：SH、SZ 或 ALL，默认全部 A 股" },
  board: {
    type: "string",
    description: "板块：main（主板）、chinext（创业板）、star（科创板），可逗号分隔",
  },
  keyword: { type: "string", description: "代码或名称关键字" },
  excludeSt: { type: "boolean", description: "是否排除 ST/退市风险股" },
  priceMin: { type: "number", description: "最新价下限（元）" },
  priceMax: { type: "number", description: "最新价上限（元）" },
};

export const aiTools: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "screen_stocks",
      description:
        "按条件筛选 A 股全市场最新交易日行情快照，返回匹配股票列表及总数。支持价格、当日涨跌幅、振幅、近60日涨跌幅（约2个月涨跌幅，单位%）、年初至今涨跌幅、成交量、成交额、换手率、市盈率、市净率、总市值等条件。",
      parameters: {
        type: "object",
        properties: {
          ...filterProperties,
          percentMin: { type: "number", description: "当日涨跌幅下限（%）" },
          percentMax: { type: "number", description: "当日涨跌幅上限（%）" },
          amplitudeMin: { type: "number", description: "振幅下限（%）" },
          amplitudeMax: { type: "number", description: "振幅上限（%）" },
          change60dMin: {
            type: "number",
            description: "近60日涨跌幅下限（%），约等于2个月涨跌幅",
          },
          change60dMax: {
            type: "number",
            description: "近60日涨跌幅上限（%），约等于2个月涨跌幅",
          },
          changeYtdMin: { type: "number", description: "年初至今涨跌幅下限（%）" },
          changeYtdMax: { type: "number", description: "年初至今涨跌幅上限（%）" },
          volumeMin: { type: "number", description: "成交量下限（手）" },
          volumeMax: { type: "number", description: "成交量上限（手）" },
          amountMin: { type: "number", description: "成交额下限（元）" },
          amountMax: { type: "number", description: "成交额上限（元）" },
          turnoverMin: { type: "number", description: "换手率下限（%）" },
          turnoverMax: { type: "number", description: "换手率上限（%）" },
          peMin: { type: "number", description: "市盈率下限" },
          peMax: { type: "number", description: "市盈率上限" },
          pbMin: { type: "number", description: "市净率下限" },
          pbMax: { type: "number", description: "市净率上限" },
          marketCapMin: {
            type: "number",
            description: "总市值下限（元），例如 500 亿元传 50000000000",
          },
          marketCapMax: {
            type: "number",
            description: "总市值上限（元），例如 1000 亿元传 100000000000",
          },
          sortBy: {
            type: "string",
            enum: [
              "percent",
              "price",
              "amplitude",
              "change",
              "change60d",
              "changeYtd",
              "volume",
              "amount",
              "turnover",
              "pe",
              "pb",
              "marketCap",
            ],
            description: "排序字段，默认 percent（当日涨跌幅）",
          },
          sortOrder: {
            type: "string",
            enum: ["asc", "desc"],
            description: "排序方向，默认 desc",
          },
          limit: {
            type: "integer",
            description: "返回条数，默认 20，最大 100",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_glossary",
      description:
        "检索本地金融词汇库（股票/基金术语、指标、交易规则等），返回术语及原文解释。用户询问术语含义、指标解释、名词区别时必须优先调用。",
      parameters: {
        type: "object",
        required: ["query"],
        properties: {
          query: { type: "string", description: "术语名称或问题，例如 MACD、市盈率、A股和B股区别" },
          limit: { type: "integer", description: "最多返回条数，默认 5，最大 20" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "screen_stable_stocks",
      description:
        "基于近1年真实日K线（前复权）计算股票涨幅稳定性并筛选：统计近1年涨幅、上涨月份占比、上涨天数占比、最大回撤、年化波动率和稳定评分，按稳定评分排序。用于“过去1年涨幅比较稳定”“稳健上涨”等需求；创新板块映射为创业板+科创板。",
      parameters: {
        type: "object",
        properties: {
          ...filterProperties,
          lookbackDays: { type: "integer", description: "统计天数，默认 365（过去1年）" },
          return1yMin: { type: "number", description: "近1年涨幅下限（%）" },
          return1yMax: { type: "number", description: "近1年涨幅上限（%）" },
          positiveMonthsRatioMin: { type: "number", description: "上涨月份占比下限，0-1 小数或百分数，如 0.6 或 60" },
          maxDrawdown1yMax: { type: "number", description: "近1年最大回撤上限（%）" },
          upDaysRatioMin: { type: "number", description: "上涨天数占比下限（0-1 或百分数）" },
          volatility1yMax: { type: "number", description: "近1年年化波动率上限（%）" },
          scanLimit: { type: "integer", description: "最多分析候选数，默认 500" },
          sortBy: { type: "string", enum: ["stabilityScore", "return1y", "maxDrawdown1y", "percent"], description: "排序字段，默认 stabilityScore（稳定评分）" },
          sortOrder: { type: "string", enum: ["asc", "desc"] },
          limit: { type: "integer", description: "返回条数，默认 20，最大 200" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "match_price_levels",
      description:
        "按条件选出一批候选股票后，逐只读取近 N 个月日 K 线（前复权开/高/低/收），检查历史价格中是否存在指定价格集合，例如 {9.143, 9.168}。用于检索价格历史中包含某些特定价位的股票。默认容差 0.005（兼容 A 股 0.01 元最小变动价位与三位小数价位）；用户未要求放宽时不要反复放宽容差重试，严格匹配为 0 时直接如实报告。",
      parameters: {
        type: "object",
        required: ["levels"],
        properties: {
          levels: {
            type: "array",
            items: { type: "number" },
            description: "需要匹配的价格数字数组，例如 [9.143, 9.168]",
          },
          matchMode: {
            type: "string",
            enum: ["all", "any"],
            description:
              "all 表示所有价位都必须出现（默认，即价格集合是历史价格的子集）；any 表示任一价位出现即可",
          },
          months: {
            type: "number",
            description: "回溯月份数，默认 2",
          },
          tolerance: {
            type: "number",
            description: "价格匹配绝对容差，默认 0.005",
          },
          maxCandidates: {
            type: "integer",
            description: "最多检查的候选股票数量，默认 100，最大 150",
          },
          ...filterProperties,
          percentMin: { type: "number", description: "当日涨跌幅下限（%）" },
          percentMax: { type: "number", description: "当日涨跌幅上限（%）" },
          change60dMin: {
            type: "number",
            description: "近60日涨跌幅下限（%），约等于2个月涨跌幅",
          },
          change60dMax: {
            type: "number",
            description: "近60日涨跌幅上限（%），约等于2个月涨跌幅",
          },
          amountMin: { type: "number", description: "成交额下限（元）" },
          amountMax: { type: "number", description: "成交额上限（元）" },
          turnoverMin: { type: "number", description: "换手率下限（%）" },
          turnoverMax: { type: "number", description: "换手率上限（%）" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "screen_funds",
      description:
        "筛选公募基金（场外基金净值与区间收益排行），支持按基金类型、单位净值、成立年限、近1周/1月/3月/6月/1年收益率范围过滤；需要完整清单时 limit 可传 5000。指定 stableDays 时逐只读取最近 N 个交易日净值，计算区间累计收益、上涨天数比例和最大回撤，用于筛选“过去 N 个交易日/周稳定盈利”的基金。查询历史最大回撤、回撤修复尚未完成、回撤后低位时，使用 drawdownYears、histMaxDrawdownMin、unrepairedOnly、lowPositionMax、currentDrawdownMin 参数逐只分析全部候选基金的历史净值，不要设置 stableDays。",
      parameters: {
        type: "object",
        properties: {
          fundType: {
            type: "string",
            description:
              "基金类型：股票型、混合型、债券型、指数型、QDII、FOF、全部；默认全部。仅在用户明确指定类型时填写",
          },
          keyword: { type: "string", description: "基金代码或名称关键字" },
          navMin: { type: "number", description: "单位净值下限（含）" },
          navMax: { type: "number", description: "单位净值上限（含）" },
          navAbove: {
            type: "number",
            description: "单位净值严格大于该值（不含边界），用于“高于/大于 X 元”",
          },
          navBelow: {
            type: "number",
            description: "单位净值严格小于该值（不含边界），用于“低于/小于 X 元”",
          },
          minAgeYears: {
            type: "integer",
            description:
              "基金成立/存在年限下限（年），如“存在3年/成立满3年”传 3。基于成立日期或近1/2/3年收益数据可得性判断",
          },
          dayPercentMin: { type: "number", description: "最新交易日涨跌幅下限（%）" },
          dayPercentMax: { type: "number", description: "最新交易日涨跌幅上限（%）" },
          return1wMin: { type: "number", description: "近1周收益率下限（%）" },
          return1wMax: { type: "number", description: "近1周收益率上限（%）" },
          return1mMin: { type: "number", description: "近1月收益率下限（%）" },
          return1mMax: { type: "number", description: "近1月收益率上限（%）" },
          return3mMin: { type: "number", description: "近3月收益率下限（%）" },
          return3mMax: { type: "number", description: "近3月收益率上限（%）" },
          return6mMin: { type: "number", description: "近6月收益率下限（%）" },
          return6mMax: { type: "number", description: "近6月收益率上限（%）" },
          return1yMin: { type: "number", description: "近1年收益率下限（%）" },
          return1yMax: { type: "number", description: "近1年收益率上限（%）" },
          stableDays: {
            type: "integer",
            description:
              "仅用于近期稳定盈利分析：交易日数；过去1周≈5、过去2周≈10、过去1个月≈20。查询历史最大回撤/回撤修复时不要传此参数",
          },
          stableReturnMin: {
            type: "number",
            description: "稳定性区间累计收益率下限（%），默认 0（盈利）",
          },
          stableReturnMax: {
            type: "number",
            description: "稳定性区间累计收益率上限（%）",
          },
          positiveRatioMin: {
            type: "number",
            description:
              "区间上涨天数占比下限（0~1 小数，默认 0.7；也兼容百分数如 70）",
          },
          maxDrawdownMax: {
            type: "number",
            description:
              "仅用于近期稳定分析（stableDays>0）的区间最大回撤上限（%），默认 2；不能用于历史最大回撤筛选",
          },
          drawdownYears: {
            type: "integer",
            description:
              "历史回撤统计年数，默认 3；传 0 表示成立以来全部历史。用于历史最大回撤/回撤修复分析",
          },
          histMaxDrawdownMin: {
            type: "number",
            description:
              "近 drawdownYears 年历史最大回撤下限（%），如“最大回撤超过40%”传 40。与近期稳定分析的 maxDrawdownMax 不同",
          },
          histMaxDrawdownMax: {
            type: "number",
            description: "近 drawdownYears 年历史最大回撤上限（%）",
          },
          unrepairedOnly: {
            type: "boolean",
            description:
              "是否只保留回撤修复尚未完成的基金（最新净值仍低于该次最大回撤前的高点）",
          },
          lowPositionMax: {
            type: "number",
            description:
              "低位区间判定：最新净值较回撤低点的反弹幅度上限（%）。如“处于回撤后的低位区间”可传 20",
          },
          currentDrawdownMin: {
            type: "number",
            description:
              "最新净值距最大回撤前高点的当前回撤下限（%），用于要求仍明显低于前高",
          },
          highYears: {
            type: "integer",
            description:
              "历史最高净值统计年数，默认 1；用于“一年范围曾达到1.5以上”等历史高点筛选",
          },
          high1yMin: {
            type: "number",
            description:
              "近 highYears 年历史最高单位净值下限（元）。如“一年曾达到1.5以上”传 highYears=1、high1yMin=1.5；由工具读取真实历史净值计算，不能用代码步骤猜测不存在的字段",
          },
          high1yMax: {
            type: "number",
            description: "近 highYears 年历史最高单位净值上限（元）",
          },
          sortBy: {
            type: "string",
            enum: [
              "day",
              "1w",
              "1m",
              "3m",
              "6m",
              "1y",
              "stableReturn",
              "maxDrawdown",
              "histMaxDrawdown",
              "currentDrawdown",
              "high1y",
              "nav",
            ],
            description:
              "排序字段；历史回撤分析默认按历史最大回撤降序，稳定性分析默认按稳定性与区间收益排序",
          },
          sortOrder: { type: "string", enum: ["asc", "desc"], description: "排序方向，默认 desc" },
          limit: {
            type: "integer",
            description:
              "返回数量，默认 50，最大 5000；需要完整匹配清单或覆盖整个净值区间时请传 5000",
          },
          candidatePool: {
            type: "integer",
            description: "稳定性分析最多检查的候选基金数量，默认 120，最大 160",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_fund_quote",
      description: "查询一只或多只公募基金的最新净值、日涨跌幅、累计净值和净值日期。",
      parameters: {
        type: "object",
        required: ["codes"],
        properties: {
          codes: {
            type: "array",
            items: { type: "string" },
            description: "基金代码数组，如 [\"000001\", \"OF000001\", \"510300\"]",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_stock_quote",
      description: "获取一只或多只股票的实时行情快照（最新价、涨跌幅、最高、最低、昨收）。",
      parameters: {
        type: "object",
        required: ["codes"],
        properties: {
          codes: {
            type: "array",
            items: { type: "string" },
            description: "股票代码数组，例如 [\"SH600519\", \"SZ000651\"]",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_stock_klines",
      description: "获取任意一只股票的日/周/月 K 线数据，最多返回最近 120 条，可用于跨股票、跨周期对比分析。",
      parameters: {
        type: "object",
        required: ["code"],
        properties: {
          code: { type: "string", description: "股票代码，例如 SH600519" },
          period: {
            type: "string",
            enum: ["day", "week", "month"],
            description: "K线周期，默认 day",
          },
          adjust: {
            type: "string",
            enum: ["none", "qfq", "hfq"],
            description: "复权方式：none 不复权（与当前图表默认一致）、qfq 前复权、hfq 后复权，默认 none",
          },
          count: {
            type: "integer",
            description: "返回最近多少条，默认 60，最大 120",
          },
        },
      },
    },
  },
];

const chartExtraTools: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "get_chart_klines",
      description:
        "获取当前蜡烛图（当前股票、周期、复权方式、当前图表区间）内的 K 线明细，含 MA5/MA10/MA20/MA60。可按日期区间取数或分页获取更早/更晚的数据，用于分析当前图表任意时间段。",
      parameters: {
        type: "object",
        properties: {
          from: {
            type: "string",
            description: "开始日期 YYYY-MM-DD，可选，限定当前图表区间内",
          },
          to: {
            type: "string",
            description: "结束日期 YYYY-MM-DD，可选，限定当前图表区间内",
          },
          limit: {
            type: "integer",
            description: "返回区间内最近多少根，默认 120，最大 300",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_watchlist",
      description: "获取用户当前自选列表中的股票代码、名称及最新行情。",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
];

async function executeMatchPriceLevels(
  args: Record<string, unknown>,
  hooks?: MatchExecutionHooks
) {
  const rawLevels = Array.isArray(args.levels) ? args.levels : [];
  const levels = Array.from(
    new Set(
      rawLevels
        .map((item) => Number(item))
        .filter((item) => Number.isFinite(item) && item > 0)
    )
  ).slice(0, 10);

  if (levels.length === 0) {
    throw new StockInputError("levels 必须是非空的价格数字数组");
  }

  const monthsRaw = numArg(args.months) ?? 2;
  const months = Math.min(24, Math.max(1, monthsRaw));
  const toleranceRaw = numArg(args.tolerance) ?? 0.005;
  // 三位小数价位按 A 股 0.01 元最小变动价位匹配，至少使用半个最小变动价位容差
  const subCentTolerance = levels.some(
    (level) => Math.abs(level * 100 - Math.round(level * 100)) > 1e-6
  )
    ? 0.005
    : 0;
  const tolerance = Math.min(
    1,
    Math.max(0, toleranceRaw, subCentTolerance)
  );
  const matchMode = args.matchMode === "any" ? "any" : "all";
  const maxCandidatesRaw = numArg(args.maxCandidates) ?? 100;
  const maxCandidates = Math.min(
    150,
    Math.max(10, Math.floor(maxCandidatesRaw))
  );
  const from = new Date(Date.now() - months * 30.4375 * 86400000)
    .toISOString()
    .slice(0, 10);
  const to = new Date().toISOString().slice(0, 10);
  const filters = extractScreenArgs(args);
  filters.sortBy = filters.sortBy || "percent";
  filters.sortOrder = "desc";
  filters.limit = maxCandidates;

  const screened = await screenStocks(filters);
  const candidates = screened.items;
  let failedCount = 0;
  let checkedCount = 0;
  let matchedCount = 0;
  hooks?.onStart?.(candidates.length);

  const minDistanceToLevel = (
    rows: Array<{ open: number; high: number; low: number; close: number }>,
    level: number
  ) => {
    let minDistance = Number.POSITIVE_INFINITY;

    for (const row of rows) {
      for (const field of ["close", "high", "low", "open"] as const) {
        const distance = Math.abs(row[field] - level);

        if (distance < minDistance) {
          minDistance = distance;
        }
      }
    }

    return minDistance;
  };

  const findByLevel = (
    rows: Array<{
      date: string;
      open: number;
      high: number;
      low: number;
      close: number;
    }>,
    level: number
  ): LevelMatchDetail | null => {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];

      for (const field of ["close", "high", "low", "open"] as const) {
        const value = row[field];

        if (Math.abs(value - level) <= tolerance) {
          return { level, date: row.date, field, value };
        }
      }
    }

    return null;
  };

  const results = await mapLimit(candidates, 6, async (item) => {
    if (hooks?.signal?.aborted) {
      checkedCount += 1;
      hooks?.onProgress?.(checkedCount, candidates.length, matchedCount);
      return null;
    }

    try {
      // 不复权接口稳定且不限频，先用它做粗筛；仅对接近目标价位的候选再请求前复权数据核对
      let rawRows: Array<{
        date: string;
        open: number;
        high: number;
        low: number;
        close: number;
      }> = [];

      try {
        rawRows = await fetchKlines(item.code, {
          period: "day",
          adjust: "none",
          from,
          to,
        });
      } catch {
        rawRows = [];
      }

      const nearThreshold = (level: number) => Math.max(0.05, level * 0.02);
      const isNearCandidate =
        rawRows.length === 0
          ? true
          : matchMode === "all"
            ? levels.every(
                (level) =>
                  minDistanceToLevel(rawRows, level) <= nearThreshold(level)
              )
            : levels.some(
                (level) =>
                  minDistanceToLevel(rawRows, level) <= nearThreshold(level)
              );

      if (!isNearCandidate) {
        return null;
      }

      let rows = rawRows;

      try {
        const adjustedRows = await fetchKlines(item.code, {
          period: "day",
          adjust: "qfq",
          from,
          to,
        });

        if (adjustedRows.length > 0) {
          rows = adjustedRows;
        }
      } catch {
        // 前复权接口限频或不可用时，退回不复权数据继续匹配
      }

      if (rows.length === 0) {
        failedCount += 1;
        return null;
      }

      const matchedLevels: LevelMatchDetail[] = [];

      for (const level of levels) {
        const found = findByLevel(rows, level);

        if (found) {
          matchedLevels.push(found);
        }
      }

      const qualifies =
        matchMode === "all"
          ? matchedLevels.length === levels.length
          : matchedLevels.length > 0;

      if (!qualifies) {
        return null;
      }

      const match: LevelMatchItem = {
        code: item.code,
        name: item.name,
        market: item.market,
        price: item.price,
        percent: item.percent,
        change60d: item.change60d,
        matchedLevels: matchedLevels.sort((a, b) => a.level - b.level),
        barsChecked: rows.length,
      };

      matchedCount += 1;
      hooks?.onMatch?.(match);
      return match;
    } catch {
      failedCount += 1;
      return null;
    } finally {
      checkedCount += 1;
      hooks?.onProgress?.(checkedCount, candidates.length, matchedCount);
    }
  });

  const matches = results.filter(
    (item): item is LevelMatchItem => item !== null
  );

  return {
    months,
    from,
    to,
    levels,
    matchMode,
    tolerance,
    adjust: "qfq",
    candidateTotal: screened.total,
    checked: candidates.length,
    truncated: screened.total > candidates.length,
    failedCount,
    matchedCount: matches.length,
    matches,
  };
}

type ToolExecution = {
  result: unknown;
  summary: string;
};

type ChartRuntimeRow = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  ma5: number | null;
  ma10: number | null;
  ma20: number | null;
  ma60: number | null;
  nav?: number;
  accumulatedNav?: number | null;
  changePercent?: number | null;
};

type ChartRuntime = {
  code: string;
  period: KlinePeriod;
  adjust: KlineAdjust;
  from?: string;
  to?: string;
  rows: ChartRuntimeRow[];
  assetType?: "stock" | "fund";
};

async function executeTool(
  name: string,
  args: Record<string, unknown>,
  chartCtx?: ChartRuntime,
  toolHooks?: {
    match?: MatchExecutionHooks;
    fund?: FundScreenHooks;
    stable?: StableStockHooks;
  }
): Promise<ToolExecution> {
  if (name === "screen_stocks") {
    const result = await screenStocks(extractScreenArgs(args));
    const market = await getMarketStatus();
    return {
      result: {
        total: result.total,
        updatedAt: result.updatedAt,
        dataDate: market.latestTradingDate,
        marketPhase: market.phase,
        items: result.items.map(compactSnapshot),
      },
      summary: `筛选命中 ${result.total} 只，返回 ${result.items.length} 只`,
    };
  }

  if (name === "search_glossary") {
    const query = String(args.query ?? "").trim();
    const limitValue = Math.min(20, Math.max(1, Math.floor(numArg(args.limit) ?? 5)));
    const items = searchGlossary(query, limitValue);
    return {
      result: {
        total: items.length,
        query,
        items: items.map((entry) => ({
          term: entry.term,
          definition: entry.definition,
          aliases: entry.aliases,
        })),
      },
      summary:
        items.length > 0
          ? `词汇库命中 ${items.length} 条：${items.map((entry) => entry.term).join("、")}`
          : "词汇库未命中",
    };
  }

  if (name === "screen_stable_stocks") {
    const result = await screenStableStocks(args, toolHooks?.stable);
    const market = await getMarketStatus();
    return {
      result: {
        total: result.total,
        checked: result.checked,
        failedCount: result.failedCount,
        updatedAt: result.updatedAt,
        dataDate: market.latestTradingDate,
        marketPhase: market.phase,
        filters: result.filters,
        items: result.items,
      },
      summary: `稳定分析 ${result.checked} 只候选，命中 ${result.total} 只，返回 ${result.items.length} 只`,
    };
  }

  if (name === "screen_funds") {
    const result = await screenFunds(args, toolHooks?.fund);
    const market = await getMarketStatus();
    return {
      result: {
        dataDate: result.dataDate || market.latestTradingDate,
        marketPhase: market.phase,
        total: result.total,
        candidatesChecked: result.candidatesChecked,
        failedCount: result.failedCount,
        truncated: result.truncated,
        filters: result.filters,
        items: result.items.map((item) => ({
          fmtCode: item.assetCode ?? `OF${item.code}`,
          code: item.code,
          assetCode: item.assetCode ?? `OF${item.code}`,
          market: item.market ?? "OF",
          name: item.name,
          type: item.type,
          category: item.category,
          exchangeTraded: Boolean(item.exchangeTraded),
          money: Boolean(item.money),
          date: item.date,
          nav: item.nav,
          dayPercent: item.dayPercent,
          return1w: item.return1w,
          return1m: item.return1m,
          return3m: item.return3m,
          return6m: item.return6m,
          return1y: item.return1y,
          sevenDayYield: item.sevenDayYield ?? null,
          tenThousandYield: item.tenThousandYield ?? null,
          stableReturn:
            item.tradingDays > 0 ? Number(item.periodReturn.toFixed(2)) : null,
          positiveDays: item.positiveDays,
          tradingDays: item.tradingDays,
          maxDrawdown: Number(item.maxDrawdown.toFixed(2)),
          histMaxDrawdown:
            item.histMaxDrawdown !== undefined
              ? Number(item.histMaxDrawdown.toFixed(2))
              : null,
          currentDrawdown:
            item.currentDrawdown !== undefined
              ? Number(item.currentDrawdown.toFixed(2))
              : null,
          recoveryFromTrough:
            item.recoveryFromTrough !== undefined
              ? Number(item.recoveryFromTrough.toFixed(2))
              : null,
          drawdownPeakDate: item.drawdownPeakDate ?? null,
          drawdownTroughDate: item.drawdownTroughDate ?? null,
          repaired: item.repaired ?? null,
          highYears: item.highYears ?? null,
          highNav: item.highNav ?? null,
          highDate: item.highDate ?? null,
          high1y: item.high1y ?? (item.highNav !== undefined ? Number(item.highNav.toFixed(4)) : null),
          periodReturn:
            item.currentDrawdown !== undefined
              ? Number((-item.currentDrawdown).toFixed(2))
              : item.highNav !== undefined
                ? Number(item.periodReturn.toFixed(2))
                : null,
          note: item.note,
        })),
      },
      summary:
        `基金筛选命中 ${result.total} 只，返回 ${result.items.length} 只` +
        (result.filters.stableDays
          ? `，逐只分析 ${result.candidatesChecked} 只净值`
          : result.filters.histMaxDrawdownMin !== undefined ||
              result.filters.unrepairedOnly ||
              result.filters.lowPositionMax !== undefined ||
              result.filters.currentDrawdownMin !== undefined ||
              result.filters.high1yMin !== undefined ||
              result.filters.high1yMax !== undefined
            ? `，逐只分析 ${result.candidatesChecked} 只历史净值`
            : ""),
    };
  }

  if (name === "get_fund_quote") {
    const rawCodes = Array.isArray(args.codes) ? args.codes : [];
    const codes: string[] = [];

    for (const raw of rawCodes.slice(0, 20)) {
      const value = String(raw ?? "").trim().toUpperCase();
      const normalized = /^\d{6}$/.test(value) ? `OF${value}` : value;

      if (isFundWatchCode(normalized)) {
        codes.push(normalized);
      }
    }

    if (codes.length === 0) {
      throw new StockInputError("codes 不能为空，请传入 6 位基金代码");
    }

    const quoteMap = await fetchQuotesFast(codes);
    return {
      result: {
        items: codes.map((code) => {
          const quote = quoteMap[code]?.quote ?? null;
          return {
            code,
            name: quote?.name ?? code,
            nav: quote?.now ?? null,
            accumulatedNav: quote?.accumulatedNav ?? null,
            navDate: quote?.navDate ?? quote?.timestamp ?? null,
            dayPercent:
              quote &&
              !quote.moneyFund &&
              quote.percent !== null &&
              quote.percent !== undefined
                ? quote.percent * 100
                : null,
            fundType: quote?.fundType ?? "",
            moneyFund: Boolean(quote?.moneyFund),
            sevenDayYield: quote?.sevenDayYield ?? null,
            tenThousandYield: quote?.tenThousandYield ?? null,
            error: quoteMap[code]?.error ?? null,
          };
        }),
      },
      summary: `获取 ${codes.length} 只基金最新净值`,
    };
  }

  if (name === "match_price_levels") {
    const result = await executeMatchPriceLevels(args, toolHooks?.match);
    return {
      result,
      summary: `检查 ${result.checked} 只候选，匹配 ${result.matchedCount} 只`,
    };
  }

  if (name === "get_stock_quote") {
    const rawCodes = Array.isArray(args.codes) ? args.codes : [];
    const codes = rawCodes
      .slice(0, 20)
      .map((item) => normalizeStockCode(String(item)));

    if (codes.length === 0) {
      throw new StockInputError("codes 不能为空");
    }

    const quoteMap = await fetchQuotesFast(codes);
    return {
      result: {
        items: codes.map((code) => ({
          code,
          quote: quoteMap[code]?.quote ?? null,
          error: quoteMap[code]?.error ?? null,
        })),
      },
      summary: `获取 ${codes.length} 只实时行情`,
    };
  }

  if (name === "get_stock_klines") {
    const code = normalizeStockCode(String(args.code ?? ""));
    const periodRaw = strArg(args.period);
    const period: KlinePeriod =
      periodRaw === "week" || periodRaw === "month" ? periodRaw : "day";
    const adjustRaw = strArg(args.adjust);
    const adjust: KlineAdjust =
      adjustRaw === "qfq" || adjustRaw === "hfq" ? adjustRaw : "none";
    const countRaw = numArg(args.count) ?? 60;
    const count = Math.min(120, Math.max(5, Math.floor(countRaw)));
    const rows = await fetchKlines(code, { period, adjust });
    const recent = rows.slice(-count).map((row) => ({
      date: row.date,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume ?? null,
    }));

    return {
      result: { code, period, adjust, count: recent.length, rows: recent },
      summary: `获取 ${code} 最近 ${recent.length} 根${period === "day" ? "日" : period === "week" ? "周" : "月"}K线`,
    };
  }

  if (name === "get_chart_klines") {
    if (!chartCtx) {
      throw new StockInputError("当前没有可用的图表上下文");
    }

    const from = strArg(args.from);
    const to = strArg(args.to);
    const limitRaw = numArg(args.limit) ?? 120;
    const limit = Math.min(300, Math.max(1, Math.floor(limitRaw)));
    const filtered = chartCtx.rows.filter(
      (row) =>
        (!from || row.date >= from) && (!to || row.date <= to)
    );
    const rows = filtered.slice(-limit);

    return {
      result: {
        code: chartCtx.code,
        assetType: chartCtx.assetType ?? "stock",
        period: chartCtx.period,
        adjust: chartCtx.adjust,
        chartRange: `${chartCtx.from ?? "最早"} ~ ${chartCtx.to ?? "最新"}`,
        matchedCount: filtered.length,
        returnedCount: rows.length,
        rows,
      },
      summary:
        chartCtx.assetType === "fund"
          ? `读取当前基金净值 ${rows.length} 条（区间共 ${filtered.length} 条）`
          : `读取当前图表 ${rows.length} 根 K 线（区间共 ${filtered.length} 根）`,
    };
  }

  if (name === "get_watchlist") {
    const { rows } = await query<{ code: string; name: string }>(
      "SELECT code, name FROM watchlist_items ORDER BY id ASC"
    );

    return {
      result: { items: rows },
      summary: `读取自选列表 ${rows.length} 只`,
    };
  }

  throw new StockInputError(`未知工具：${name}`);
}

function toAiItem(item: {
  code: string;
  name: string;
  market?: string;
  price?: number | null;
  percent?: number | null;
  change60d?: number | null;
  note?: string;
}): AiSearchItem {
  return {
    code: item.code,
    name: item.name || item.code,
    market: item.market || item.code.slice(0, 2),
    price: item.price ?? null,
    percent: item.percent ?? null,
    change60d: item.change60d ?? null,
    ...(item.note ? { note: item.note } : {}),
  };
}

function levelMatchToAiItem(
  match: LevelMatchItem,
  months: number
): AiSearchItem {
  const fieldMap: Record<string, string> = {
    close: "收盘",
    high: "最高",
    low: "最低",
    open: "开盘",
  };
  const note =
    match.matchedLevels.length > 0
      ? `近${months}个月出现：` +
        match.matchedLevels
          .map(
            (entry) =>
              `${entry.level}（${entry.date} ${
                fieldMap[entry.field] ?? entry.field
              } ${entry.value}）`
          )
          .join("、")
      : undefined;

  return toAiItem({
    code: match.code,
    name: match.name,
    market: match.market,
    price: match.price,
    percent: match.percent,
    change60d: match.change60d,
    note,
  });
}

function collectToolItems(
  toolName: string,
  result: unknown,
  store: Map<string, AiSearchItem>
): void {
  if (!result || typeof result !== "object") {
    return;
  }

  const record = result as Record<string, unknown>;

  if (
    (toolName === "screen_stocks" || toolName === "screen_stable_stocks") &&
    Array.isArray(record.items)
  ) {
    for (const raw of record.items as Array<Record<string, unknown>>) {
      const code = typeof raw.code === "string" ? raw.code : "";

      if (!code) {
        continue;
      }

      if (!store.has(code)) {
        store.set(
          code,
          toAiItem({
            code,
            name: String(raw.name ?? code),
            market: String(raw.market ?? ""),
            price: numArg(raw.price) ?? null,
            percent: numArg(raw.percent) ?? null,
            change60d: numArg(raw.change60d) ?? null,
            note: strArg(raw.note),
          })
        );
      }
    }
  }

  if (toolName === "screen_funds" && Array.isArray(record.items)) {
    for (const raw of record.items as Array<Record<string, unknown>>) {
      const fundCode = String(raw.code ?? "").trim();
      const assetCode = strArg(raw.assetCode);
      const code = assetCode || (fundCode ? `OF${fundCode}` : "");
      const name = String(raw.name ?? code);
      const stableReturn = numArg(raw.stableReturn);
      const marketRaw = strArg(raw.market);
      const market = code.startsWith("OF")
        ? "OF"
        : marketRaw === "SH" || marketRaw === "SZ"
          ? marketRaw
          : code.startsWith("SH")
            ? "SH"
            : "SZ";

      if (!code) {
        continue;
      }

      store.set(
        code,
        toAiItem({
          code,
          name,
          market,
          price: numArg(raw.nav) ?? null,
          percent: numArg(raw.dayPercent) ?? null,
          change60d:
            stableReturn !== null && stableReturn !== undefined
              ? stableReturn
              : (numArg(raw.periodReturn) ?? numArg(raw.return1m) ?? null),
          note: strArg(raw.note),
        })
      );
    }
  }

  if (toolName === "get_fund_quote" && Array.isArray(record.items)) {
    for (const raw of record.items as Array<Record<string, unknown>>) {
      const code = String(raw.code ?? "").trim();

      if (!code || !isFundWatchCode(code)) {
        continue;
      }

      const nav = numArg(raw.nav) ?? null;
      const dayPercent = numArg(raw.dayPercent) ?? null;
      const navDate = strArg(raw.navDate);

      if (!store.has(code)) {
        store.set(
          code,
          toAiItem({
            code,
            name: String(raw.name ?? code),
            market: "OF",
            price: nav,
            percent: dayPercent,
            change60d: null,
            note: navDate ? `净值日期 ${navDate}` : undefined,
          })
        );
      }
    }
  }

  if (toolName === "match_price_levels" && Array.isArray(record.matches)) {
    const months = numArg(record.months) ?? 2;

    for (const raw of record.matches as Array<Record<string, unknown>>) {
      const code = typeof raw.code === "string" ? raw.code : "";

      if (!code) {
        continue;
      }

      const matched = Array.isArray(raw.matchedLevels)
        ? (raw.matchedLevels as Array<Record<string, unknown>>)
        : [];
      const note =
        matched.length > 0
          ? `近${months}个月出现：` +
            matched
              .map((entry) => {
                const fieldMap: Record<string, string> = {
                  close: "收盘",
                  high: "最高",
                  low: "最低",
                  open: "开盘",
                };
                const field = String(entry.field ?? "");
                return `${entry.level}（${entry.date} ${
                  fieldMap[field] ?? field
                } ${entry.value}）`;
              })
              .join("、")
          : undefined;
      const existing = store.get(code);
      store.set(
        code,
        toAiItem({
          code,
          name: String(raw.name ?? existing?.name ?? code),
          market: String(raw.market ?? existing?.market ?? ""),
          price: numArg(raw.price) ?? existing?.price ?? null,
          percent: numArg(raw.percent) ?? existing?.percent ?? null,
          change60d: numArg(raw.change60d) ?? existing?.change60d ?? null,
          note,
        })
      );
    }
  }

  if (toolName === "get_stock_quote" && Array.isArray(record.items)) {
    for (const raw of record.items as Array<Record<string, unknown>>) {
      const code = typeof raw.code === "string" ? raw.code : "";
      const quote = raw.quote as Record<string, unknown> | null | undefined;

      if (!code || !quote) {
        continue;
      }

      if (!store.has(code)) {
        store.set(
          code,
          toAiItem({
            code,
            name: String(quote.name ?? code),
            market: code.slice(0, 2),
            price: numArg(quote.now) ?? null,
            percent: numArg(quote.percent) ?? null,
            change60d: null,
          })
        );
      }
    }
  }
}

const systemPrompt = `你是 TDQT（TalkDuo Quantitative Trading）的股票与基金检索助手。你可以调用内置接口获取真实数据并给出结果；基金数据通过 AkShare 接入，覆盖全市场公募基金目录（约 3.1 万只，含股票型/混合型/债券型/指数型/QDII/FOF/货币型及场内 ETF/LOF）、开放式基金与货币基金排行、最新净值和完整历史净值。
可用工具：
- screen_stocks：按条件筛选全市场 A 股最新交易日行情快照（最新价、当日涨跌幅、振幅、近60日涨跌幅[约2个月涨跌幅]、年初至今涨跌幅、成交量、成交额、换手率、市盈率、市净率、市值等）。
- match_price_levels：先按条件筛选候选股，再逐只检查近 N 个月日K线（前复权）中是否出现指定价格集合，例如 {9.143, 9.168}。
- screen_funds：筛选公募基金，支持基金类型、净值、近1周/1月/3月/6月/1年收益率范围，以及稳定盈利分析（stableDays 指定交易日数，逐只分析近期净值：区间累计收益、上涨天数比例、最大回撤）。
- get_fund_quote：查询一只或多只基金最新净值、日涨跌幅、净值日期。
- get_stock_quote：查询个股快照行情。
- get_stock_klines：查询 K 线。
- search_glossary：检索本地金融词汇库，返回术语原文定义；用户询问“什么是/MACD/市盈率/区别”等术语问题时优先调用。

规则：
1. 必须调用工具获取数据，禁止编造股票、价格或涨跌幅。
2. “涨度/涨幅在2到3之间”按百分比理解；2个月涨跌幅用 change60dMin=2、change60dMax=3（60日涨跌幅）。
3. 用户提到历史价格集合子集（如存在子集合 {9.143, 9.168}）时，调用 match_price_levels，把数值数组传给 levels，时间范围传给 months，默认 matchMode=all，并把涨跌幅等条件一起传入。
4. 若候选过多可缩小条件；若严格匹配结果为 0，直接如实说明未找到匹配股票，不要反复放宽容差或重复调用同一工具；如确需放宽条件，最多再试 1 次并在回答中明确说明实际执行的容差、条件、数据时间和结果数量。
5. 最终用中文简洁回答，列出匹配股票的代码、名称、最新价、涨跌幅和匹配说明；不要给出投资建议。
6. 回答行情数据时必须写明数据对应的最新交易日，休市时不要使用“实时行情”等表述；涨跌幅、换手率等均为最新交易日数据。
7. 用户提到基金、净值、基民、ETF 联接等基金相关检索时，必须调用 screen_funds 或 get_fund_quote；不要声称没有基金数据接口或不能筛选基金。
8. 基金稳定性/稳定盈利查询：将“过去 N 周”换算为交易日传入 stableDays（1周≈5、2周≈10、1个月≈20），默认 stableReturnMin=0、positiveRatioMin=0.7、maxDrawdownMax=2；用户有明确收益区间、回撤或上涨天数要求时按其调整。回答需说明稳定性的判定口径（区间累计收益、上涨天数比例、最大回撤）和净值截止日期。
9. 基金区间收益、类型筛选使用 screen_funds 的 return1w/1m/3m/6m/1y 等参数；场外基金只有最新公布净值而非盘中实时估值，不要编造实时估值。
10. 货币基金没有单位净值走势，展示 7 日年化收益率与万份收益；场内 ETF/LOF 以 SH/SZ 代码展示并沿用股票实时行情。
11. 用户要求“成立/存在 N 年以上”时，必须给 screen_funds 传 minAgeYears=N（基于成立日期或近 N 年收益数据可得性判断，回答中需说明该口径，不要声称无法筛选）。
12. 用户要求完整清单或宽泛条件（如单位净值低于1元、0.1-0.9元、某一类型全部基金）时，必须将 screen_funds 的 limit 设为 5000 以返回全部匹配项，不得只取前100只示例；回答中说明匹配总数、单位净值范围和筛选口径，完整列表已在检索页展示。但用户明确要求“超过N条只列M条/最多M条/只列M条”时必须传 limit=M，仍完整执行筛选但仅输出 M 条，并在回答中说明总命中数与仅列条数。
13. 单位净值严格边界：低于/小于 X 元使用 navBelow=X，高于/大于 X 元使用 navAbove=X，X 到 Y 元区间使用 navMin/navMax。“低于1元”必须传 navBelow=1，不能传 navMax=1，避免净值恰好等于1元的货币基金混入。
14. 历史最大回撤/回撤修复/低位查询：必须使用 screen_funds 的历史回撤参数，禁止设置 stableDays（那会变成近期稳定盈利分析，稳定分析里的 maxDrawdown 只是近N日回撤，不能当作历史最大回撤）。参数映射：“最大回撤/回撤指数/撤回指数达到、超过、大于、X%以上、X%朝上”统一传 histMaxDrawdownMin=X，并传 drawdownYears（默认近3年，用户说成立以来传 0）；“回撤修复尚未完成/未修复/未爬升”传 unrepairedOnly=true；“处于回撤后的低位区间/回撤后未爬升”传 lowPositionMax=20（当前净值较回撤低点反弹不超过20%，可按语境调整），可配合 currentDrawdownMin；“成立满3年/存在3年”传 minAgeYears=3；“最新单位净值低于1元”传 navBelow=1；“如果超出N条则只列出M条/最多M条”传 limit=M。回答必须列出历史最大回撤、回撤区间日期、当前距峰值回撤、较低点反弹幅度、是否修复和最新净值日期，说明口径是近 drawdownYears 年历史净值口径；不得用近10日回撤数值冒充历史最大回撤。
15. 历史最高净值筛选（如“单位净值<=1，过去一年曾达到1.5以上”）：必须使用 screen_funds 的 highYears / high1yMin / high1yMax 参数，禁止使用 code 代码模板猜测行内不存在的 navHigh1y 等字段；最新净值条件用 navMax（<=、不超过）或 navBelow（严格小于）。用户说“找N个/要N只”时 limit=N。回答需说明区间最高净值、最高净值日期、最新净值与日期。
16. 股票“过去1年涨幅比较稳定/稳健上涨”必须使用 screen_stable_stocks，由工具读取真实近1年日K线计算 return1y、positiveMonthsRatio、upDaysRatio、maxDrawdown1y、volatility1y、stabilityScore；禁止用 code 模板猜测 return1y/volatility1y 等不存在的快照字段，也不得回退为按当日涨幅 percent 排序。“创新板块/创新板”传 board="chinext,star"（创业板+科创板）；排除 ST 传 excludeSt=true；“价格在5-8元”传 priceMin=5、priceMax=8；“找20个/要20只”传 limit=20；默认 sortBy="stabilityScore"、return1yMin=0。回答必须给出近1年涨幅、上涨月份占比、最大回撤、波动率与稳定评分口径。
17. 用户询问术语/指标/名词含义（如“MACD是什么”“市盈率是什么意思”“A股和B股区别”）时，必须调用 search_glossary 获取本地词汇库原文后回答；不得编造词条定义，若词库未收录则明确说明并给出通用解释。术语检索不返回股票/基金列表，回答直接展示在空结果说明中。`;

function isTodayIntradayQuery(userQuery: string): boolean {
  if (/(?:基金|净值)/.test(userQuery)) {
    return false;
  }

  const mentionsToday = /(?:今日|今天|当天|当日)/.test(userQuery);
  const mentionsIntradayMetric =
    /(?:涨幅|涨跌幅|涨跌|换手率|换手|振幅|成交量|成交额|量比|最新价|现价|涨停|跌停|开盘|收盘)/.test(
      userQuery
    );
  return mentionsToday && mentionsIntradayMetric;
}

function createBatchEmitter<T>(
  emit: (batch: T[]) => void,
  onEach?: (item: T) => void
): { push: (item: T) => void } {
  let pending: T[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastFlush = Date.now();

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending.length > 0) {
      const batch = pending;
      pending = [];
      emit(batch);
    }
    lastFlush = Date.now();
  };

  return {
    push(item) {
      onEach?.(item);
      pending.push(item);
      if (pending.length >= 20 || Date.now() - lastFlush >= 250) {
        flush();
      } else if (!timer) {
        timer = setTimeout(() => {
          timer = null;
          flush();
        }, 250);
        timer.unref?.();
      }
    },
  };
}

async function runAiSearchLegacy(
  userQuery: string,
  progress?: AiSearchProgress
): Promise<AiSearchResult> {
  const settings = await getAiSettings();

  if (!isAiConfigured(settings)) {
    throw new StockInputError("请先在「设置」页配置 AI 接口（兼容 OpenAI）");
  }

  const market = await getMarketStatus();

  if (isTodayIntradayQuery(userQuery) && market.phase !== "trading") {
    const closedText =
      market.phase === "preopen"
        ? `今日（${market.today}，${market.weekday}）尚未开盘，暂无当日行情数据`
        : `今日（${market.today}，${market.weekday}）A 股休市，没有当日行情数据`;
    const answer =
      `${closedText}，无法按“今日涨幅/换手率”等当日指标筛选股票。` +
      `最新交易日为 ${market.latestTradingDate}；如需按最近交易日筛选，请将“今日”改为“${market.latestTradingDate}”或“最近交易日”。`;
    const step: AiSearchStep = {
      tool: "market_status",
      summary:
        market.phase === "preopen"
          ? `今日尚未开盘，最新交易日 ${market.latestTradingDate}`
          : `今日休市，最新交易日 ${market.latestTradingDate}`,
    };
    progress?.onSteps?.([step]);
    return { answer, items: [], steps: [step] };
  }

  const marketContext =
    `当前日期：${market.today}（${market.weekday}），市场状态：` +
    `${market.phase === "trading" ? "交易中/当日行情可用" : market.phase === "preopen" ? "尚未开盘" : "休市"}，` +
    `行情快照对应的最新交易日：${market.latestTradingDate}。` +
    "涨跌幅、换手率、成交量、市值等快照数据均属于该最新交易日，回答时必须注明数据交易日，不要将历史交易日数据冒充“今日”数据。";
  const messages: ChatMessage[] = [
    { role: "system", content: `${systemPrompt}\n\n${marketContext}` },
    { role: "user", content: userQuery },
  ];
  const steps: AiSearchStep[] = [];
  const stockStore = new Map<string, AiSearchItem>();
  let matchCalled = false;

  const checkAborted = () => {
    if (progress?.signal?.aborted) {
      throw new StockInputError("检索任务已取消");
    }
  };
  const emitItems = (mode: "replace" | "append" = "replace") => {
    progress?.onItems?.(
      Array.from(stockStore.values()).slice(0, 5000),
      mode
    );
  };
  const pushStep = (step: AiSearchStep) => {
    steps.push(step);
    progress?.onSteps?.([...steps]);
  };

  for (let iteration = 0; iteration < 6; iteration += 1) {
    checkAborted();
    progress?.onStage?.(
      iteration === 0
        ? "AI 正在理解需求并规划检索..."
        : matchCalled
          ? "AI 正在核对匹配结果..."
          : "AI 正在分析检索结果..."
    );

    const message = await chatCompletionStream(settings, messages, aiTools, {
      signal: progress?.signal,
    });
    checkAborted();
    const toolCalls = Array.isArray(message.tool_calls)
      ? message.tool_calls
      : [];

    if (toolCalls.length === 0) {
      const answer = (message.content || "").trim() || "检索已完成。";
      return {
        answer,
        items: Array.from(stockStore.values()).slice(0, 5000),
        steps,
      };
    }

    messages.push({
      role: "assistant",
      content: message.content ?? null,
      tool_calls: toolCalls,
    });

    for (const call of toolCalls) {
      checkAborted();
      const toolName = call.function?.name || "";
      let args: Record<string, unknown> = {};
      let toolOutput: unknown;
      let summary = "";

      try {
        const parsed = JSON.parse(call.function?.arguments || "{}");
        args =
          parsed && typeof parsed === "object"
            ? (parsed as Record<string, unknown>)
            : {};
      } catch {
        args = {};
      }

      if (toolName === "screen_stocks") {
        progress?.onStage?.("正在筛选全市场股票...");
      } else if (toolName === "screen_funds") {
        progress?.onStage?.("正在筛选基金并分析近期净值...");
      } else if (toolName === "match_price_levels") {
        progress?.onStage?.("正在筛选候选股票...");
      } else {
        progress?.onStage?.(`正在调用接口 ${toolName} 获取数据...`);
      }

      const matchMonths = Math.min(
        24,
        Math.max(1, numArg(args.months) ?? 2)
      );
      const matchHooks: MatchExecutionHooks | undefined =
        toolName === "match_price_levels"
          ? {
              signal: progress?.signal,
              onStart: (candidateCount) => {
                progress?.onStage?.(
                  `正在逐只检查 ${candidateCount} 只候选股票的历史 K 线...`
                );
              },
              onProgress: (checked, total, matched) => {
                if (checked === total || checked % 5 === 0) {
                  progress?.onStage?.(
                    `正在检查候选股票 ${checked}/${total}，已匹配 ${matched} 只`
                  );
                }
              },
              onMatch: (match) => {
                const item = levelMatchToAiItem(match, matchMonths);
                stockStore.set(item.code, item);
                progress?.onItems?.([item], "append");
              },
            }
          : undefined;

      const legacyFundStream = createBatchEmitter<AiSearchItem>((batch) => {
        for (const item of batch) stockStore.set(item.code, item);
        progress?.onItems?.(batch, "append");
      });

      const fundHooks: FundScreenHooks | undefined =
        toolName === "screen_funds"
          ? {
              signal: progress?.signal,
              onProgress: (checked, totalCount, matched) => {
                if (checked === totalCount || checked % 10 === 0) {
                  const labels =
                    args.high1yMin !== undefined ||
                    args.high1yMax !== undefined
                      ? "正在分析基金历史最高净值"
                      : args.histMaxDrawdownMin !== undefined ||
                          args.unrepairedOnly ||
                          args.lowPositionMax !== undefined ||
                          args.currentDrawdownMin !== undefined ||
                          args.drawdownYears !== undefined
                        ? "正在分析基金历史净值回撤"
                        : "正在分析基金近期净值";
                  progress?.onStage?.(
                    `${labels} ${checked}/${totalCount}，已匹配 ${matched} 只`
                  );
                }
              },
              onMatch: (match) => {
                const item = workflowRowsToAiItems([
                  match as unknown as WorkflowRow,
                ])[0];
                if (item) legacyFundStream.push(item);
              },
            }
          : undefined;

      try {
        const execution = await executeTool(toolName, args, undefined, {
          match: matchHooks,
          fund: fundHooks,
        });
        toolOutput = execution.result;
        summary = execution.summary;
        if (toolName === "match_price_levels") {
          matchCalled = true;
        }
        collectToolItems(toolName, toolOutput, stockStore);
        emitItems("replace");
      } catch (error) {
        if (progress?.signal?.aborted) {
          throw new StockInputError("检索任务已取消");
        }

        toolOutput = { error: aiMessage(error) };
        summary = `调用失败：${aiMessage(error)}`;
      }

      pushStep({ tool: toolName, summary });

      const serialized = JSON.stringify(toolOutput);
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content:
          serialized.length > 14000
            ? `${serialized.slice(0, 14000)}...(已截断)`
            : serialized,
      });
    }
  }

  return {
    answer:
      "AI 调用工具次数已达到上限。请尝试补充更明确的条件（如市场、价格区间、涨跌幅范围、时间范围）。",
    items: Array.from(stockStore.values()).slice(0, 5000),
    steps,
  };
}


const workflowToolOps = [
  "screen_stocks",
  "search_glossary",
  "screen_stable_stocks",
  "match_price_levels",
  "screen_funds",
  "get_fund_quote",
  "get_stock_quote",
  "get_stock_klines",
  "get_watchlist",
];

function workflowToolRows(result: Record<string, unknown>): WorkflowRow[] {
  const pickArray = (key: string) =>
    Array.isArray(result[key])
      ? (result[key] as Array<Record<string, unknown>>)
      : null;
  const items = pickArray("items");
  if (items) return items;
  const matches = pickArray("matches");
  if (matches) return matches;
  const rows = pickArray("rows");
  if (rows) return rows;
  return [];
}

async function hydrateWorkflowCodeTemplates(
  plan: WorkflowPlan
): Promise<{ plan: WorkflowPlan; usedTemplates: string[] }> {
  const usedTemplates: string[] = [];
  const steps: WorkflowStep[] = [];

  for (const step of plan.steps) {
    if (step.op !== "code_template") {
      steps.push(step);
      continue;
    }
    const name = String(step.args?.name ?? step.templateName ?? "").trim();
    const saved = await getCodeTemplate(name);
    if (!saved) {
      throw new StockInputError(`工作流引用的代码模板不存在：${name || "(空)"}`);
    }
    const args = { ...saved.params, ...(step.args ?? {}) };
    delete args.name;
    usedTemplates.push(saved.name);
    steps.push({
      ...step,
      op: "code",
      code: saved.code,
      args,
      description: step.description || `复用代码模板 ${saved.name}：${saved.description}`,
      templateName: saved.name,
      templateDescription: saved.description,
    });
  }
  return { plan: { ...plan, steps }, usedTemplates };
}

function workflowRowsToAiItems(rows: WorkflowRow[]): AiSearchItem[] {
  if (rows.length === 0) return [];

  const looksFund = rows.some(
    (row) =>
      row.assetCode !== undefined ||
      row.market === "OF" ||
      typeof row.nav === "number" ||
      typeof row.return1m === "number" ||
      typeof row.histMaxDrawdown === "number" ||
      typeof row.high1y === "number" ||
      row.money !== undefined
  );

  const normalizedRows = looksFund
    ? rows.map((row) => {
        const code = String(row.code ?? "");
        if (/^(OF|SH|SZ)\d{6}$/i.test(code)) {
          const prefix = code.slice(0, 2).toUpperCase();
          return {
            ...row,
            assetCode: row.assetCode ?? code.toUpperCase(),
            market:
              row.market ??
              (prefix === "OF" ? "OF" : prefix === "SH" ? "SH" : "SZ"),
            code: code.slice(2),
          };
        }
        return row;
      })
    : rows;

  const store = new Map<string, AiSearchItem>();
  if (looksFund) {
    collectToolItems("screen_funds", { items: normalizedRows }, store);
  } else if (normalizedRows.some((row) => Array.isArray(row.matchedLevels))) {
    collectToolItems("match_price_levels", { matches: normalizedRows }, store);
  } else {
    collectToolItems("screen_stocks", { items: normalizedRows }, store);
  }

  for (const row of rows) {
    const rawCode = String(row.assetCode ?? row.code ?? "").trim();
    if (!rawCode) continue;
    let code = rawCode;
    if (/^\d{6}$/.test(code)) code = looksFund ? `OF${code}` : code;
    if (store.has(code)) continue;
    const market = code.startsWith("OF")
      ? "OF"
      : code.startsWith("SH")
        ? "SH"
        : code.startsWith("SZ")
          ? "SZ"
          : String(row.market ?? "");
    store.set(
      code,
      toAiItem({
        code,
        name: String(row.name ?? code),
        market,
        price: numArg(row.price ?? row.nav) ?? null,
        percent: numArg(row.percent ?? row.dayPercent) ?? null,
        change60d:
          numArg(row.change60d ?? row.periodReturn ?? row.return1m) ?? null,
        note: strArg(row.note),
      })
    );
  }

  return Array.from(store.values()).slice(0, 5000);
}

function summarizeWorkflowRows(
  result: { rows: WorkflowRow[]; steps: WorkflowStepSummary[] },
  plan: WorkflowPlan
) {
  const numericFields = [
    "price",
    "nav",
    "percent",
    "change60d",
    "return1m",
    "return1y",
    "maxDrawdown",
    "histMaxDrawdown",
    "currentDrawdown",
    "recoveryFromTrough",
    "high1y",
    "highNav",
    "return1y",
    "positiveMonthsRatio",
    "maxDrawdown1y",
    "volatility1y",
    "upDaysRatio",
    "stabilityScore",
  ];
  const numericStats: Record<string, { min: number; max: number; avg: number }> = {};

  for (const field of numericFields) {
    const values = result.rows
      .map((row) => numArg(row[field]))
      .filter((value): value is number => value !== undefined && Number.isFinite(value));
    if (values.length === 0) continue;
    let min = values[0];
    let max = values[0];
    let sum = 0;
    for (const value of values) {
      if (value < min) min = value;
      if (value > max) max = value;
      sum += value;
    }
    numericStats[field] = {
      min: Number(min.toFixed(4)),
      max: Number(max.toFixed(4)),
      avg: Number((sum / values.length).toFixed(4)),
    };
  }

  const compactFields = [
    "code", "assetCode", "market", "name", "type", "category",
    "price", "nav", "percent", "dayPercent", "change60d", "return1m",
    "return1y", "note", "date", "latestDate", "histMaxDrawdown",
    "currentDrawdown", "recoveryFromTrough", "repaired",
    "high1y", "highNav", "highDate", "highYears",
    "positiveMonths", "totalMonths", "positiveMonthsRatio",
    "upDaysRatio", "maxDrawdown1y", "volatility1y", "stabilityScore",
    "stabilityPass", "matchedLevels",
  ];
  const sampleRows = result.rows.slice(0, 12).map((row) => {
    const item: WorkflowRow = {};
    for (const field of compactFields) {
      if (row[field] !== undefined) item[field] = row[field];
    }
    return item;
  });

  return {
    total: result.rows.length,
    template: plan.template ?? "ai_planned",
    planSteps: plan.steps.map((step) => ({
      id: step.id,
      op: step.op,
      args: step.args ?? {},
      description: step.description ?? "",
    })),
    stepSummaries: result.steps.map((step) => ({
      id: step.id,
      op: step.op,
      summary: step.summary,
      rowCount: step.rowCount,
    })),
    numericStats,
    sampleRows,
    truncated: result.rows.length >= 5000,
  };
}

function buildWorkflowFallbackAnswer(
  summary: ReturnType<typeof summarizeWorkflowRows>
): string {
  if (summary.total === 0) {
    return "未找到满足条件的标的。请确认条件口径，或适当放宽筛选范围后重试。";
  }
  const stats = Object.entries(summary.numericStats)
    .slice(0, 4)
    .map(([field, value]) => `${field} ${value.min}~${value.max}`)
    .join("；");
  const stepText = summary.stepSummaries
    .map((step) => `${step.op}：${step.summary}`)
    .join("；");
  return (
    `共匹配 ${summary.total} 条结果。` +
    (stats ? `主要数值范围：${stats}。` : "") +
    (stepText ? `执行过程：${stepText}。` : "") +
    "完整列表已在检索结果中展示。"
  );
}

const workflowAnswerSystemPrompt = `你是 TDQT 的检索结果总结助手。工作流已由代码完整执行，你只能依据提供的执行摘要和代表样本生成中文结论，禁止编造未提供的数据。
要求：
1. 说明匹配总数、关键数值范围、数据日期/口径（如历史回撤按近N年、净值低于1元、成立年限推断口径等）。
2. 结合前几条代表样本给出简洁观察，不要声称摘要里没有的细节，不要给出投资建议。
3. 如果匹配数量较多，说明完整结果已在检索结果列表中保留，不要只按样本数量回答；若用户要求“超出N条只列M条”且工作流 limit=M，必须说明总命中数以及按用户要求仅列出前 M 条。
4. 如果结果为空，直接说明未找到，并指出当前执行的条件；不要编造结果。
5. 回答控制在 300 字以内，中文简洁表达。
6. 如果匹配数量少于用户要求（例如要求找20个但只命中2个），必须明确说明满足真实条件的数量不足，不要凑数或放宽标准；若样本中 stabilityPass 为 false，说明这些标的虽满足基础筛选但稳定性未达标（如最大回撤/波动率过高），严格稳定标准下应为0只，并给出具体指标。`;

async function runAiSearchWorkflow(
  settings: AiSettings,
  userQuery: string,
  marketContext: string,
  progress?: AiSearchProgress
): Promise<AiSearchResult | null> {
  const templateMatch = matchWorkflowTemplate(userQuery);
  let plan: WorkflowPlan | null = templateMatch?.plan ?? null;
  const templateLabel = templateMatch
    ? `模板 ${templateMatch.id}：${templateMatch.name}`
    : "";

  if (plan) {
    progress?.onStage?.(`已匹配工作流模板：${templateMatch?.name ?? ""}`);
  } else {
    progress?.onStage?.("AI 正在理解需求并设计工作流...");
    const savedTemplates = await listCodeTemplates(8).catch(() => []);
    plan = await planWorkflowWithAi(
      userQuery,
      marketContext,
      savedTemplates,
      workflowToolOps,
      async (messages) => {
        const message = await chatCompletion(
          settings,
          messages as ChatMessage[],
          undefined,
          45000
        );
        return message.content ?? "";
      }
    ).catch(() => null);
  }

  if (!plan) return null;
  if (progress?.signal?.aborted) throw new StockInputError("检索任务已取消");

  let hydrated: { plan: WorkflowPlan; usedTemplates: string[] };
  try {
    hydrated = await hydrateWorkflowCodeTemplates(plan);
  } catch (error) {
    if (templateMatch) throw error;
    return null;
  }
  const executablePlan = hydrated.plan;

  const result = await executeWorkflowPlan(executablePlan, {
    signal: progress?.signal,
    onStage: (stage) => progress?.onStage?.(stage),
    onStep: (summaries) => {
      const merged = [
        ...(templateMatch
          ? [{ tool: "workflow_template", summary: `命中模板 ${templateMatch.id}：${templateMatch.name}` }]
          : []),
        ...summaries.map((step) => ({ tool: step.op, summary: step.summary })),
      ];
      progress?.onSteps?.(merged);
    },
    runOperation: async (op, args, _inputRows, _step) => {
      const matchHooks: MatchExecutionHooks | undefined =
        op === "match_price_levels"
          ? {
              signal: progress?.signal,
              onStart: (candidateCount) => {
                progress?.onStage?.(`正在逐只检查 ${candidateCount} 只候选股票的历史 K 线...`);
              },
              onProgress: (checked, total, matched) => {
                if (checked === total || checked % 5 === 0) {
                  progress?.onStage?.(
                    `正在检查候选股票 ${checked}/${total}，已匹配 ${matched} 只`
                  );
                }
              },
            }
          : undefined;
      const workflowFundStream = createBatchEmitter<AiSearchItem>((batch) => {
        progress?.onItems?.(batch, "append");
      });

      const fundHooks: FundScreenHooks | undefined =
        op === "screen_funds"
          ? {
              signal: progress?.signal,
              onProgress: (checked, totalCount, matched) => {
                if (checked === totalCount || checked % 10 === 0) {
                  const labels =
                    args.high1yMin !== undefined ||
                    args.high1yMax !== undefined
                      ? "正在分析基金历史最高净值"
                      : args.histMaxDrawdownMin !== undefined ||
                          args.unrepairedOnly ||
                          args.lowPositionMax !== undefined ||
                          args.currentDrawdownMin !== undefined ||
                          args.drawdownYears !== undefined
                        ? "正在分析基金历史净值回撤"
                        : "正在分析基金近期净值";
                  progress?.onStage?.(
                    `${labels} ${checked}/${totalCount}，已匹配 ${matched} 只`
                  );
                }
              },
              onMatch: (match) => {
                const item = workflowRowsToAiItems([
                  match as unknown as WorkflowRow,
                ])[0];
                if (item) workflowFundStream.push(item);
              },
            }
          : undefined;

      const stableHooks: StableStockHooks | undefined =
        op === "screen_stable_stocks"
          ? {
              signal: progress?.signal,
              onStart: (candidateCount) => {
                progress?.onStage?.(
                  `正在基于近1年日K线分析 ${candidateCount} 只候选股票的涨幅稳定性...`
                );
              },
              onProgress: (checked, totalCount, matched) => {
                if (checked === totalCount || checked % 10 === 0) {
                  progress?.onStage?.(
                    `稳定分析 ${checked}/${totalCount}，已命中 ${matched} 只`
                  );
                }
              },
            }
          : undefined;

      const execution = await executeTool(op, args, undefined, {
        match: matchHooks,
        fund: fundHooks,
        stable: stableHooks,
      });
      const raw = execution.result;
      let rows: WorkflowRow[] = [];

      if (op === "get_stock_quote" && raw && typeof raw === "object") {
        const items = (raw as Record<string, unknown>).items;
        if (Array.isArray(items)) {
          rows = items.map((item) => {
            const record = item as Record<string, unknown>;
            const quote =
              record.quote && typeof record.quote === "object"
                ? (record.quote as Record<string, unknown>)
                : {};
            return {
              ...quote,
              code: String(record.code ?? quote.code ?? ""),
              ...(record.error ? { error: record.error } : {}),
            };
          });
        }
      } else if (raw && typeof raw === "object") {
        rows = workflowToolRows(raw as Record<string, unknown>);
      }

      if (op === "screen_funds" && raw && typeof raw === "object") {
        const record = raw as Record<string, unknown>;
        const filters = record.filters as Record<string, unknown> | undefined;
        const noteParts = [
          `匹配 ${String(record.total ?? rows.length)} 只`,
          filters?.source ? `来源 ${String(filters.source)}` : "",
          record.truncated ? "候选池截断" : "",
          record.failedCount ? `失败 ${String(record.failedCount)}` : "",
          filters?.earlyStopped ? "达到指定数量后提前停止扫描" : "",
        ].filter(Boolean);
        return { rows, summary: `${execution.summary}（${noteParts.join("，")}）` };
      }
      return { rows, summary: execution.summary };
    },
  });

  for (const step of executablePlan.steps) {
    if (step.op === "code" && step.templateName && step.templateDescription && step.code) {
      await saveCodeTemplate({
        name: step.templateName,
        description: step.templateDescription,
        code: step.code,
        params: step.args ?? {},
      }).catch(() => undefined);
    }
  }

  const items = workflowRowsToAiItems(result.rows);
  progress?.onItems?.(items, "replace");

  const summary = summarizeWorkflowRows(result, executablePlan);
  let answer = "";
  try {
    progress?.onStage?.("AI 正在总结工作流结果...");
    const finalMessage = await chatCompletion(
      settings,
      [
        { role: "system", content: workflowAnswerSystemPrompt },
        {
          role: "user",
          content:
            `用户需求：${userQuery}\n` +
            `市场上下文：${marketContext}\n` +
            (templateLabel ? `模板：${templateLabel}\n` : "") +
            (hydrated.usedTemplates.length > 0
              ? `复用代码模板：${hydrated.usedTemplates.join("、")}\n`
              : "") +
            `工作流执行摘要：\n${JSON.stringify(summary)}`,
        },
      ],
      undefined,
      60000
    );
    answer = (finalMessage.content ?? "").trim();
  } catch {
    answer = "";
  }
  if (!answer) answer = buildWorkflowFallbackAnswer(summary);

  const finalSteps: AiSearchStep[] = [
    ...(templateMatch
      ? [{ tool: "workflow_template", summary: `命中模板 ${templateMatch.id}：${templateMatch.name}` }]
      : []),
    ...result.steps.map((step) => ({
      tool: step.op,
      summary: step.summary,
    })),
  ];

  return { answer, items, steps: finalSteps };
}

export async function runAiSearch(
  userQuery: string,
  progress?: AiSearchProgress
): Promise<AiSearchResult> {
  const precheck = precheckSearchQuery(userQuery);
  if (!precheck.allowed) {
    throw new StockInputError(precheck.reason ?? "检索条件不符合要求");
  }
  userQuery = precheck.normalizedQuery;
  const glossaryLookup = lookupGlossaryQuery(userQuery);

  if (glossaryLookup && glossaryLookup.entries.length > 0) {
    const terms = glossaryLookup.entries.map((entry) => entry.term);
    const step: AiSearchStep = {
      tool: "search_glossary",
      summary: `本地词汇库命中 ${glossaryLookup.entries.length} 条：${terms.join("、")}`,
    };
    progress?.onSteps?.([step]);
    progress?.onStage?.("已从本地词汇库检索到术语解释");
    return {
      answer: formatGlossaryAnswer(glossaryLookup.entries),
      items: [],
      steps: [step],
    };
  }

  const settings = await getAiSettings();
  if (!isAiConfigured(settings)) {
    throw new StockInputError("请先在「设置」页配置 AI 接口（兼容 OpenAI）");
  }
  const market = await getMarketStatus();

  if (isTodayIntradayQuery(userQuery) && market.phase !== "trading") {
    const closedText =
      market.phase === "preopen"
        ? `今日（${market.today}，${market.weekday}）尚未开盘，暂无当日行情数据`
        : `今日（${market.today}，${market.weekday}）A 股休市，没有当日行情数据`;
    const answer =
      `${closedText}，无法按“今日涨幅/换手率”等当日指标筛选股票。` +
      `最新交易日为 ${market.latestTradingDate}；如需按最近交易日筛选，请将“今日”改为“${market.latestTradingDate}”或“最近交易日”。`;
    const step: AiSearchStep = {
      tool: "market_status",
      summary:
        market.phase === "preopen"
          ? `今日尚未开盘，最新交易日 ${market.latestTradingDate}`
          : `今日休市，最新交易日 ${market.latestTradingDate}`,
    };
    progress?.onSteps?.([step]);
    return { answer, items: [], steps: [step] };
  }

  const marketContext =
    `当前日期：${market.today}（${market.weekday}），市场状态：` +
    `${market.phase === "trading" ? "交易中/当日行情可用" : market.phase === "preopen" ? "尚未开盘" : "休市"}，` +
    `行情快照对应的最新交易日：${market.latestTradingDate}。` +
    "涨跌幅、换手率、成交量、市值等快照数据均属于该最新交易日，回答时必须注明数据交易日，不要将历史交易日数据冒充“今日”数据。";

  try {
    const workflowResult = await runAiSearchWorkflow(
      settings,
      userQuery,
      marketContext,
      progress
    );
    if (workflowResult) return workflowResult;
  } catch (error) {
    if (progress?.signal?.aborted) throw error;
    progress?.onStage?.("工作流准备失败，切换兼容检索模式...");
  }

  return runAiSearchLegacy(userQuery, progress);
}

function computeMaValues(
  rows: Array<{ open: number; high: number; low: number; close: number; volume?: number; date: string }>
): Array<ChartRuntimeRow> {
  const closes = rows.map((row) => row.close);
  const maWindows = [5, 10, 20, 60] as const;

  return rows.map((row, index) => {
    const ma: Record<string, number | null> = {};

    for (const window of maWindows) {
      if (index + 1 < window) {
        ma[`ma${window}`] = null;
        continue;
      }

      let sum = 0;

      for (let cursor = index - window + 1; cursor <= index; cursor += 1) {
        sum += closes[cursor];
      }

      ma[`ma${window}`] = Number((sum / window).toFixed(4));
    }

    return {
      date: row.date,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume ?? null,
      ma5: ma.ma5 as number | null,
      ma10: ma.ma10 as number | null,
      ma20: ma.ma20 as number | null,
      ma60: ma.ma60 as number | null,
    };
  });
}

function rawPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "";
  }

  return String(Number(value.toFixed(4)));
}

function formatChartRow(row: ChartRuntimeRow): string {
  return [
    row.date,
    rawPrice(row.open),
    rawPrice(row.high),
    rawPrice(row.low),
    rawPrice(row.close),
    row.volume === null ? "" : String(Math.round(row.volume)),
    rawPrice(row.ma5),
    rawPrice(row.ma10),
    rawPrice(row.ma20),
    rawPrice(row.ma60),
  ].join(",");
}

const periodLabels: Record<KlinePeriod, string> = {
  day: "日K",
  week: "周K",
  month: "月K",
};

function formatFundChartRow(row: ChartRuntimeRow): string {
  return [
    row.date,
    rawPrice(row.nav ?? row.close),
    row.accumulatedNav === null || row.accumulatedNav === undefined
      ? ""
      : rawPrice(row.accumulatedNav),
    row.changePercent === null || row.changePercent === undefined
      ? ""
      : rawPrice(row.changePercent),
    rawPrice(row.ma5),
    rawPrice(row.ma10),
    rawPrice(row.ma20),
    rawPrice(row.ma60),
  ].join(",");
}

export async function runChartChat(
  context: ChartChatContext,
  turns: ChartChatTurn[]
): Promise<ChartChatResult> {
  const settings = await getAiSettings();

  if (!isAiConfigured(settings)) {
    throw new StockInputError("请先在「设置」页配置 AI 接口（兼容 OpenAI）");
  }

  const isFund = context.assetType === "fund" || isFundWatchCode(context.code);
  const code = normalizeStockCode(context.code);
  const rangeFrom = context.from || undefined;
  const rangeTo = context.to || undefined;
  let systemPrompt: string;
  let chartRuntime: ChartRuntime;

  if (isFund) {
    const rawFundCode = normalizeFundCode(context.code);
    const history = await fetchFundNavHistory(rawFundCode);
    const fullItems = history.items;
    const baseRows = fullItems.map((item) => ({
      date: item.date,
      open: item.nav,
      high: item.nav,
      low: item.nav,
      close: item.nav,
      volume: undefined as number | undefined,
    }));
    const allRowsWithMa = computeMaValues(baseRows);
    const allFundRows: ChartRuntimeRow[] = allRowsWithMa.map((row, index) => ({
      ...row,
      nav: row.close,
      accumulatedNav: fullItems[index]?.accumulatedNav ?? null,
      changePercent: fullItems[index]?.changePercent ?? null,
    }));
    const chartRows = allFundRows.filter(
      (row) =>
        (!rangeFrom || row.date >= rangeFrom) &&
        (!rangeTo || row.date <= rangeTo)
    );
    const fundName = context.name || history.name || rawFundCode;

    if (chartRows.length === 0 && history.kind !== "money") {
      throw new StockInputError("当前图表区间内暂无净值数据，无法分析");
    }

    let recentRows: ChartRuntimeRow[] = [];
    let summaryLines: string[];
    let dataTable = "";

    if (chartRows.length > 0) {
      const first = chartRows[0];
      const last = chartRows[chartRows.length - 1];
      let highest = chartRows[0];
      let lowest = chartRows[0];
      let peak = chartRows[0].close;
      let maxDrawdown = 0;
      let upDays = 0;
      let downDays = 0;

      for (let index = 0; index < chartRows.length; index += 1) {
        const row = chartRows[index];

        if (row.close > highest.close) {
          highest = row;
        }

        if (row.close < lowest.close) {
          lowest = row;
        }

        if (row.close > peak) {
          peak = row.close;
        }

        if (peak > 0) {
          const drawdown = ((peak - row.close) / peak) * 100;

          if (drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        }

        if (index > 0) {
          if (row.close > chartRows[index - 1].close) {
            upDays += 1;
          } else if (row.close < chartRows[index - 1].close) {
            downDays += 1;
          }
        }
      }

      const changePercent =
        first.close > 0 ? ((last.close - first.close) / first.close) * 100 : 0;
      recentRows = chartRows.slice(-120);
      summaryLines = [
        `当前基金：${fundName}（${code} / ${rawFundCode}）`,
        "图表类型：场外基金单位净值走势（净值数据来自 AkShare 全量历史净值）",
        `图表区间：${rangeFrom ?? "最早"} 至 ${rangeTo ?? "最新"}，共 ${chartRows.length} 个净值点`,
        `区间首日：${first.date} 单位净值 ${rawPrice(first.close)}`,
        `区间末日：${last.date} 单位净值 ${rawPrice(last.close)}，累计净值 ${rawPrice(last.accumulatedNav ?? null)}，日涨跌 ${last.changePercent === null || last.changePercent === undefined ? "--" : `${last.changePercent.toFixed(2)}%`}`,
        `区间涨跌幅（首日净值至末日净值）：${changePercent.toFixed(2)}%`,
        `区间最高单位净值：${rawPrice(highest.close)}（${highest.date}），区间最低：${rawPrice(lowest.close)}（${lowest.date}）`,
        `区间最大回撤：${maxDrawdown.toFixed(2)}%，上涨天数 ${upDays}，下跌天数 ${downDays}`,
        `最新均线：MA5=${rawPrice(last.ma5)}，MA10=${rawPrice(last.ma10)}，MA20=${rawPrice(last.ma20)}，MA60=${rawPrice(last.ma60)}`,
        `数据说明：系统已提供区间统计和最近 ${recentRows.length} 条净值明细（若区间超过 120 条，更早数据可调用 get_chart_klines 按日期获取）；均线按完整历史净值计算。`,
      ];
      dataTable = [
        "date,nav,accumulatedNav,changePercent,ma5,ma10,ma20,ma60",
        ...recentRows.map(formatFundChartRow),
      ].join("\n");
    } else {
      const quote = await fetchFundQuote(history.code).catch(() => null);
      summaryLines = [
        `当前基金：${fundName}（${code} / ${rawFundCode}）`,
        "图表类型：货币基金（无单位净值走势，单位净值恒为 1.0000）",
        quote
          ? `最新数据：净值日期 ${quote.navDate ?? "--"}，7日年化 ${quote.sevenDayYield ?? "--"}%，万份收益 ${quote.tenThousandYield ?? "--"}`
          : "暂无货币基金收益数据",
        "说明：货币基金主要关注 7 日年化收益率与万份收益，不适用单位净值趋势、均线或 K 线分析。",
      ];
    }

    systemPrompt = `你是 TDQT（TalkDuo Quantitative Trading）的基金图表分析助手。当前用户在一张基金净值走势图上右键打开了 AI 分析聊天，你可以直接使用下面提供的当前图表上下文与数据，也可以调用工具获取更多数据。

${summaryLines.join("\n")}
${dataTable ? `\n最近 ${recentRows.length} 条净值明细（CSV）：\n${dataTable}\n` : ""}
可用工具：
- get_chart_klines：读取当前基金净值图任意日期区间的净值明细（含累计净值、日涨跌与均线）。
- get_fund_quote：查询基金最新净值、日涨跌、累计净值，货币基金 7 日年化与万份收益。
- screen_funds：按基金类型、收益、回撤、稳定性等条件筛选全市场基金。
- get_watchlist：获取用户自选列表。

规则：
1. 回答必须基于提供的净值数据或工具返回的真实数据，禁止编造净值、指标或收益。
2. 用户问及当前图表其他日期的净值、均线、回撤、区间收益等，优先使用已有数据；不足时调用 get_chart_klines。
3. 用户需求涉及其他基金、基金筛选或自选基金对比时，调用 get_fund_quote / screen_funds / get_watchlist 等工具取数后再回答。
4. 用中文简洁清晰地分析，可分点说明净值趋势、均线、区间收益、回撤与风险；不要给出确定性买卖指令或投资建议，结尾提示“以上分析仅供参考”。`;
    chartRuntime = {
      code,
      period: context.period,
      adjust: context.adjust,
      from: rangeFrom,
      to: rangeTo,
      rows: chartRows,
      assetType: "fund",
    };
  } else {
    const allRows = await getCachedKlines(code, {
      period: context.period,
      adjust: context.adjust,
      to: context.to,
    });

    if (allRows.length === 0) {
      throw new StockInputError("当前图表暂无 K 线数据，无法分析");
    }

    const allWithMa = computeMaValues(allRows);
    const chartRows = allWithMa.filter(
      (row) =>
        (!rangeFrom || row.date >= rangeFrom) &&
        (!rangeTo || row.date <= rangeTo)
    );

    if (chartRows.length === 0) {
      throw new StockInputError("当前图表区间内暂无 K 线数据，无法分析");
    }

    const first = chartRows[0];
    const last = chartRows[chartRows.length - 1];
    let highest = chartRows[0];
    let lowest = chartRows[0];
    let volumeSum = 0;
    let volumeCount = 0;
    let upDays = 0;
    let downDays = 0;

    for (let index = 0; index < chartRows.length; index += 1) {
      const row = chartRows[index];

      if (row.high > highest.high) {
        highest = row;
      }

      if (row.low < lowest.low) {
        lowest = row;
      }

      if (row.volume !== null) {
        volumeSum += row.volume;
        volumeCount += 1;
      }

      if (index > 0) {
        if (row.close > chartRows[index - 1].close) {
          upDays += 1;
        } else if (row.close < chartRows[index - 1].close) {
          downDays += 1;
        }
      }
    }

    const changePercent =
      first.open > 0 ? ((last.close - first.open) / first.open) * 100 : 0;
    const recentRows = chartRows.slice(-120);
    const latestMa = {
      ma5: last.ma5,
      ma10: last.ma10,
      ma20: last.ma20,
      ma60: last.ma60,
    };
    const summaryLines = [
      `当前股票：${context.name || code}（${code}）`,
      `图表周期：${periodLabels[context.period]}（${context.period}），复权方式：${context.adjust === "none" ? "不复权" : context.adjust === "qfq" ? "前复权" : "后复权"}`,
      `图表区间：${rangeFrom ?? "最早"} 至 ${rangeTo ?? "最新"}，共 ${chartRows.length} 根 K 线`,
      `区间首根：${first.date} 开盘 ${rawPrice(first.open)} 收盘 ${rawPrice(first.close)}`,
      `区间末根：${last.date} 开盘 ${rawPrice(last.open)} 最高 ${rawPrice(last.high)} 最低 ${rawPrice(last.low)} 收盘 ${rawPrice(last.close)}`,
      `区间涨跌幅（首开至末收）：${changePercent.toFixed(2)}%`,
      `区间最高：${rawPrice(highest.high)}（${highest.date}），区间最低：${rawPrice(lowest.low)}（${lowest.date}）`,
      `区间平均成交量：${volumeCount > 0 ? Math.round(volumeSum / volumeCount) : "--"}，上涨根数 ${upDays}，下跌根数 ${downDays}`,
      `最新均线：MA5=${rawPrice(latestMa.ma5)}，MA10=${rawPrice(latestMa.ma10)}，MA20=${rawPrice(latestMa.ma20)}，MA60=${rawPrice(latestMa.ma60)}`,
      `数据说明：系统已提供区间统计和最近 ${recentRows.length} 根 K 线明细（若区间超过 120 根，更早数据可调用 get_chart_klines 按日期获取）；表中均线由完整历史数据计算。`,
    ];

    const dataTable = [
      "date,open,high,low,close,volume,ma5,ma10,ma20,ma60",
      ...recentRows.map(formatChartRow),
    ].join("\n");

    systemPrompt = `你是 TDQT（TalkDuo Quantitative Trading）的股票图表分析助手。当前用户在一张蜡烛图上右键打开了 AI 分析聊天，你可以直接使用下面提供的当前图表上下文与数据，也可以调用工具获取更多数据。

${summaryLines.join("\n")}

最近 ${recentRows.length} 根 K 线明细（CSV）：
${dataTable}

可用工具：
- get_chart_klines：读取当前图表任意日期区间/更早日期的 K 线明细（含均线）。
- get_stock_klines：获取其他股票或其他周期的 K 线，用于跨图对比。
- get_stock_quote：查询实时行情。
- get_watchlist：获取用户自选列表。
- screen_stocks / match_price_levels：全市场条件筛选与历史价格集合匹配。

规则：
1. 回答必须基于提供的图表数据或工具返回的真实数据，禁止编造价格、指标或行情。
2. 用户问及当前图表其他日期、均线、成交量、支撑压力位等，优先使用已有数据；不足时调用 get_chart_klines。
3. 用户需求涉及其他股票、其他周期或自选股对比时，调用 get_stock_klines / get_watchlist / get_stock_quote 等工具跨图取数后再回答。
4. 用中文简洁清晰地分析，可分点说明趋势、均线、量能、关键价位与风险；不要给出确定性买卖指令或投资建议，结尾提示“以上分析仅供参考”。`;

    chartRuntime = {
      code,
      period: context.period,
      adjust: context.adjust,
      from: rangeFrom,
      to: rangeTo,
      rows: chartRows,
      assetType: "stock",
    };
  }

  const historyMessages: ChatMessage[] = turns
    .slice(-12)
    .map((turn) => ({
      role: turn.role === "assistant" ? "assistant" : "user",
      content: turn.content,
    }));

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    ...historyMessages,
  ];

  const tools = [...aiTools, ...chartExtraTools];
  const steps: AiSearchStep[] = [];

  for (let iteration = 0; iteration < 6; iteration += 1) {
    const message = await chatCompletion(settings, messages, tools);
    const toolCalls = Array.isArray(message.tool_calls)
      ? message.tool_calls
      : [];

    if (toolCalls.length === 0) {
      const answer = (message.content || "").trim() || "分析已完成。";
      return { answer, steps };
    }

    messages.push({
      role: "assistant",
      content: message.content ?? null,
      tool_calls: toolCalls,
    });

    for (const call of toolCalls) {
      const toolName = call.function?.name || "";
      let args: Record<string, unknown> = {};

      try {
        const parsed = JSON.parse(call.function?.arguments || "{}");
        args =
          parsed && typeof parsed === "object"
            ? (parsed as Record<string, unknown>)
            : {};
      } catch {
        args = {};
      }

      let toolOutput: unknown;
      let summary = "";

      try {
        const execution = await executeTool(toolName, args, chartRuntime);
        toolOutput = execution.result;
        summary = execution.summary;
      } catch (error) {
        toolOutput = { error: aiMessage(error) };
        summary = `调用失败：${aiMessage(error)}`;
      }

      steps.push({ tool: toolName, summary });

      const serialized = JSON.stringify(toolOutput);
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content:
          serialized.length > 16000
            ? `${serialized.slice(0, 16000)}...(已截断)`
            : serialized,
      });
    }
  }

  return {
    answer:
      "AI 调用工具次数已达到上限，请尝试把问题描述得更具体后重试。",
    steps,
  };
}

/**
 * 识别券商委托/成交列表截图，提取买入成交记录。
 * 返回字段：股票代码、名称、成交价格、数量、成交时间。
 */
export async function extractTradeOrdersFromScreenshot(
  imageDataUrl: string
): Promise<ExtractedTradeOrder[]> {
  const settings = await getAiSettings();
  if (!isAiConfigured(settings)) {
    throw new StockInputError(
      "请先在设置页配置支持图像识别的 AI 接口（地址、API Key、模型）"
    );
  }

  const message = await chatCompletion(
    settings,
    [
      {
        role: "system",
        content:
          "你是券商委托/成交列表截图识别器。只输出严格 JSON，不要输出解释、Markdown 或代码块。",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "请识别截图中的买入成交记录（已成交/成交明细；忽略撤单、未成交、卖出记录），提取每笔的股票名称、股票代码、成交价格、成交数量、成交时间。" +
              "输出格式严格为 JSON：{\"orders\":[{\"code\":\"600519\",\"name\":\"贵州茅台\",\"price\":1500.50,\"quantity\":100,\"time\":\"2026-12-30 10:15:00\"}]}。" +
              "股票代码：A股为6位数字（可带SH/SZ前缀），港股以HK开头；若截图只有代码没有名称，name 留空字符串；若只有名称没有代码，code 也留空字符串。" +
              "价格、数量为数字；时间为截图中的成交时间（尽量保留日期和时分秒，若截图只有时分秒则只输出 HH:mm:ss）。没有识别到记录时输出 {\"orders\":[]}。",
          },
          {
            type: "image_url",
            image_url: { url: imageDataUrl },
          },
        ],
      },
    ],
    undefined,
    90000
  );

  const raw = typeof message.content === "string" ? message.content.trim() : "";
  if (!raw) {
    return [];
  }

  let cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  if (!cleaned.startsWith("{") && !cleaned.startsWith("[")) {
    const objectStart = cleaned.indexOf("{");
    const arrayStart = cleaned.indexOf("[");
    const start =
      objectStart >= 0 && (arrayStart < 0 || objectStart < arrayStart)
        ? objectStart
        : arrayStart;
    const end =
      start >= 0 && cleaned[start] === "{"
        ? cleaned.lastIndexOf("}")
        : cleaned.lastIndexOf("]");
    if (start >= 0 && end > start) {
      cleaned = cleaned.slice(start, end + 1);
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new StockUpstreamError("AI 识别结果不是合法 JSON，请尝试更清晰的截图");
  }

  const rawOrders = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { orders?: unknown }).orders)
      ? (parsed as { orders: unknown[] }).orders
      : [];

  const results: ExtractedTradeOrder[] = [];
  for (const item of rawOrders) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code.trim() : "";
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const price = Number(record.price);
    const quantity = Number(record.quantity);
    if (!Number.isFinite(price) || price <= 0) {
      continue;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      continue;
    }
    if (!code && !name) {
      continue;
    }
    const time =
      typeof record.time === "string" && record.time.trim()
        ? record.time.trim()
        : null;
    results.push({ code, name, price, quantity, time });
  }

  return results;
}

export type ExtractedFundOrder = {
  code: string;
  name: string;
  amount: number;
  time: string | null;
  status: string;
};

/**
 * 识别基金交易记录/委托截图，提取基金买入记录（含交易关闭记录以便过滤）。
 */
export async function extractFundOrdersFromScreenshot(
  imageDataUrl: string
): Promise<ExtractedFundOrder[]> {
  const settings = await getAiSettings();
  if (!isAiConfigured(settings)) {
    throw new StockInputError(
      "请先在设置页配置支持图像识别的 AI 接口（地址、API Key、模型）"
    );
  }

  const message = await chatCompletion(
    settings,
    [
      {
        role: "system",
        content:
          "你是基金交易记录截图识别器。只输出严格 JSON，不要输出解释、Markdown 或代码块。",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "请识别截图中所有基金买入记录（包含显示“交易关闭”等状态的记录，后续再过滤；忽略卖出、收益明细等其他记录），提取每笔的基金名称、基金代码（截图未显示则留空）、买入金额（元）、下单时间、状态。" +
              "输出格式严格为 JSON：{\"orders\":[{\"name\":\"招商国证2000指数增强A\",\"code\":\"\",\"amount\":200.00,\"time\":\"2026-12-25 15:12:43\",\"status\":\"买入\"}]}。" +
              "其中 status 保留截图中的特殊状态（如“交易关闭”），没有特殊状态填“买入”；金额为数字；时间保留截图中的完整日期与时分秒，若只有时分秒则只输出 HH:mm:ss；若只有时间没有日期则留空。" +
              "基金名称必须保留份额类别字母（如 A/C/QDII/FOF-LOF 等）。没有识别到记录时输出 {\"orders\":[]}。",
          },
          {
            type: "image_url",
            image_url: { url: imageDataUrl },
          },
        ],
      },
    ],
    undefined,
    90000
  );

  const raw = typeof message.content === "string" ? message.content.trim() : "";
  if (!raw) {
    return [];
  }

  let cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned.startsWith("{") && !cleaned.startsWith("[")) {
    const objectStart = cleaned.indexOf("{");
    const arrayStart = cleaned.indexOf("[");
    const start =
      objectStart >= 0 && (arrayStart < 0 || objectStart < arrayStart)
        ? objectStart
        : arrayStart;
    const end =
      start >= 0 && cleaned[start] === "{"
        ? cleaned.lastIndexOf("}")
        : cleaned.lastIndexOf("]");
    if (start >= 0 && end > start) {
      cleaned = cleaned.slice(start, end + 1);
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new StockUpstreamError("AI 识别结果不是合法 JSON，请尝试更清晰的截图");
  }

  const rawOrders = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { orders?: unknown }).orders)
      ? (parsed as { orders: unknown[] }).orders
      : [];

  const results: ExtractedFundOrder[] = [];
  for (const item of rawOrders) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const code = typeof record.code === "string" ? record.code.trim() : "";
    const amount = Number(record.amount);
    const time =
      typeof record.time === "string" && record.time.trim()
        ? record.time.trim()
        : null;
    const status =
      typeof record.status === "string" && record.status.trim()
        ? record.status.trim()
        : "买入";
    if (!name && !code) {
      continue;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      continue;
    }
    results.push({ code, name, amount, time, status });
  }

  return results;
}

export type UnifiedExtractedOrders =
  | { market: "stock"; orders: ExtractedTradeOrder[] }
  | { market: "fund"; orders: ExtractedFundOrder[] };

/**
 * 统一识别股票/场外基金截图，自动判断截图类型并返回对应结构化记录。
 */
export async function extractOrdersFromScreenshotUnified(
  imageDataUrl: string
): Promise<UnifiedExtractedOrders> {
  const settings = await getAiSettings();
  if (!isAiConfigured(settings)) {
    throw new StockInputError(
      "请先在设置页配置支持图像识别的 AI 接口（地址、API Key、模型）"
    );
  }

  const message = await chatCompletion(
    settings,
    [
      {
        role: "system",
        content:
          "你是证券交易截图识别器，截图可能是股票委托/成交列表，也可能是场外基金交易记录。只输出严格 JSON，不要输出解释、Markdown 或代码块。",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "请先判断截图类型：若包含成交价格、成交数量、股票代码/名称等，判为股票并输出 type=\"stock\"；若包含基金名称、申购金额、确认份额、交易关闭等，判为场外基金并输出 type=\"fund\"。\n" +
              "股票：识别买入成交记录（已成交/成交明细；忽略撤单、未成交、卖出记录），提取每笔的股票名称、股票代码、成交价格、成交数量、成交时间。若截图只有代码没有名称，name 留空；若只有名称没有代码，code 留空。\n" +
              "基金：识别所有基金买入记录（包含显示“交易关闭”等状态的记录，后续再过滤；忽略卖出、收益明细等其他记录），提取每笔的基金名称、基金代码（截图未显示则留空）、买入金额（元）、下单时间、状态。基金名称必须保留份额类别字母（如 A/C/QDII/FOF-LOF 等）。\n" +
              "输出格式严格为 JSON：\n" +
              "股票：{\"type\":\"stock\",\"orders\":[{\"code\":\"600519\",\"name\":\"贵州茅台\",\"price\":1500.50,\"quantity\":100,\"time\":\"2026-12-30 10:15:00\"}]}\n" +
              "基金：{\"type\":\"fund\",\"orders\":[{\"name\":\"招商国证2000指数增强A\",\"code\":\"\",\"amount\":200.00,\"time\":\"2026-12-25 15:12:43\",\"status\":\"买入\"}]}\n" +
              "价格、数量、金额为数字；时间尽量保留日期与时分秒，若只有时分秒则只输出 HH:mm:ss，若只有时间没有日期则留空。没有识别到记录时 orders 为空数组。",
          },
          {
            type: "image_url",
            image_url: { url: imageDataUrl },
          },
        ],
      },
    ],
    undefined,
    90000
  );

  const raw = typeof message.content === "string" ? message.content.trim() : "";
  if (!raw) {
    return { market: "stock", orders: [] };
  }

  let cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned.startsWith("{") && !cleaned.startsWith("[")) {
    const objectStart = cleaned.indexOf("{");
    const arrayStart = cleaned.indexOf("[");
    const start =
      objectStart >= 0 && (arrayStart < 0 || objectStart < arrayStart)
        ? objectStart
        : arrayStart;
    const end =
      start >= 0 && cleaned[start] === "{"
        ? cleaned.lastIndexOf("}")
        : cleaned.lastIndexOf("]");
    if (start >= 0 && end > start) {
      cleaned = cleaned.slice(start, end + 1);
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new StockUpstreamError("AI 识别结果不是合法 JSON，请尝试更清晰的截图");
  }

  const record =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const rawOrders = Array.isArray(parsed)
    ? parsed
    : Array.isArray(record.orders)
      ? record.orders
      : [];
  const typeText = String(
    record.type ?? record.market ?? record.assetType ?? ""
  ).toLowerCase();
  let market: "stock" | "fund" | null = /fund|基金/.test(typeText)
    ? "fund"
    : /stock|股票/.test(typeText)
      ? "stock"
      : null;

  if (!market) {
    const first = rawOrders.find(
      (item) => item && typeof item === "object"
    ) as Record<string, unknown> | undefined;
    if (first) {
      const amount = Number(first.amount);
      const price = Number(first.price);
      const quantity = Number(first.quantity);
      const hasAmount = Number.isFinite(amount) && amount > 0;
      const hasPriceQty =
        Number.isFinite(price) &&
        price > 0 &&
        Number.isFinite(quantity) &&
        quantity > 0;
      market = hasAmount && !hasPriceQty ? "fund" : "stock";
    } else {
      market = "stock";
    }
  }

  if (market === "fund") {
    const results: ExtractedFundOrder[] = [];
    for (const item of rawOrders) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const entry = item as Record<string, unknown>;
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      const code = typeof entry.code === "string" ? entry.code.trim() : "";
      const amount = Number(entry.amount);
      const time =
        typeof entry.time === "string" && entry.time.trim()
          ? entry.time.trim()
          : null;
      const status =
        typeof entry.status === "string" && entry.status.trim()
          ? entry.status.trim()
          : "买入";
      if (!name && !code) {
        continue;
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        continue;
      }
      results.push({ code, name, amount, time, status });
    }
    return { market: "fund", orders: results };
  }

  const results: ExtractedTradeOrder[] = [];
  for (const item of rawOrders) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const entry = item as Record<string, unknown>;
    const code = typeof entry.code === "string" ? entry.code.trim() : "";
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const price = Number(entry.price);
    const quantity = Number(entry.quantity);
    if (!Number.isFinite(price) || price <= 0) {
      continue;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      continue;
    }
    if (!code && !name) {
      continue;
    }
    const time =
      typeof entry.time === "string" && entry.time.trim()
        ? entry.time.trim()
        : null;
    results.push({ code, name, price, quantity, time });
  }
  return { market: "stock", orders: results };
}
