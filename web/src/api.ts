export type Quote = {
  code: string;
  name: string;
  now: number;
  low: number;
  high: number;
  percent: number;
  yesterday: number;
  source?: string;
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

export type KlineResult = {
  code: string;
  period: string;
  adjust: string;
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
    params: { period: string; from?: string; to?: string; adjust?: string }
  ): Promise<KlineResult> {
    const query = new URLSearchParams();
    query.set("period", params.period);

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
};
