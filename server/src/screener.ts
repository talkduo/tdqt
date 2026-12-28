import { fetchQuotesFast, StockUpstreamError } from "./stocks";

export type StockSnapshot = {
  code: string;
  name: string;
  market: "SH" | "SZ";
  board: "main" | "chinext" | "star";
  price: number | null;
  percent: number | null;
  change: number | null;
  volume: number | null;
  amount: number | null;
  amplitude: number | null;
  turnover: number | null;
  pe: number | null;
  peTtm: number | null;
  pb: number | null;
  marketCap: number | null;
  floatCap: number | null;
  change60d: number | null;
  changeYtd: number | null;
  high: number | null;
  low: number | null;
  open: number | null;
  yesterday: number | null;
};

export type ScreenFilters = {
  market?: string;
  board?: string;
  keyword?: string;
  excludeSt?: boolean;
  priceMin?: number;
  priceMax?: number;
  percentMin?: number;
  percentMax?: number;
  amplitudeMin?: number;
  amplitudeMax?: number;
  change60dMin?: number;
  change60dMax?: number;
  changeYtdMin?: number;
  changeYtdMax?: number;
  volumeMin?: number;
  volumeMax?: number;
  amountMin?: number;
  amountMax?: number;
  turnoverMin?: number;
  turnoverMax?: number;
  peMin?: number;
  peMax?: number;
  pbMin?: number;
  pbMax?: number;
  marketCapMin?: number;
  marketCapMax?: number;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  limit?: number;
};

export type ScreenResult = {
  total: number;
  updatedAt: string;
  items: StockSnapshot[];
};

const pageSize = 100;
const snapshotTtlMs = 60_000;
// 上游失败时最多回退到 5 分钟内的旧快照，避免长时间使用过期数据
const snapshotStaleFallbackMs = 5 * 60_000;

type RawRow = Record<string, unknown>;

let cache: { at: number; items: StockSnapshot[] } | null = null;
let inflight: Promise<StockSnapshot[]> | null = null;

function toNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value !== "string" || !value.trim() || value.trim() === "-") {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function detectMarketBoard(rawCode: string): {
  code: string;
  market: "SH" | "SZ";
  board: "main" | "chinext" | "star";
} | null {
  const value = rawCode.trim().toLowerCase();
  const match = value.match(/^(sh|sz)(\d{6})$/);

  if (!match) {
    return null;
  }

  const market: "SH" | "SZ" = match[1] === "sh" ? "SH" : "SZ";
  const digits = match[2];
  let board: "main" | "chinext" | "star" = "main";

  if (market === "SH") {
    if (/^(688|689)/.test(digits)) {
      board = "star";
    } else if (!/^60/.test(digits)) {
      return null;
    }
  } else if (/^30/.test(digits)) {
    board = "chinext";
  } else if (!/^00/.test(digits)) {
    return null;
  }

  return { code: `${market}${digits}`, market, board };
}

function mapRow(row: RawRow): StockSnapshot | null {
  const detected = detectMarketBoard(String(row.code ?? ""));

  if (!detected) {
    return null;
  }

  const amountWan = toNumber(row.turnover);
  const floatCapYi = toNumber(row.ltsz);
  const marketCapYi = toNumber(row.zsz);
  const peTtm = toNumber(row.pe_ttm);

  return {
    code: detected.code,
    name: String(row.name ?? "").trim() || detected.code,
    market: detected.market,
    board: detected.board,
    price: toNumber(row.zxj),
    percent: toNumber(row.zdf),
    change: toNumber(row.zd),
    volume: toNumber(row.volume),
    amount: amountWan === null ? null : amountWan * 10000,
    amplitude: toNumber(row.zf),
    turnover: toNumber(row.hsl),
    pe: peTtm,
    peTtm,
    pb: toNumber(row.pn),
    marketCap: marketCapYi === null ? null : marketCapYi * 100000000,
    floatCap: floatCapYi === null ? null : floatCapYi * 100000000,
    change60d: toNumber(row.zdf_d60),
    changeYtd: toNumber(row.zdf_y),
    high: null,
    low: null,
    open: null,
    yesterday: null,
  };
}

async function fetchPageOnce(
  offset: number
): Promise<{ total: number; rows: RawRow[] }> {
  const url = new URL(
    "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList"
  );
  url.searchParams.set("board_code", "aStock");
  url.searchParams.set("sort_type", "price");
  url.searchParams.set("direct", "down");
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("count", String(pageSize));

  let response: Response;

  try {
    response = await fetch(url, {
      headers: {
        Referer: "https://gu.qq.com/",
        "User-Agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new StockUpstreamError("股票列表数据源请求超时");
  }

  if (!response.ok) {
    throw new StockUpstreamError(
      `股票列表数据源返回异常（HTTP ${response.status}）`
    );
  }

  let payload: {
    code?: number;
    msg?: string;
    data?: { total?: number; rank_list?: RawRow[] };
  };

  try {
    payload = (await response.json()) as {
      code?: number;
      msg?: string;
      data?: { total?: number; rank_list?: RawRow[] };
    };
  } catch {
    throw new StockUpstreamError("股票列表数据源返回格式异常");
  }

  if (payload.code !== 0 || !Array.isArray(payload.data?.rank_list)) {
    throw new StockUpstreamError(
      `股票列表数据源返回异常：${payload.msg || "未知错误"}`
    );
  }

  return {
    total: Number(payload.data?.total ?? 0),
    rows: payload.data.rank_list,
  };
}

async function fetchPage(
  offset: number
): Promise<{ total: number; rows: RawRow[] }> {
  let lastError: unknown;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await fetchPageOnce(offset);
    } catch (error) {
      lastError = error;

      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new StockUpstreamError("股票列表数据源暂时不可用");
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

export async function getMarketSnapshot(): Promise<StockSnapshot[]> {
  if (cache && Date.now() - cache.at < snapshotTtlMs) {
    return cache.items;
  }

  if (inflight) {
    return inflight;
  }

  inflight = (async () => {
    try {
      const first = await fetchPage(0);
      const total = first.total || first.rows.length;
      const offsets: number[] = [];

      for (let offset = pageSize; offset < total; offset += pageSize) {
        offsets.push(offset);
      }

      const rest = await mapLimit(offsets, 4, (offset) => fetchPage(offset));
      const rows = [first.rows, ...rest.map((item) => item.rows)].flat();
      const items = rows
        .map(mapRow)
        .filter((item): item is StockSnapshot => item !== null);
      cache = { at: Date.now(), items };
      return items;
    } catch (error) {
      if (cache && Date.now() - cache.at <= snapshotStaleFallbackMs) {
        return cache.items;
      }

      if (error instanceof StockUpstreamError) {
        throw error;
      }

      throw new StockUpstreamError("股票列表数据源暂时不可用，请稍后重试");
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

function inRange(
  value: number | null,
  min?: number,
  max?: number
): boolean {
  if (min === undefined && max === undefined) {
    return true;
  }

  if (value === null) {
    return false;
  }

  if (min !== undefined && value < min) {
    return false;
  }

  if (max !== undefined && value > max) {
    return false;
  }

  return true;
}

const sortFields: Record<string, keyof StockSnapshot> = {
  percent: "percent",
  price: "price",
  amplitude: "amplitude",
  change: "change",
  change60d: "change60d",
  changeYtd: "changeYtd",
  volume: "volume",
  amount: "amount",
  turnover: "turnover",
  pe: "pe",
  peTtm: "peTtm",
  pb: "pb",
  marketCap: "marketCap",
  floatCap: "floatCap",
  code: "code",
  name: "name",
};

export function normalizeFilters(input: ScreenFilters): ScreenFilters {
  const numericKeys: Array<
    Exclude<keyof ScreenFilters, "market" | "board" | "keyword" | "excludeSt" | "sortBy" | "sortOrder" | "limit">
  > = [
    "priceMin",
    "priceMax",
    "percentMin",
    "percentMax",
    "amplitudeMin",
    "amplitudeMax",
    "change60dMin",
    "change60dMax",
    "changeYtdMin",
    "changeYtdMax",
    "volumeMin",
    "volumeMax",
    "amountMin",
    "amountMax",
    "turnoverMin",
    "turnoverMax",
    "peMin",
    "peMax",
    "pbMin",
    "pbMax",
    "marketCapMin",
    "marketCapMax",
  ];
  const result: ScreenFilters = {};

  for (const key of numericKeys) {
    const raw = input[key];

    if (raw !== undefined && raw !== null && raw !== ("" as unknown)) {
      const value = Number(raw);

      if (Number.isFinite(value)) {
        result[key] = value;
      }
    }
  }

  if (typeof input.market === "string" && input.market.trim()) {
    result.market = input.market.trim().toUpperCase();
  }

  if (typeof input.board === "string" && input.board.trim()) {
    result.board = input.board.trim().toLowerCase();
  }

  if (typeof input.keyword === "string" && input.keyword.trim()) {
    result.keyword = input.keyword.trim();
  }

  result.excludeSt = Boolean(input.excludeSt);

  if (typeof input.sortBy === "string" && input.sortBy in sortFields) {
    result.sortBy = input.sortBy;
  }

  result.sortOrder = input.sortOrder === "asc" ? "asc" : "desc";

  if (input.limit !== undefined) {
    const limit = Math.floor(Number(input.limit));

    if (Number.isFinite(limit) && limit > 0) {
      result.limit = Math.min(200, limit);
    }
  }

  return result;
}

export async function screenStocks(
  rawFilters: ScreenFilters
): Promise<ScreenResult> {
  const filters = normalizeFilters(rawFilters);
  const snapshot = await getMarketSnapshot();
  const markets = filters.market
    ? filters.market.split(",").map((item) => item.trim()).filter(Boolean)
    : [];
  const boards = filters.board
    ? filters.board.split(",").map((item) => item.trim()).filter(Boolean)
    : [];
  const keyword = filters.keyword?.toUpperCase();

  const filtered = snapshot.filter((item) => {
    if (
      markets.length > 0 &&
      !markets.includes("ALL") &&
      !markets.includes(item.market)
    ) {
      return false;
    }

    if (boards.length > 0 && !boards.includes(item.board)) {
      return false;
    }

    if (
      filters.excludeSt &&
      /ST|退/i.test(item.name)
    ) {
      return false;
    }

    if (
      keyword &&
      !item.code.toUpperCase().includes(keyword) &&
      !item.name.toUpperCase().includes(keyword)
    ) {
      return false;
    }

    return (
      inRange(item.price, filters.priceMin, filters.priceMax) &&
      inRange(item.percent, filters.percentMin, filters.percentMax) &&
      inRange(item.amplitude, filters.amplitudeMin, filters.amplitudeMax) &&
      inRange(item.change60d, filters.change60dMin, filters.change60dMax) &&
      inRange(item.changeYtd, filters.changeYtdMin, filters.changeYtdMax) &&
      inRange(item.volume, filters.volumeMin, filters.volumeMax) &&
      inRange(item.amount, filters.amountMin, filters.amountMax) &&
      inRange(item.turnover, filters.turnoverMin, filters.turnoverMax) &&
      inRange(item.pe, filters.peMin, filters.peMax) &&
      inRange(item.pb, filters.pbMin, filters.pbMax) &&
      inRange(item.marketCap, filters.marketCapMin, filters.marketCapMax)
    );
  });

  const sortKey = sortFields[filters.sortBy || "percent"] ?? "percent";
  const direction = filters.sortOrder === "asc" ? 1 : -1;

  filtered.sort((left, right) => {
    const a = left[sortKey];
    const b = right[sortKey];

    if (typeof a === "string" || typeof b === "string") {
      return String(a ?? "").localeCompare(String(b ?? "")) * direction;
    }

    if (a === null && b === null) {
      return 0;
    }

    if (a === null) {
      return 1;
    }

    if (b === null) {
      return -1;
    }

    return ((a as number) - (b as number)) * direction;
  });

  const limit = filters.limit ?? 30;

  return {
    total: filtered.length,
    // 返回实际快照抓取时间，而不是本次筛选时间，便于判断数据新鲜度
    updatedAt: new Date(cache?.at ?? Date.now()).toISOString(),
    items: filtered.slice(0, limit),
  };
}

export type MarketStatus = {
  today: string;
  weekday: string;
  time: string;
  latestTradingDate: string;
  phase: "trading" | "preopen" | "closed";
  isTradingDay: boolean;
};

let marketStatusCache: { at: number; value: MarketStatus } | null = null;
const marketStatusTtlMs = 30_000;
const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function getShanghaiNow(now: Date): {
  date: string;
  time: string;
  weekday: string;
} {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(now);
  const values: Record<string, string> = {};

  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = part.value;
    }
  }

  const year = Number(values.year);
  const month = Number(values.month);
  const day = Number(values.day);
  const date = `${values.year}-${values.month}-${values.day}`;
  const weekday = weekdays[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  return { date, time: `${values.hour}:${values.minute}`, weekday };
}

export async function getMarketStatus(): Promise<MarketStatus> {
  if (
    marketStatusCache &&
    Date.now() - marketStatusCache.at < marketStatusTtlMs
  ) {
    return marketStatusCache.value;
  }

  const now = getShanghaiNow(new Date());
  const weekdayIndex = new Date(
    Date.UTC(
      Number(now.date.slice(0, 4)),
      Number(now.date.slice(5, 7)) - 1,
      Number(now.date.slice(8, 10))
    )
  ).getUTCDay();
  const isWeekend = weekdayIndex === 0 || weekdayIndex === 6;
  let latestTradingDate = "";

  try {
    const result = await fetchQuotesFast(["SH000001"]);
    const timestamp = result["SH000001"]?.quote?.timestamp ?? "";
    const match = timestamp.match(/^(\d{4}-\d{2}-\d{2})/);

    if (match) {
      latestTradingDate = match[1];
    }
  } catch {
    // 指数行情不可用时回退为按周末与时间判断
  }

  if (!latestTradingDate) {
    if (isWeekend) {
      const d = new Date(
        Date.UTC(
          Number(now.date.slice(0, 4)),
          Number(now.date.slice(5, 7)) - 1,
          Number(now.date.slice(8, 10))
        )
      );

      do {
        d.setUTCDate(d.getUTCDate() - 1);
      } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);

      latestTradingDate = d.toISOString().slice(0, 10);
    } else {
      latestTradingDate = now.date;
    }
  }

  let phase: MarketStatus["phase"];

  if (isWeekend) {
    phase = "closed";
  } else if (latestTradingDate === now.date) {
    phase = now.time < "09:30" ? "preopen" : "trading";
  } else if (now.time < "09:30") {
    phase = "preopen";
  } else {
    phase = "closed";
  }

  const value: MarketStatus = {
    today: now.date,
    weekday: now.weekday,
    time: now.time,
    latestTradingDate,
    phase,
    isTradingDay: latestTradingDate === now.date,
  };
  marketStatusCache = { at: Date.now(), value };
  return value;
}
