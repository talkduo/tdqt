import { query } from "./db";
import {
  screenStocks,
  type ScreenFilters,
  type StockSnapshot,
} from "./screener";
import {
  fetchKlines,
  fetchQuotesFast,
  normalizeStockCode,
  StockInputError,
  StockUpstreamError,
  type KlinePeriod,
} from "./stocks";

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
  messages: ChatMessage[],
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
    marketCapMin: numArg(args.marketCapMin),
    marketCapMax: numArg(args.marketCapMax),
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
        "按条件筛选 A 股全市场实时行情快照，返回匹配股票列表及总数。支持价格、当日涨跌幅、振幅、近60日涨跌幅（约2个月涨跌幅，单位%）、年初至今涨跌幅、成交量、成交额、换手率、市盈率、市净率、总市值等条件。",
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
          marketCapMin: { type: "number", description: "总市值下限（元）" },
          marketCapMax: { type: "number", description: "总市值上限（元）" },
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
      name: "match_price_levels",
      description:
        "按条件选出一批候选股票后，逐只读取近 N 个月日 K 线（前复权开/高/低/收），检查历史价格中是否存在指定价格集合，例如 {9.143, 9.168}。用于检索价格历史中包含某些特定价位的股票。",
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
            description: "价格匹配绝对容差，默认 0.001",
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
      description: "获取单只股票的日/周/月 K 线数据（前复权），最多返回最近 120 条。",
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
          count: {
            type: "integer",
            description: "返回最近多少条，默认 60，最大 120",
          },
        },
      },
    },
  },
];

async function executeMatchPriceLevels(args: Record<string, unknown>) {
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
  const toleranceRaw = numArg(args.tolerance) ?? 0.001;
  const tolerance = Math.min(1, Math.max(0, toleranceRaw));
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

  const results = await mapLimit(candidates, 8, async (item) => {
    try {
      const rows = await fetchKlines(item.code, {
        period: "day",
        adjust: "qfq",
        from,
        to,
      });
      const matchedLevels: LevelMatchDetail[] = [];

      for (const level of levels) {
        let found: LevelMatchDetail | null = null;

        for (let index = rows.length - 1; index >= 0 && !found; index -= 1) {
          const row = rows[index];

          for (const field of ["close", "high", "low", "open"] as const) {
            const value = row[field];

            if (Math.abs(value - level) <= tolerance) {
              found = { level, date: row.date, field, value };
              break;
            }
          }
        }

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

      return match;
    } catch {
      failedCount += 1;
      return null;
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

async function executeTool(
  name: string,
  args: Record<string, unknown>
): Promise<ToolExecution> {
  if (name === "screen_stocks") {
    const result = await screenStocks(extractScreenArgs(args));
    return {
      result: {
        total: result.total,
        updatedAt: result.updatedAt,
        items: result.items.map(compactSnapshot),
      },
      summary: `筛选命中 ${result.total} 只，返回 ${result.items.length} 只`,
    };
  }

  if (name === "match_price_levels") {
    const result = await executeMatchPriceLevels(args);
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
    const countRaw = numArg(args.count) ?? 60;
    const count = Math.min(120, Math.max(5, Math.floor(countRaw)));
    const rows = await fetchKlines(code, { period, adjust: "qfq" });
    const recent = rows.slice(-count).map((row) => ({
      date: row.date,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume ?? null,
    }));

    return {
      result: { code, period, count: recent.length, rows: recent },
      summary: `获取 ${code} 最近 ${recent.length} 根${period} K线`,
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

function collectToolItems(
  toolName: string,
  result: unknown,
  store: Map<string, AiSearchItem>
): void {
  if (!result || typeof result !== "object") {
    return;
  }

  const record = result as Record<string, unknown>;

  if (toolName === "screen_stocks" && Array.isArray(record.items)) {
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

const systemPrompt = `你是 TDQT（TalkDuo Quantitative Trading）的股票检索助手。你可以调用内置接口获取真实数据并给出结果。
可用工具：
- screen_stocks：按条件筛选全市场 A 股实时行情快照（最新价、当日涨跌幅、振幅、近60日涨跌幅[约2个月涨跌幅]、年初至今涨跌幅、成交量、成交额、换手率、市盈率、市净率、市值等）。
- match_price_levels：先按条件筛选候选股，再逐只检查近 N 个月日K线（前复权）中是否出现指定价格集合，例如 {9.143, 9.168}。
- get_stock_quote：查询实时行情。
- get_stock_klines：查询 K 线。

规则：
1. 必须调用工具获取数据，禁止编造股票、价格或涨跌幅。
2. “涨度/涨幅在2到3之间”按百分比理解；2个月涨跌幅用 change60dMin=2、change60dMax=3（60日涨跌幅）。
3. 用户提到历史价格集合子集（如存在子集合 {9.143, 9.168}）时，调用 match_price_levels，把数值数组传给 levels，时间范围传给 months，默认 matchMode=all，并把涨跌幅等条件一起传入。
4. 若候选过多或结果为空，可适度放宽/调整条件重试，并在回答中说明实际执行的条件、数据时间和结果数量。
5. 最终用中文简洁回答，列出匹配股票的代码、名称、最新价、涨跌幅和匹配说明；不要给出投资建议。`;

export async function runAiSearch(userQuery: string): Promise<AiSearchResult> {
  const settings = await getAiSettings();

  if (!isAiConfigured(settings)) {
    throw new StockInputError("请先在「设置」页配置 AI 接口（兼容 OpenAI）");
  }

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userQuery },
  ];
  const steps: AiSearchStep[] = [];
  const stockStore = new Map<string, AiSearchItem>();

  for (let iteration = 0; iteration < 6; iteration += 1) {
    const message = await chatCompletion(settings, messages, aiTools);
    const toolCalls = Array.isArray(message.tool_calls)
      ? message.tool_calls
      : [];

    if (toolCalls.length === 0) {
      const answer = (message.content || "").trim() || "检索已完成。";
      return {
        answer,
        items: Array.from(stockStore.values()).slice(0, 100),
        steps,
      };
    }

    messages.push({
      role: "assistant",
      content: message.content ?? null,
      tool_calls: toolCalls,
    });

    for (const call of toolCalls) {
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

      try {
        const execution = await executeTool(toolName, args);
        toolOutput = execution.result;
        summary = execution.summary;
        collectToolItems(toolName, toolOutput, stockStore);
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
          serialized.length > 14000
            ? `${serialized.slice(0, 14000)}...(已截断)`
            : serialized,
      });
    }
  }

  return {
    answer:
      "AI 调用工具次数已达到上限。请尝试补充更明确的条件（如市场、价格区间、涨跌幅范围、时间范围）。",
    items: Array.from(stockStore.values()).slice(0, 100),
    steps,
  };
}
