import type {
  TradeAccount,
  TradeMarket,
  TradeOrder,
  TradeOrderRequest,
} from "./trading/types";

export type OrderBookLevel = {
  price: number | null;
  volume: number | null;
};

export type Quote = {
  code: string;
  name: string;
  now: number;
  low: number;
  high: number;
  percent: number;
  yesterday: number;
  source?: string;
  open?: number | null;
  change?: number | null;
  turnover?: number | null;
  pe?: number | null;
  avgPrice?: number | null;
  volume?: number | null;
  amount?: number | null;
  marketCap?: number | null;
  floatMarketCap?: number | null;
  amplitude?: number | null;
  pb?: number | null;
  volumeRatio?: number | null;
  limitUp?: number | null;
  limitDown?: number | null;
  bids?: OrderBookLevel[];
  asks?: OrderBookLevel[];
  timestamp?: string | null;
  board?: string | null;
  currency?: string | null;
  assetType?: "stock" | "fund";
  fundCode?: string;
  fundType?: string;
  unitNav?: number;
  accumulatedNav?: number;
  navDate?: string;
  moneyFund?: boolean;
  sevenDayYield?: number;
  tenThousandYield?: number;
  iopv?: number;
  latestNav?: number;
};

export type OrderBookMode = "off" | "l1" | "l2" | "queue";

export type StockSearchItem = {
  code: string;
  stockCode: string;
  name: string;
  market: "SH" | "SZ" | "HK";
  board: string;
  boardLabel: string;
  price: number | null;
  percent: number | null;
  exchangeTraded: boolean;
};

export type FundSearchItem = {
  code: string;
  fundCode: string;
  name: string;
  type: string;
  market: "OF" | "SH" | "SZ";
  exchangeTraded: boolean;
};

export type FundNavPoint = {
  date: string;
  nav: number;
  accumulatedNav: number | null;
  changePercent: number | null;
};

export type FundNavHistory = {
  code: string;
  fundCode: string;
  name: string;
  kind?: "nav" | "money" | "empty";
  items: FundNavPoint[];
};

export type IntradayPoint = {
  time: number;
  date: string;
  price: number;
  avgPrice: number;
  volume: number;
  amount: number;
  prevClose: number | null;
};

export type IntradayResult = {
  code: string;
  days: number;
  prevClose: number | null;
  updatedAt: string;
  items: IntradayPoint[];
};

export type WatchItem = {
  id: number;
  code: string;
  name: string;
  market: string;
  assetType?: "stock" | "fund";
  createdAt: string;
  quote: Quote | null;
  quoteUpdatedAt?: string | null;
  error: string | null;
};

export type Kline = {
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume?: number;
  source?: string;
};

export type QuoteStreamItem = {
  code: string;
  quote: Quote | null;
  quoteUpdatedAt?: string | null;
  error: string | null;
};

export type QuotesStreamPayload = {
  type: "quotes";
  time: string;
  items: QuoteStreamItem[];
};

export type MailSettings = {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  hasPassword: boolean;
  fromName: string;
  fromEmail: string;
  recipients: string[];
  configured: boolean;
};

export type MailSettingsInput = {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword?: string;
  fromName: string;
  fromEmail: string;
  recipients: string[];
};

export type AlertDirection = "above" | "below";

export type AlertRule = {
  id: number;
  code: string;
  name: string;
  direction: AlertDirection;
  threshold: number;
  enabled: boolean;
  lastTriggeredAt: string | null;
  createdAt: string;
};

export type AlertEvent = {
  id: number;
  ruleId: number | null;
  code: string;
  name: string;
  direction: AlertDirection;
  threshold: number;
  price: number;
  emailStatus: string;
  emailError: string | null;
  triggeredAt: string;
};

export type AiSettings = {
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMask: string;
  configured: boolean;
};

export type AiSettingsInput = {
  baseUrl: string;
  apiKey?: string;
  model: string;
};

export type QuoteSourceItem = {
  id: string;
  name: string;
  description: string;
  order: number;
  enabled: boolean;
  available: boolean;
  cooldownRemainingMs: number;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
};

export type QuoteSourceSettingsResponse = {
  items: QuoteSourceItem[];
  order: string[];
  disabled: string[];
  refreshIntervalMs: number;
  defaultOrder: string[];
  defaultRefreshIntervalMs: number;
  message?: string;
};

export type QuoteSourceSettingsInput = {
  order: string[];
  disabled: string[];
  refreshIntervalMs: number;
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

export type SearchTaskStatus = "running" | "done" | "error";

export type SearchTask = {
  id: string;
  query: string;
  status: SearchTaskStatus;
  stage: string | null;
  answer: string;
  steps: AiSearchStep[];
  items: AiSearchItem[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SearchTaskSummary = {
  id: string;
  query: string;
  status: SearchTaskStatus;
  stage: string | null;
  error: string | null;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ChatSessionMessage = {
  role: "user" | "assistant";
  content: string;
  steps?: AiSearchStep[];
};

export type ChartChatSession = {
  key: string;
  code: string;
  name: string;
  period: string;
  from: string | null;
  to: string | null;
  messages: ChatSessionMessage[];
  pending: boolean;
  updatedAt: string;
};

export type SearchTaskEvent =
  | { type: "snapshot"; task: SearchTask }
  | { type: "stage"; stage: string | null }
  | { type: "items"; mode: "replace" | "append"; items: AiSearchItem[] }
  | { type: "steps"; steps: AiSearchStep[] }
  | { type: "done"; task: SearchTask }
  | { type: "error"; error: string };

export type ChartChatTurn = {
  role: "user" | "assistant";
  content: string;
};

export type ChartChatInput = {
  code: string;
  name?: string;
  period: "day" | "week" | "month";
  adjust?: "none" | "qfq" | "hfq";
  from?: string;
  to?: string;
  messages: ChartChatTurn[];
  sessionKey?: string;
  assetType?: "stock" | "fund";
};

export type ChartChatResult = {
  answer: string;
  steps: AiSearchStep[];
};

export type KlineAdjust = "none" | "qfq" | "hfq";

export type RealStockImportPreviewOrder = {
  code: string;
  name: string;
  price: number;
  quantity: number;
  time: string;
  amount: number;
  duplicate: boolean;
};

export type RealStockImportPreview = {
  warnings: string[];
  skipped: number;
  orders: RealStockImportPreviewOrder[];
};

export type RealFundImportPreviewOrder = {
  code: string;
  name: string;
  amount: number;
  time: string;
  confirmDate: string;
  nav: number;
  ratePercent: number;
  fee: number;
  shares: number;
  duplicate: boolean;
};

export type RealFundImportPreview = {
  warnings: string[];
  skipped: number;
  orders: RealFundImportPreviewOrder[];
};

export type RealStockImportPreviewResponse = RealStockImportPreview & {
  market: "stock";
};

export type RealFundImportPreviewResponse = RealFundImportPreview & {
  market: "fund";
};

export type RealImportPreviewResponse =
  | RealStockImportPreviewResponse
  | RealFundImportPreviewResponse;

export type RealImportConfirmResult = {
  imported: number;
  skipped: number;
  warnings: string[];
  addedWatchlist: number;
  orders: Array<{
    id: number;
    code: string;
    name: string;
    time: string;
    price?: number;
    quantity?: number;
    amount?: number;
    fee?: number;
    nav?: number;
    shares?: number;
    confirmDate?: string;
  }>;
};

export type RealStockConfirmOrder = {
  code: string;
  name: string;
  price: number;
  quantity: number;
  time: string;
};

export type RealFundConfirmOrder = {
  code: string;
  name: string;
  amount: number;
  time: string;
  confirmDate: string;
  nav: number;
  ratePercent: number;
  fee: number;
  shares: number;
};

export type FundCurveMode = "nav" | "accumulated";

export type KlineResult = {
  code: string;
  period: string;
  adjust: string;
  full?: boolean;
  from: string | null;
  to: string | null;
  items: Kline[];
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;

  try {
    response = await fetch(url, init);
  } catch {
    throw new Error("无法连接到服务，请检查网络或稍后重试");
  }

  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
  };

  if (!response.ok) {
    throw new Error(data.error || `请求失败（${response.status}）`);
  }

  return data as T;
}

export const api = {
  listWatchlist(): Promise<{ items: WatchItem[] }> {
    return request("/api/watchlist");
  },

  addWatch(
    code: string,
    assetType?: "stock" | "fund"
  ): Promise<{ item: WatchItem }> {
    return request("/api/watchlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(assetType ? { code, assetType } : { code }),
    });
  },

  removeWatch(id: number): Promise<{ ok: boolean }> {
    return request(`/api/watchlist/${id}`, { method: "DELETE" });
  },

  klines(
    code: string,
    params: {
      period: string;
      from?: string;
      to?: string;
      adjust?: string;
      full?: boolean;
    }
  ): Promise<KlineResult> {
    const query = new URLSearchParams();
    query.set("period", params.period);

    if (params.full) {
      query.set("full", "1");
    }

    if (params.from) {
      query.set("from", params.from);
    }

    if (params.to) {
      query.set("to", params.to);
    }

    if (params.adjust) {
      query.set("adjust", params.adjust);
    }

    return request(`/api/stocks/${code}/klines?${query.toString()}`);
  },

  intraday(code: string, days: 1 | 5): Promise<IntradayResult> {
    return request(`/api/stocks/${code}/intraday?days=${days}`);
  },

  getMailSettings(): Promise<MailSettings> {
    return request("/api/settings/mail");
  },

  saveMailSettings(
    input: MailSettingsInput
  ): Promise<MailSettings & { message: string }> {
    return request("/api/settings/mail", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },

  testMail(): Promise<{ ok: boolean; message: string }> {
    return request("/api/settings/mail/test", { method: "POST" });
  },

  listAlerts(): Promise<{ items: AlertRule[] }> {
    return request("/api/alerts");
  },

  addAlert(input: {
    code: string;
    direction: AlertDirection;
    threshold: number;
  }): Promise<{ item: AlertRule }> {
    return request("/api/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },

  updateAlert(
    id: number,
    patch: Partial<{
      enabled: boolean;
      threshold: number;
      direction: AlertDirection;
    }>
  ): Promise<{ item: AlertRule }> {
    return request(`/api/alerts/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
  },

  searchFunds(keyword: string, limit = 20): Promise<{ items: FundSearchItem[] }> {
    return request(
      `/api/funds/search?q=${encodeURIComponent(keyword)}&limit=${limit}`
    );
  },

  searchStocks(keyword: string, limit = 20): Promise<{ items: StockSearchItem[] }> {
    return request(
      `/api/stocks/search?q=${encodeURIComponent(keyword)}&limit=${limit}`
    );
  },

  fundNav(
    code: string,
    range?: { from?: string; to?: string }
  ): Promise<FundNavHistory> {
    const params = new URLSearchParams();

    if (range?.from) {
      params.set("from", range.from);
    }

    if (range?.to) {
      params.set("to", range.to);
    }

    const suffix = params.toString() ? `?${params.toString()}` : "";
    return request(`/api/funds/${encodeURIComponent(code)}/nav${suffix}`);
  },

  removeAlert(id: number): Promise<{ ok: boolean }> {
    return request(`/api/alerts/${id}`, { method: "DELETE" });
  },

  listAlertEvents(): Promise<{ items: AlertEvent[] }> {
    return request("/api/alerts/events");
  },

  getAiSettings(): Promise<AiSettings> {
    return request("/api/settings/ai");
  },

  saveAiSettings(
    input: AiSettingsInput
  ): Promise<AiSettings & { message: string }> {
    return request("/api/settings/ai", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },

  testAi(): Promise<{ ok: boolean; message: string }> {
    return request("/api/settings/ai/test", { method: "POST" });
  },

  getQuoteSourceSettings(): Promise<QuoteSourceSettingsResponse> {
    return request("/api/settings/quote-sources");
  },

  saveQuoteSourceSettings(
    input: QuoteSourceSettingsInput
  ): Promise<QuoteSourceSettingsResponse> {
    return request("/api/settings/quote-sources", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },

  aiSearch(query: string): Promise<AiSearchResult> {
    return request("/api/ai/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
  },

  listSearchTasks(): Promise<{ tasks: SearchTaskSummary[] }> {
    return request("/api/ai/search/tasks");
  },

  createSearchTask(
    query: string,
    taskId?: string
  ): Promise<{ task: SearchTask }> {
    return request("/api/ai/search/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, ...(taskId ? { taskId } : {}) }),
    });
  },

  getSearchTask(id: string): Promise<{ task: SearchTask }> {
    return request(`/api/ai/search/tasks/${encodeURIComponent(id)}`);
  },

  deleteSearchTask(id: string): Promise<{ ok: boolean }> {
    return request(`/api/ai/search/tasks/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  searchTaskStreamUrl(id: string): string {
    return `/api/ai/search/tasks/${encodeURIComponent(id)}/stream`;
  },

  getChartSession(key: string): Promise<{ session: ChartChatSession }> {
    return request(
      `/api/ai/chart-session?key=${encodeURIComponent(key)}`
    );
  },

  deleteChartSession(key: string): Promise<{ ok: boolean }> {
    return request(`/api/ai/chart-session?key=${encodeURIComponent(key)}`, {
      method: "DELETE",
    });
  },

  chartChat(input: ChartChatInput): Promise<ChartChatResult> {
    return request("/api/ai/chart-chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },

  getTradeAccount(
    market: TradeMarket,
    mode: "sim" | "real" = "sim"
  ): Promise<{ account: TradeAccount; orders: TradeOrder[] }> {
    return request(`/api/trading/account?market=${market}&mode=${mode}`);
  },

  listTradeOrders(
    market: TradeMarket,
    mode: "sim" | "real" = "sim"
  ): Promise<{ orders: TradeOrder[] }> {
    return request(`/api/trading/orders?market=${market}&mode=${mode}`);
  },

  placeTradeOrder(
    input: TradeOrderRequest
  ): Promise<{ order: TradeOrder }> {
    return request("/api/trading/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },

  cancelTradeOrder(
    market: TradeMarket,
    orderId: string,
    mode: "sim" | "real" = "sim"
  ): Promise<{ order: TradeOrder }> {
    return request(
      `/api/trading/orders/${market}/${encodeURIComponent(orderId)}/cancel?mode=${mode}`,
      { method: "POST" }
    );
  },

  deleteTradePosition(
    market: TradeMarket,
    code: string,
    mode: "sim" | "real" = "sim"
  ): Promise<{ code: string; deleted: boolean }> {
    return request(
      `/api/trading/positions/${market}/${encodeURIComponent(code)}?mode=${mode}`,
      { method: "DELETE" }
    );
  },

  previewRealImportImage(
    market: TradeMarket | "auto",
    image: string,
    purchaseRate = 0
  ): Promise<RealImportPreviewResponse> {
    return request("/api/trading/real/import/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ market, image, purchaseRate }),
    });
  },

  previewRealImportRows(
    market: TradeMarket,
    rows: Array<Record<string, unknown>>,
    purchaseRate = 0
  ): Promise<RealImportPreviewResponse> {
    return request("/api/trading/real/import/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ market, rows, purchaseRate }),
    });
  },

  confirmRealImport(
    market: TradeMarket,
    orders: RealStockConfirmOrder[] | RealFundConfirmOrder[]
  ): Promise<RealImportConfirmResult> {
    return request("/api/trading/real/import/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ market, orders }),
    });
  },
};
