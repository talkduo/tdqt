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
  createdAt: string;
  quote: Quote | null;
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
};

export type ChartChatResult = {
  answer: string;
  steps: AiSearchStep[];
};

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

  addWatch(code: string): Promise<{ item: WatchItem }> {
    return request("/api/watchlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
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

  aiSearch(query: string): Promise<AiSearchResult> {
    return request("/api/ai/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
  },

  chartChat(input: ChartChatInput): Promise<ChartChatResult> {
    return request("/api/ai/chart-chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
};
