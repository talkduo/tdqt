import { akshareCall, akshareAvailable } from "./akshare";
import { getFundDirectoryMap, fetchFundRecentNav, fetchFundNavSeriesForAnalysis } from "./funds";
import { execSql, query } from "./db";
import { getMarketStatus } from "./screener";
import { StockInputError, StockUpstreamError } from "./stocks";

export type FundRankingItem = {
  code: string;
  name: string;
  type: string;
  category: string;
  date: string;
  nav: number;
  accumulatedNav: number | null;
  dayPercent: number | null;
  return1w: number | null;
  return1m: number | null;
  return3m: number | null;
  return6m: number | null;
  return1y: number | null;
  return2y?: number | null;
  return3y?: number | null;
  returnYtd: number | null;
  returnSince: number | null;
  inceptionDate: string;
  assetCode?: string;
  market?: "OF" | "SH" | "SZ";
  exchangeTraded?: boolean;
  money?: boolean;
  sevenDayYield?: number | null;
  tenThousandYield?: number | null;
};

export type FundScreenMatch = FundRankingItem & {
  latestDate: string;
  periodReturn: number;
  positiveDays: number;
  tradingDays: number;
  maxDrawdown: number;
  worstDay: number;
  note: string;
  histMaxDrawdown?: number;
  currentDrawdown?: number;
  recoveryFromTrough?: number;
  drawdownPeakDate?: string;
  drawdownPeakNav?: number;
  drawdownTroughDate?: string;
  drawdownTroughNav?: number;
  repaired?: boolean;
  highYears?: number;
  highNav?: number;
  highDate?: string;
  high1y?: number;
};

export type FundScreenHooks = {
  signal?: AbortSignal;
  onProgress?: (checked: number, total: number, matched: number) => void;
  onMatch?: (item: FundScreenMatch) => void;
};

export type FundScreenResult = {
  dataDate: string;
  total: number;
  candidatesChecked: number;
  failedCount: number;
  truncated: boolean;
  items: FundScreenMatch[];
  filters: Record<string, unknown>;
};

const rankingTtlMs = 5 * 60 * 1000;
const rankingCache = new Map<
  string,
  { at: number; dataDate: string; items: FundRankingItem[] }
>();
const rankingInflight = new Map<string, Promise<FundRankingItem[]>>();

function toNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function categoryOf(name: string, type: string): string {
  const source = `${type} ${name}`;

  if (/QDII/i.test(source)) {
    return "QDII";
  }

  if (/FOF/i.test(source)) {
    return "FOF";
  }

  if (/货币/.test(type)) {
    return "货币型";
  }

  if (/债券/.test(type)) {
    return "债券型";
  }

  if (/指数/.test(type) || /ETF|指数/.test(name)) {
    return "指数型";
  }

  if (/股票/.test(type)) {
    return "股票型";
  }

  if (/混合/.test(type)) {
    return "混合型";
  }

  return "其他";
}

function resolveFundType(value: string | undefined): {
  ft: string;
  label: string;
  keyword: string | null;
} {
  const raw = String(value ?? "").trim();

  if (!raw || /^(全部|所有|all)$/i.test(raw)) {
    return { ft: "all", label: "全部", keyword: null };
  }

  const normalized = raw.toUpperCase();

  if (/QDII/.test(normalized)) {
    return { ft: "qdii", label: "QDII", keyword: null };
  }

  if (/FOF/.test(normalized)) {
    return { ft: "fof", label: "FOF", keyword: null };
  }

  if (/货币/.test(raw)) {
    return { ft: "hb", label: "货币型", keyword: "货币" };
  }

  if (/债券|纯债|固收/.test(raw)) {
    return { ft: "zq", label: "债券型", keyword: null };
  }

  if (/指数|ETF/i.test(raw)) {
    return { ft: "zs", label: "指数型", keyword: null };
  }

  if (/股票/.test(raw)) {
    return { ft: "gp", label: "股票型", keyword: null };
  }

  if (/混合/.test(raw)) {
    return { ft: "hh", label: "混合型", keyword: null };
  }

  return { ft: "all", label: raw, keyword: raw };
}

function parseRankingPayload(source: string): {
  rows: string[][];
  dataDate: string;
} {
  const match = source.match(/datas:\[(.*)\],allRecords:/s);

  if (!match) {
    throw new StockUpstreamError("基金排行数据格式异常");
  }

  let rows: string[][] = [];

  try {
    const parsed = JSON.parse(`[${match[1]}]`) as unknown[];

    rows = parsed
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.split(","));
  } catch {
    throw new StockUpstreamError("基金排行数据解析失败");
  }

  const dataDate =
    rows.find((row) => /^\d{4}-\d{2}-\d{2}$/.test(row[3] ?? ""))?.[3] ?? "";

  return { rows, dataDate };
}

async function requestFundRanking(
  ft: string,
  market: { latestTradingDate: string }
): Promise<{ dataDate: string; rawRows: string[][] }> {
  const end = market.latestTradingDate;
  const endDate = new Date(`${end}T00:00:00Z`);
  const startDate = new Date(endDate.getTime() - 35 * 24 * 60 * 60 * 1000);
  const start = startDate.toISOString().slice(0, 10);
  const params = new URLSearchParams({
    op: "ph",
    dt: "kf",
    ft,
    rs: "",
    gs: "0",
    sc: "1yzf",
    st: "desc",
    sd: start,
    ed: end,
    qdii: "",
    tabSubtype: ",,,,,",
    pi: "1",
    pn: "21000",
    dx: "1",
    v: String(Math.random()),
  });
  const url = `https://fund.eastmoney.com/data/rankhandler.aspx?${params.toString()}`;
  const response = await fetch(url, {
    headers: {
      Referer: "https://fund.eastmoney.com/data/fundranking.html",
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new StockUpstreamError(`基金排行接口返回异常（HTTP ${response.status}）`);
  }

  const text = await response.text();
  const parsed = parseRankingPayload(text);
  return { dataDate: parsed.dataDate, rawRows: parsed.rows };
}

type RawAkshareFund = {
  code?: unknown;
  name?: unknown;
  type?: unknown;
  date?: unknown;
  nav?: unknown;
  accumulatedNav?: unknown;
  dayPercent?: unknown;
  return1w?: unknown;
  return1m?: unknown;
  return3m?: unknown;
  return6m?: unknown;
  return1y?: unknown;
  return2y?: unknown;
  return3y?: unknown;
  returnYtd?: unknown;
  returnSince?: unknown;
  inceptionDate?: unknown;
  money?: unknown;
  exchangeTraded?: unknown;
  sevenDayYield?: unknown;
  tenThousandYield?: unknown;
};

function mapAkshareItem(
  raw: RawAkshareFund,
  directory: Map<string, { name: string; type: string }>
): FundRankingItem | null {
  const code = String(raw.code ?? "").trim();

  if (!/^\d{6}$/.test(code)) {
    return null;
  }

  const name =
    String(raw.name ?? "").trim() || directory.get(code)?.name || code;
  const money = Boolean(raw.money);
  const exchangeTraded = Boolean(raw.exchangeTraded);
  const type =
    String(raw.type ?? "").trim() ||
    (money ? "货币型" : directory.get(code)?.type ?? "");
  const nav = toNumber(raw.nav) ?? (money ? 1 : null);

  if (nav === null || nav <= 0) {
    return null;
  }

  const category = money ? "货币型" : categoryOf(name, type);
  const market: "OF" | "SH" | "SZ" = exchangeTraded
    ? code.startsWith("5")
      ? "SH"
      : "SZ"
    : "OF";

  return {
    code,
    name,
    type,
    category,
    date: String(raw.date ?? ""),
    nav,
    accumulatedNav: toNumber(raw.accumulatedNav),
    dayPercent: toNumber(raw.dayPercent),
    return1w: toNumber(raw.return1w),
    return1m: toNumber(raw.return1m),
    return3m: toNumber(raw.return3m),
    return6m: toNumber(raw.return6m),
    return1y: toNumber(raw.return1y),
    return2y: toNumber(raw.return2y),
    return3y: toNumber(raw.return3y),
    returnYtd: toNumber(raw.returnYtd),
    returnSince: toNumber(raw.returnSince),
    inceptionDate: String(raw.inceptionDate ?? ""),
    assetCode: exchangeTraded ? `${market}${code}` : `OF${code}`,
    market,
    exchangeTraded,
    money,
    sevenDayYield: toNumber(raw.sevenDayYield),
    tenThousandYield: toNumber(raw.tenThousandYield),
  };
}

async function fetchRanking(ft: string): Promise<{
  dataDate: string;
  items: FundRankingItem[];
  source: "akshare" | "eastmoney";
}> {
  const akCacheKey = "akshare:all";
  const cachedAk = rankingCache.get(akCacheKey);

  if (cachedAk && Date.now() - cachedAk.at < rankingTtlMs) {
    return {
      dataDate: cachedAk.dataDate,
      items: cachedAk.items,
      source: "akshare",
    };
  }

  const akInflight = rankingInflight.get(akCacheKey);

  if (akInflight) {
    const items = await akInflight;
    const dataDate =
      items.find((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.date))?.date ?? "";
    return { dataDate, items, source: "akshare" };
  }

  if (akshareAvailable()) {
    const promise = (async () => {
      const payload = await akshareCall<{
        dataDate?: string;
        items?: RawAkshareFund[];
      }>("ranking", {}, 90000);
      const rawItems = payload.items ?? [];

      if (rawItems.length === 0) {
        throw new StockUpstreamError("AkShare 基金排行数据为空");
      }

      const directory = await getFundDirectoryMap().catch(
        () => new Map<string, { name: string; type: string }>()
      );
      const deduped = new Map<string, FundRankingItem>();

      for (const raw of rawItems) {
        const item = mapAkshareItem(raw, directory);

        if (item && !deduped.has(item.code)) {
          deduped.set(item.code, item);
        }
      }

      const items = Array.from(deduped.values());

      if (items.length === 0) {
        throw new StockUpstreamError("AkShare 基金排行数据无法解析");
      }

      return items;
    })();

    rankingInflight.set(akCacheKey, promise);

    try {
      const items = await promise;
      const dataDate =
        items.find((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.date))?.date ??
        "";
      rankingCache.set(akCacheKey, { at: Date.now(), dataDate, items });
      return { dataDate, items, source: "akshare" };
    } catch {
      // AkShare 不可用时回退到东方财富直连接口
    } finally {
      rankingInflight.delete(akCacheKey);
    }
  }

  const httpCacheKey = `http:${ft}`;
  const cachedHttp = rankingCache.get(httpCacheKey);

  if (cachedHttp && Date.now() - cachedHttp.at < rankingTtlMs) {
    return {
      dataDate: cachedHttp.dataDate,
      items: cachedHttp.items,
      source: "eastmoney",
    };
  }

  const httpInflight = rankingInflight.get(httpCacheKey);

  if (httpInflight) {
    const items = await httpInflight;
    const dataDate =
      items.find((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.date))?.date ?? "";
    return { dataDate, items, source: "eastmoney" };
  }

  const promise = (async () => {
    const market = await getMarketStatus();
    const payload = await requestFundRanking(ft, market);
    const directory = await getFundDirectoryMap().catch(
      () => new Map<string, { name: string; type: string }>()
    );
    const items: FundRankingItem[] = [];

    for (const row of payload.rawRows) {
      const code = String(row[0] ?? "").trim();

      if (!/^\d{6}$/.test(code)) {
        continue;
      }

      const name = String(row[1] ?? "").trim() || directory.get(code)?.name || code;
      const type = directory.get(code)?.type ?? "";
      const nav = toNumber(row[4]);

      if (nav === null || nav <= 0) {
        continue;
      }

      items.push({
        code,
        name,
        type,
        category: categoryOf(name, type),
        date: String(row[3] ?? ""),
        nav,
        accumulatedNav: toNumber(row[5]),
        dayPercent: toNumber(row[6]),
        return1w: toNumber(row[7]),
        return1m: toNumber(row[8]),
        return3m: toNumber(row[9]),
        return6m: toNumber(row[10]),
        return1y: toNumber(row[11]),
        return2y: toNumber(row[12]),
        return3y: toNumber(row[13]),
        returnYtd: toNumber(row[14]),
        returnSince: toNumber(row[15]),
        inceptionDate: String(row[16] ?? ""),
        assetCode: `OF${code}`,
        market: "OF",
        exchangeTraded: false,
        money: false,
      });
    }

    return items;
  })();

  rankingInflight.set(httpCacheKey, promise);

  try {
    const items = await promise;
    const dataDate =
      items.find((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.date))?.date ?? "";
    rankingCache.set(httpCacheKey, { at: Date.now(), dataDate, items });
    return { dataDate, items, source: "eastmoney" };
  } finally {
    rankingInflight.delete(httpCacheKey);
  }
}

export async function warmupFundRanking(): Promise<void> {
  await fetchRanking("all");
}

function inRange(value: number | null, min?: number, max?: number): boolean {
  if (min === undefined && max === undefined) {
    return true;
  }

  if (value === null) {
    return false;
  }

  if (min !== undefined && value < min - 1e-9) {
    return false;
  }

  if (max !== undefined && value > max + 1e-9) {
    return false;
  }

  return true;
}

function normalizeRatio(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  return value > 1 ? value / 100 : value;
}

function fundSatisfiesMinAge(
  item: FundRankingItem,
  minAgeYears: number
): boolean {
  if (!Number.isFinite(minAgeYears) || minAgeYears <= 0) {
    return true;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(item.inceptionDate)) {
    const cutoff = new Date();
    cutoff.setFullYear(cutoff.getFullYear() - Math.ceil(minAgeYears));
    return item.inceptionDate <= cutoff.toISOString().slice(0, 10);
  }

  // AkShare 排行未直接提供成立日期；近 N 年收益存在即说明基金已运作满 N 年
  const inferredAgeYears =
    item.return3y !== null && item.return3y !== undefined
      ? 3
      : item.return2y !== null && item.return2y !== undefined
        ? 2
        : item.return1y !== null && item.return1y !== undefined
          ? 1
          : 0;
  return inferredAgeYears >= minAgeYears;
}

function pickCandidatePool(
  candidates: FundRankingItem[],
  poolLimit: number,
  grouped: boolean
): FundRankingItem[] {
  const sortBy = (
    list: FundRankingItem[],
    key: "return1m" | "return1w"
  ): FundRankingItem[] =>
    [...list].sort((left, right) => {
      const lv = left[key];
      const rv = right[key];

      if (lv === null && rv === null) {
        return left.code.localeCompare(right.code);
      }

      if (lv === null) {
        return 1;
      }

      if (rv === null) {
        return -1;
      }

      return rv - lv;
    });

  if (!grouped) {
    const half = Math.ceil(poolLimit / 2);
    return Array.from(
      new Map(
        [
          ...sortBy(candidates, "return1m").slice(0, half),
          ...sortBy(candidates, "return1w").slice(0, poolLimit - half),
        ].map((item) => [item.code, item])
      ).values()
    ).slice(0, poolLimit);
  }

  const groups = new Map<string, FundRankingItem[]>();

  for (const item of candidates) {
    const list = groups.get(item.category) ?? [];
    list.push(item);
    groups.set(item.category, list);
  }

  const perGroup = Math.max(2, Math.floor(poolLimit / Math.max(1, groups.size)));
  const pool = new Map<string, FundRankingItem>();

  for (const list of groups.values()) {
    const first = Math.ceil(perGroup / 2);
    const second = perGroup - first;

    for (const item of sortBy(list, "return1m").slice(0, first)) {
      pool.set(item.code, item);
    }

    for (const item of sortBy(list, "return1w").slice(0, second)) {
      pool.set(item.code, item);
    }
  }

  return Array.from(pool.values()).slice(0, poolLimit);
}


type DrawdownMetrics = {
  maxDrawdown: number;
  peakDate: string;
  peakNav: number;
  troughDate: string;
  troughNav: number;
  currentDrawdown: number;
  recoveryFromTrough: number;
  repaired: boolean;
  latestDate: string;
  latestNav: number;
};

type CachedDrawdownRow = {
  code: string;
  window_years: number;
  max_drawdown: number;
  peak_date: string;
  peak_nav: number;
  trough_date: string;
  trough_nav: number;
  current_drawdown: number;
  recovery_from_trough: number;
  repaired: number;
  latest_date: string;
  latest_nav: number;
  computed_at: number;
};

const drawdownMetricCache = new Map<string, DrawdownMetrics>();
const drawdownCacheTtlMs = 24 * 60 * 60 * 1000;

function shiftDateYears(date: string, years: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);

  if (!Number.isFinite(parsed.getTime())) {
    return date;
  }

  parsed.setUTCFullYear(parsed.getUTCFullYear() - years);
  return parsed.toISOString().slice(0, 10);
}

function computeFundDrawdown(
  points: Array<{ date: string; nav: number }>,
  windowYears: number
): DrawdownMetrics | null {
  if (points.length < 2) {
    return null;
  }

  const latestDate = points[points.length - 1].date;
  const cutoff =
    windowYears > 0 ? shiftDateYears(latestDate, windowYears) : "";
  const window = cutoff
    ? points.filter((point) => point.date >= cutoff)
    : points;

  if (window.length < 2) {
    return null;
  }

  let peakNav = window[0].nav;
  let peakDate = window[0].date;
  let troughNav = window[0].nav;
  let troughDate = window[0].date;
  let maxDrawdown = 0;

  for (const point of window) {
    if (point.nav > peakNav) {
      peakNav = point.nav;
      peakDate = point.date;
    }

    const drawdown = ((peakNav - point.nav) / peakNav) * 100;

    if (drawdown > maxDrawdown) {
      maxDrawdown = drawdown;
      troughNav = point.nav;
      troughDate = point.date;
    }
  }

  const latestNav = window[window.length - 1].nav;
  const currentDrawdown = ((peakNav - latestNav) / peakNav) * 100;
  const recoveryFromTrough = (latestNav / troughNav - 1) * 100;

  return {
    maxDrawdown,
    peakDate,
    peakNav,
    troughDate,
    troughNav,
    currentDrawdown,
    recoveryFromTrough,
    repaired: latestNav >= peakNav - 1e-9,
    latestDate,
    latestNav,
  };
}

function normalizeDrawdownMetrics(
  metrics: DrawdownMetrics
): DrawdownMetrics {
  return {
    ...metrics,
    maxDrawdown: Number(metrics.maxDrawdown.toFixed(4)),
    currentDrawdown: Number(metrics.currentDrawdown.toFixed(4)),
    recoveryFromTrough: Number(metrics.recoveryFromTrough.toFixed(4)),
  };
}

async function loadDrawdownCache(windowYears: number): Promise<void> {
  try {
    const { rows } = await query<CachedDrawdownRow>(
      "SELECT * FROM fund_drawdown_cache WHERE window_years = $1",
      [windowYears]
    );
    const now = Date.now();

    for (const row of rows) {
      if (now - Number(row.computed_at) > drawdownCacheTtlMs) {
        continue;
      }

      const key = `${row.code}:${windowYears}`;

      if (drawdownMetricCache.has(key)) {
        continue;
      }

      drawdownMetricCache.set(key, {
        maxDrawdown: Number(row.max_drawdown),
        peakDate: String(row.peak_date),
        peakNav: Number(row.peak_nav),
        troughDate: String(row.trough_date),
        troughNav: Number(row.trough_nav),
        currentDrawdown: Number(row.current_drawdown),
        recoveryFromTrough: Number(row.recovery_from_trough),
        repaired: Boolean(row.repaired),
        latestDate: String(row.latest_date),
        latestNav: Number(row.latest_nav),
      });
    }
  } catch {
    // 缓存不可用时仍可正常分析
  }
}

async function saveDrawdownCache(
  entries: Array<{ code: string; windowYears: number; metrics: DrawdownMetrics }>
): Promise<void> {
  if (entries.length === 0) {
    return;
  }

  try {
    execSql("BEGIN");

    for (const entry of entries) {
      const metrics = entry.metrics;
      await query(
        `INSERT OR REPLACE INTO fund_drawdown_cache
          (code, window_years, max_drawdown, peak_date, peak_nav, trough_date, trough_nav,
           current_drawdown, recovery_from_trough, repaired, latest_date, latest_nav, computed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          entry.code,
          entry.windowYears,
          metrics.maxDrawdown,
          metrics.peakDate,
          metrics.peakNav,
          metrics.troughDate,
          metrics.troughNav,
          metrics.currentDrawdown,
          metrics.recoveryFromTrough,
          metrics.repaired ? 1 : 0,
          metrics.latestDate,
          metrics.latestNav,
          Date.now(),
        ]
      );
    }

    execSql("COMMIT");
  } catch {
    try {
      execSql("ROLLBACK");
    } catch {
      // 忽略回滚异常
    }
  }
}

type HighMetrics = {
  highNav: number;
  highDate: string;
  latestDate: string;
  latestNav: number;
};

type CachedHighRow = {
  code: string;
  lookback_years: number;
  high_nav: number;
  high_date: string;
  latest_date: string;
  latest_nav: number;
  computed_at: number;
};

const highMetricCache = new Map<string, HighMetrics>();
const highCacheTtlMs = 24 * 60 * 60 * 1000;

function computeHighMetrics(
  points: Array<{ date: string; nav: number }>,
  lookbackYears: number
): HighMetrics | null {
  if (points.length < 1) {
    return null;
  }

  const latestPoint = points[points.length - 1];
  const cutoff = shiftDateYears(latestPoint.date, lookbackYears);
  const window = points.filter((point) => point.date >= cutoff);
  const scoped = window.length > 0 ? window : points;
  let highNav = scoped[0].nav;
  let highDate = scoped[0].date;

  for (const point of scoped) {
    if (point.nav > highNav) {
      highNav = point.nav;
      highDate = point.date;
    }
  }

  return {
    highNav,
    highDate,
    latestDate: latestPoint.date,
    latestNav: latestPoint.nav,
  };
}

async function loadHighCache(lookbackYears: number): Promise<void> {
  try {
    const { rows } = await query<CachedHighRow>(
      "SELECT * FROM fund_high_cache WHERE lookback_years = $1",
      [lookbackYears]
    );
    const now = Date.now();

    for (const row of rows) {
      if (now - Number(row.computed_at) > highCacheTtlMs) {
        continue;
      }
      const key = `${row.code}:${lookbackYears}`;
      if (highMetricCache.has(key)) {
        continue;
      }
      highMetricCache.set(key, {
        highNav: Number(row.high_nav),
        highDate: String(row.high_date),
        latestDate: String(row.latest_date),
        latestNav: Number(row.latest_nav),
      });
    }
  } catch {
    // 缓存不可用时仍可正常分析
  }
}

async function saveHighCache(
  entries: Array<{ code: string; lookbackYears: number; metrics: HighMetrics }>
): Promise<void> {
  if (entries.length === 0) return;
  try {
    execSql("BEGIN");
    for (const entry of entries) {
      const m = entry.metrics;
      await query(
        `INSERT OR REPLACE INTO fund_high_cache
          (code, lookback_years, high_nav, high_date, latest_date, latest_nav, computed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          entry.code,
          entry.lookbackYears,
          m.highNav,
          m.highDate,
          m.latestDate,
          m.latestNav,
          Date.now(),
        ]
      );
    }
    execSql("COMMIT");
  } catch {
    try {
      execSql("ROLLBACK");
    } catch {
      // 忽略回滚异常
    }
  }
}

export async function screenFunds(
  args: Record<string, unknown>,
  hooks?: FundScreenHooks
): Promise<FundScreenResult> {
  const fundTypeRaw =
    typeof args.fundType === "string" ? args.fundType.trim() : undefined;
  const typeInfo = resolveFundType(fundTypeRaw);
  const keyword =
    typeof args.keyword === "string" ? args.keyword.trim().toLowerCase() : "";
  const minValue = (key: string) => {
    const value = Number(args[key]);
    return args[key] === undefined || args[key] === null || args[key] === ""
      ? undefined
      : Number.isFinite(value)
        ? value
        : undefined;
  };
  const requestedStableDays = minValue("stableDays");
  const rawStableDays = requestedStableDays ?? 0;
  const stableDays = Math.min(60, Math.max(0, Math.floor(rawStableDays)));
  const stableReturnMin = minValue("stableReturnMin") ?? 0;
  const stableReturnMax = minValue("stableReturnMax");
  const positiveRatioMin = normalizeRatio(minValue("positiveRatioMin"), 0.7);
  const maxDrawdownMax = minValue("maxDrawdownMax") ?? 2;
  const limitRaw = minValue("limit") ?? 50;
  const limit = Math.min(5000, Math.max(1, Math.floor(limitRaw)));
  const minAgeYears =
    minValue("minAgeYears") ??
    minValue("existYearsMin") ??
    minValue("inceptionYearsMin") ??
    minValue("establishedYearsMin");
  const candidatePool = Math.min(
    160,
    Math.max(20, Math.floor(minValue("candidatePool") ?? 120))
  );
  const drawdownYearsRaw = minValue("drawdownYears");
  const drawdownYears =
    drawdownYearsRaw === undefined
      ? 3
      : Math.min(20, Math.max(0, Math.floor(drawdownYearsRaw)));
  const histMaxDrawdownMin =
    minValue("histMaxDrawdownMin") ??
    minValue("maxDrawdownMin") ??
    minValue("drawdownMin");
  const histMaxDrawdownMax = minValue("histMaxDrawdownMax");
  const unrepairedOnly =
    args.unrepairedOnly === true ||
    args.unrepairedOnly === "true" ||
    args.unrepairedOnly === 1 ||
    args.drawdownUnrepaired === true;
  const lowPositionMax = minValue("lowPositionMax");
  const currentDrawdownMin = minValue("currentDrawdownMin");
  const useDrawdownAnalysis =
    histMaxDrawdownMin !== undefined ||
    histMaxDrawdownMax !== undefined ||
    unrepairedOnly ||
    lowPositionMax !== undefined ||
    currentDrawdownMin !== undefined ||
    drawdownYearsRaw !== undefined;
  const drawdownScanLimit = Math.min(
    5000,
    Math.max(1, Math.floor(minValue("drawdownScanLimit") ?? 5000))
  );
  const highYearsRaw =
    minValue("highYears") ?? minValue("highLookbackYears") ?? minValue("navHighYears");
  const high1yMin =
    minValue("high1yMin") ??
    minValue("yearHighMin") ??
    minValue("navHighMin") ??
    minValue("highMin");
  const high1yMax =
    minValue("high1yMax") ??
    minValue("yearHighMax") ??
    minValue("navHighMax") ??
    minValue("highMax");
  const highYears =
    highYearsRaw === undefined
      ? 1
      : Math.min(20, Math.max(1, Math.floor(highYearsRaw)));
  const useHighAnalysis =
    !useDrawdownAnalysis && (high1yMin !== undefined || high1yMax !== undefined);
  const highScanLimit = Math.min(
    50000,
    Math.max(1, Math.floor(minValue("highScanLimit") ?? minValue("scanLimit") ?? 50000))
  );
  const earlyStopAtLimit =
    args.earlyStopAtLimit === true ||
    args.earlyStopAtLimit === "true" ||
    args.earlyStopAtLimit === 1;
  const sortByRaw =
    typeof args.sortBy === "string" ? args.sortBy.trim() : "return1m";
  const sortOrder =
    typeof args.sortOrder === "string" && args.sortOrder === "asc"
      ? "asc"
      : "desc";

  const ranking = await fetchRanking(typeInfo.ft);
  let candidates = ranking.items;

  if (typeInfo.ft !== "all") {
    const targetCategory = typeInfo.label;

    candidates = candidates.filter((item) =>
      typeInfo.ft === "hb"
        ? item.money || item.category === "货币型" || /货币/.test(item.type)
        : item.category === targetCategory
    );
  }

  if (typeInfo.ft === "all" && typeInfo.keyword) {
    const needle = typeInfo.keyword.toLowerCase();
    candidates = candidates.filter(
      (item) =>
        item.name.toLowerCase().includes(needle) ||
        item.type.toLowerCase().includes(needle)
    );
  }

  if (keyword) {
    candidates = candidates.filter(
      (item) =>
        item.code.includes(keyword) ||
        item.name.toLowerCase().includes(keyword) ||
        item.type.toLowerCase().includes(keyword)
    );
  }

  const navAbove = minValue("navAbove");
  const navBelow = minValue("navBelow");

  candidates = candidates.filter((item) => {
    if (navAbove !== undefined && item.nav <= navAbove + 1e-9) {
      return false;
    }

    if (navBelow !== undefined && item.nav >= navBelow - 1e-9) {
      return false;
    }

    if (!inRange(item.nav, minValue("navMin"), minValue("navMax"))) {
      return false;
    }

    if (!inRange(item.dayPercent, minValue("dayPercentMin"), minValue("dayPercentMax"))) {
      return false;
    }

    if (!inRange(item.return1w, minValue("return1wMin"), minValue("return1wMax"))) {
      return false;
    }

    if (!inRange(item.return1m, minValue("return1mMin"), minValue("return1mMax"))) {
      return false;
    }

    if (!inRange(item.return3m, minValue("return3mMin"), minValue("return3mMax"))) {
      return false;
    }

    if (!inRange(item.return6m, minValue("return6mMin"), minValue("return6mMax"))) {
      return false;
    }

    if (!inRange(item.return1y, minValue("return1yMin"), minValue("return1yMax"))) {
      return false;
    }

    if (
      minAgeYears !== undefined &&
      !fundSatisfiesMinAge(item, minAgeYears)
    ) {
      return false;
    }

    return true;
  });

  const total = candidates.length;
  const filters: Record<string, unknown> = {
    source: ranking.source,
    fundType: typeInfo.label,
    minAgeYears: minAgeYears || undefined,
    stableDays: stableDays || undefined,
    stableReturnMin: stableDays ? stableReturnMin : undefined,
    stableReturnMax: stableDays ? stableReturnMax : undefined,
    positiveRatioMin: stableDays ? positiveRatioMin : undefined,
    maxDrawdownMax: stableDays ? maxDrawdownMax : undefined,
    drawdownYears: useDrawdownAnalysis ? drawdownYears : undefined,
    histMaxDrawdownMin: useDrawdownAnalysis ? histMaxDrawdownMin : undefined,
    histMaxDrawdownMax: useDrawdownAnalysis ? histMaxDrawdownMax : undefined,
    unrepairedOnly: useDrawdownAnalysis ? unrepairedOnly : undefined,
    lowPositionMax: useDrawdownAnalysis ? lowPositionMax : undefined,
    currentDrawdownMin: useDrawdownAnalysis ? currentDrawdownMin : undefined,
    highYears: useHighAnalysis ? highYears : undefined,
    high1yMin: useHighAnalysis ? high1yMin : undefined,
    high1yMax: useHighAnalysis ? high1yMax : undefined,
  };

  if (useDrawdownAnalysis) {
    const drawdownCandidates = candidates.filter((item) => !item.money);
    const pool = drawdownCandidates.slice(0, drawdownScanLimit);
    await loadDrawdownCache(drawdownYears);
    const matches: FundScreenMatch[] = [];
    const pendingCache: Array<{
      code: string;
      windowYears: number;
      metrics: DrawdownMetrics;
    }> = [];
    let checked = 0;
    let failed = 0;
    let cursor = 0;
    let streamedMatches = 0;

    const evaluate = (candidate: FundRankingItem, metrics: DrawdownMetrics) => {
      const repaired = metrics.repaired;

      if (
        histMaxDrawdownMin !== undefined &&
        metrics.maxDrawdown < histMaxDrawdownMin - 1e-9
      ) {
        return;
      }

      if (
        histMaxDrawdownMax !== undefined &&
        metrics.maxDrawdown > histMaxDrawdownMax + 1e-9
      ) {
        return;
      }

      if (unrepairedOnly && repaired) {
        return;
      }

      if (
        lowPositionMax !== undefined &&
        metrics.recoveryFromTrough > lowPositionMax + 1e-9
      ) {
        return;
      }

      if (
        currentDrawdownMin !== undefined &&
        metrics.currentDrawdown < currentDrawdownMin - 1e-9
      ) {
        return;
      }

      const periodLabel = drawdownYears > 0 ? `近${drawdownYears}年` : "成立以来";
      const recoveryPrefix = metrics.recoveryFromTrough >= 0 ? "+" : "";

      const matchedItem: FundScreenMatch = {
        ...candidate,
        latestDate: metrics.latestDate,
        periodReturn: -metrics.currentDrawdown,
        positiveDays: 0,
        tradingDays: 0,
        maxDrawdown: metrics.maxDrawdown,
        worstDay: 0,
        histMaxDrawdown: metrics.maxDrawdown,
        currentDrawdown: metrics.currentDrawdown,
        recoveryFromTrough: metrics.recoveryFromTrough,
        drawdownPeakDate: metrics.peakDate,
        drawdownPeakNav: metrics.peakNav,
        drawdownTroughDate: metrics.troughDate,
        drawdownTroughNav: metrics.troughNav,
        repaired,
        note:
          `${periodLabel}最大回撤${metrics.maxDrawdown.toFixed(2)}%` +
          `（${metrics.peakDate}->${metrics.troughDate}），` +
          `当前距峰值回撤${metrics.currentDrawdown.toFixed(2)}%，` +
          `较回撤低点${recoveryPrefix}${metrics.recoveryFromTrough.toFixed(2)}%，` +
          `回撤${repaired ? "已修复" : "尚未修复"}，` +
          `最新净值${metrics.latestNav.toFixed(4)}（${metrics.latestDate}）`,
      };
      matches.push(matchedItem);
      if (streamedMatches < limit) {
        streamedMatches += 1;
        hooks?.onMatch?.(matchedItem);
      }
    };

    const worker = async () => {
      while (true) {
        if (hooks?.signal?.aborted) {
          throw new StockInputError("检索任务已取消");
        }

        const index = cursor;
        cursor += 1;

        if (index >= pool.length) {
          return;
        }

        const candidate = pool[index];
        const cacheKey = `${candidate.code}:${drawdownYears}`;

        try {
          let metrics = drawdownMetricCache.get(cacheKey);

          if (!metrics) {
            let points: Awaited<ReturnType<typeof fetchFundNavSeriesForAnalysis>> | null =
              null;

            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                const fetched = await fetchFundNavSeriesForAnalysis(
                  candidate.code,
                  drawdownYears
                );
                if (fetched.length >= 2) {
                  points = fetched;
                  break;
                }
              } catch {
                // 网络抖动时重试
              }

              if (attempt < 2) {
                await new Promise((resolve) =>
                  setTimeout(resolve, 160 * (attempt + 1))
                );
              }
            }

            const computed = computeFundDrawdown(points ?? [], drawdownYears);

            if (!computed) {
              failed += 1;
              continue;
            }

            metrics = normalizeDrawdownMetrics(computed);
            drawdownMetricCache.set(cacheKey, metrics);
            pendingCache.push({ code: candidate.code, windowYears: drawdownYears, metrics });
          }

          evaluate(candidate, metrics);
        } catch (error) {
          if (hooks?.signal?.aborted) {
            throw error;
          }

          failed += 1;
        } finally {
          checked += 1;
          hooks?.onProgress?.(checked, pool.length, matches.length);
        }
      }
    };

    const configuredConcurrency = Number(process.env.TDQT_DRAWDOWN_CONCURRENCY);
    const workerCount = Math.min(
      Number.isFinite(configuredConcurrency) && configuredConcurrency > 0
        ? Math.floor(configuredConcurrency)
        : 20,
      Math.max(1, pool.length)
    );
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    await saveDrawdownCache(pendingCache);

    if (sortByRaw === "histMaxDrawdown" || sortByRaw === "drawdown") {
      matches.sort((left, right) =>
        sortOrder === "asc"
          ? (left.histMaxDrawdown ?? 0) - (right.histMaxDrawdown ?? 0)
          : (right.histMaxDrawdown ?? 0) - (left.histMaxDrawdown ?? 0)
      );
    } else if (sortByRaw === "currentDrawdown") {
      matches.sort((left, right) =>
        sortOrder === "asc"
          ? (left.currentDrawdown ?? 0) - (right.currentDrawdown ?? 0)
          : (right.currentDrawdown ?? 0) - (left.currentDrawdown ?? 0)
      );
    } else if (sortByRaw === "nav") {
      matches.sort((left, right) =>
        sortOrder === "asc" ? left.nav - right.nav : right.nav - left.nav
      );
    } else {
      matches.sort(
        (left, right) =>
          (right.histMaxDrawdown ?? 0) - (left.histMaxDrawdown ?? 0) ||
          (right.currentDrawdown ?? 0) - (left.currentDrawdown ?? 0)
      );
    }

    return {
      dataDate: ranking.dataDate,
      total: matches.length,
      candidatesChecked: checked,
      failedCount: failed,
      truncated: pool.length < drawdownCandidates.length,
      items: matches.slice(0, limit),
      filters,
    };
  }

  if (useHighAnalysis) {
    const highCandidates = candidates.filter((item) => !item.money);
    const pool = highCandidates.slice(0, highScanLimit);
    await loadHighCache(highYears);
    const matches: FundScreenMatch[] = [];
    const pendingCache: Array<{
      code: string;
      lookbackYears: number;
      metrics: HighMetrics;
    }> = [];
    let checked = 0;
    let failed = 0;
    let cursor = 0;
    let streamedMatches = 0;
    let earlyStopped = false;

    const evaluate = (candidate: FundRankingItem, metrics: HighMetrics) => {
      if (high1yMin !== undefined && metrics.highNav < high1yMin - 1e-9) {
        return;
      }
      if (high1yMax !== undefined && metrics.highNav > high1yMax + 1e-9) {
        return;
      }
      const changeFromHigh = (metrics.latestNav / metrics.highNav - 1) * 100;
      const matchedItem: FundScreenMatch = {
        ...candidate,
        nav: metrics.latestNav,
        date: metrics.latestDate,
        latestDate: metrics.latestDate,
        periodReturn: changeFromHigh,
        positiveDays: 0,
        tradingDays: 0,
        maxDrawdown: 0,
        worstDay: 0,
        highYears,
        highNav: metrics.highNav,
        highDate: metrics.highDate,
        high1y: Number(metrics.highNav.toFixed(4)),
        note:
          `近${highYears}年最高单位净值${metrics.highNav.toFixed(4)}（${metrics.highDate}），` +
          `最新单位净值${metrics.latestNav.toFixed(4)}（${metrics.latestDate}），` +
          `较区间高点${changeFromHigh >= 0 ? "+" : ""}${changeFromHigh.toFixed(2)}%`,
      };
      matches.push(matchedItem);
      if (streamedMatches < limit) {
        streamedMatches += 1;
        hooks?.onMatch?.(matchedItem);
      }
    };

    const configuredConcurrency = Number(process.env.TDQT_HIGH_CONCURRENCY);
    const defaultConcurrency = Number.isFinite(configuredConcurrency) && configuredConcurrency > 0
      ? Math.floor(configuredConcurrency)
      : 20;
    const workerCount = Math.min(defaultConcurrency, Math.max(1, pool.length));

    const worker = async () => {
      while (true) {
        if (hooks?.signal?.aborted) {
          throw new StockInputError("检索任务已取消");
        }
        if (earlyStopAtLimit && matches.length >= limit) {
          earlyStopped = true;
          break;
        }
        const index = cursor;
        cursor += 1;
        if (index >= pool.length) break;
        const candidate = pool[index];
        const cacheKey = `${candidate.code}:${highYears}`;
        try {
          let metrics = highMetricCache.get(cacheKey);
          if (!metrics) {
            let points: Awaited<ReturnType<typeof fetchFundNavSeriesForAnalysis>> | null = null;
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                const fetched = await fetchFundNavSeriesForAnalysis(
                  candidate.code,
                  highYears
                );
                if (fetched.length >= 1) {
                  points = fetched;
                  break;
                }
              } catch {
                // 网络抖动时重试
              }
              if (attempt < 2) {
                await new Promise((resolve) => setTimeout(resolve, 160 * (attempt + 1)));
              }
            }
            const computed = computeHighMetrics(points ?? [], highYears);
            if (!computed) {
              failed += 1;
              continue;
            }
            metrics = {
              highNav: Number(computed.highNav.toFixed(4)),
              highDate: computed.highDate,
              latestDate: computed.latestDate,
              latestNav: Number(computed.latestNav.toFixed(4)),
            };
            highMetricCache.set(cacheKey, metrics);
            pendingCache.push({ code: candidate.code, lookbackYears: highYears, metrics });
          }
          evaluate(candidate, metrics);
        } catch (error) {
          if (hooks?.signal?.aborted) throw error;
          failed += 1;
        } finally {
          checked += 1;
          hooks?.onProgress?.(checked, pool.length, matches.length);
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    await saveHighCache(pendingCache);
    if (earlyStopAtLimit && matches.length >= limit) {
      earlyStopped = true;
    }

    if (sortByRaw === "high1y" || sortByRaw === "high" || sortByRaw === "navHigh") {
      matches.sort((left, right) => {
        const leftValue = left.highNav ?? 0;
        const rightValue = right.highNav ?? 0;
        return sortOrder === "asc" ? leftValue - rightValue : rightValue - leftValue;
      });
    } else if (sortByRaw === "nav") {
      matches.sort((left, right) =>
        sortOrder === "asc" ? left.nav - right.nav : right.nav - left.nav
      );
    } else {
      matches.sort((left, right) => (right.highNav ?? 0) - (left.highNav ?? 0));
    }

    const finalItems = matches.slice(0, limit);
    return {
      dataDate: ranking.dataDate,
      total: earlyStopped ? finalItems.length : matches.length,
      candidatesChecked: checked,
      failedCount: failed,
      truncated: earlyStopped || pool.length < highCandidates.length,
      items: finalItems,
      filters: {
        ...filters,
        earlyStopAtLimit: earlyStopAtLimit || undefined,
        earlyStopped: earlyStopped || undefined,
      },
    };
  }

  if (stableDays <= 0) {
    const fieldMap: Record<string, keyof FundRankingItem> = {
      day: "dayPercent",
      dayPercent: "dayPercent",
      "1w": "return1w",
      return1w: "return1w",
      "1m": "return1m",
      return1m: "return1m",
      "3m": "return3m",
      return3m: "return3m",
      "6m": "return6m",
      return6m: "return6m",
      "1y": "return1y",
      return1y: "return1y",
      nav: "nav",
    };
    const sortField = fieldMap[sortByRaw] ?? "return1m";
    const sorted = [...candidates].sort((left, right) => {
      const lv = left[sortField];
      const rv = right[sortField];
      const leftValue = typeof lv === "number" ? lv : null;
      const rightValue = typeof rv === "number" ? rv : null;

      if (leftValue === null && rightValue === null) {
        return left.code.localeCompare(right.code);
      }

      if (leftValue === null) {
        return 1;
      }

      if (rightValue === null) {
        return -1;
      }

      return sortOrder === "asc" ? leftValue - rightValue : rightValue - leftValue;
    });
    const items = sorted.slice(0, limit).map((item) => ({
      ...item,
      latestDate: item.date,
      periodReturn: item.return1m ?? 0,
      positiveDays: 0,
      tradingDays: 0,
      maxDrawdown: 0,
      worstDay: 0,
      note: item.money
        ? `货币基金，7日年化 ${item.sevenDayYield ?? "--"}%，万份收益 ${item.tenThousandYield ?? "--"}，近1月 ${item.return1m ?? "--"}%，净值日期 ${item.date}`
        : `${item.exchangeTraded ? "场内基金，" : ""}单位净值 ${item.nav.toFixed(4)}，近1月 ${item.return1m ?? "--"}%，近1年 ${item.return1y ?? "--"}%，净值日期 ${item.date}`,
    }));

    return {
      dataDate: ranking.dataDate,
      total,
      candidatesChecked: items.length,
      failedCount: 0,
      truncated: total > items.length,
      items,
      filters,
    };
  }

  if (typeInfo.ft === "hb") {
    const moneyMatches: FundScreenMatch[] = [];

    for (const item of candidates) {
      const sevenDayYield = item.sevenDayYield ?? item.return1y ?? 0;
      const estimatedReturn = (sevenDayYield / 100) * (stableDays / 250) * 100;

      if (
        estimatedReturn < stableReturnMin - 1e-9 ||
        (stableReturnMax !== undefined && estimatedReturn > stableReturnMax + 1e-9)
      ) {
        continue;
      }

      moneyMatches.push({
        ...item,
        latestDate: item.date,
        periodReturn: estimatedReturn,
        positiveDays: stableDays,
        tradingDays: stableDays,
        maxDrawdown: 0,
        worstDay: 0,
        note:
          `货币基金按7日年化 ${sevenDayYield.toFixed(2)}% 估算，近${stableDays}个交易日估算收益` +
          `${estimatedReturn >= 0 ? "+" : ""}${estimatedReturn.toFixed(2)}%，万份收益 ${item.tenThousandYield ?? "--"}，净值日期 ${item.date}`,
      });
    }

    moneyMatches.sort((left, right) => right.periodReturn - left.periodReturn);
    const items = moneyMatches.slice(0, limit);
    return {
      dataDate: ranking.dataDate,
      total,
      candidatesChecked: candidates.length,
      failedCount: 0,
      truncated: total > items.length,
      items,
      filters,
    };
  }

  const stableCandidates = candidates.filter((item) => !item.money);
  const pool = pickCandidatePool(stableCandidates, candidatePool, typeInfo.ft === "all");
  let checked = 0;
  let failed = 0;
  let matched = 0;
  let cursor = 0;
  const matches: FundScreenMatch[] = [];

  async function worker(): Promise<void> {
    while (cursor < pool.length) {
      if (hooks?.signal?.aborted) {
        throw new StockInputError("检索任务已取消");
      }

      const candidate = pool[cursor];
      cursor += 1;

      try {
        const rows = await fetchFundRecentNav(candidate.code, stableDays + 10);
        const slice = rows.slice(-(stableDays + 1));

        if (slice.length < stableDays + 1) {
          throw new StockUpstreamError("近期净值数据不足");
        }

        const returns: number[] = [];

        for (let index = 1; index < slice.length; index += 1) {
          const previous = slice[index - 1].nav;
          returns.push((slice[index].nav / previous - 1) * 100);
        }

        const latest = slice[slice.length - 1];
        const periodReturn = (latest.nav / slice[0].nav - 1) * 100;
        const positiveDays = returns.filter((value) => value > 0).length;
        const positiveRatio = returns.length > 0 ? positiveDays / returns.length : 0;
        let peak = slice[0].nav;
        let maxDrawdown = 0;

        for (const point of slice) {
          peak = Math.max(peak, point.nav);
          maxDrawdown = Math.max(maxDrawdown, ((peak - point.nav) / peak) * 100);
        }

        const worstDay = returns.length > 0 ? Math.min(...returns) : 0;
        const passes =
          periodReturn >= stableReturnMin - 1e-9 &&
          (stableReturnMax === undefined || periodReturn <= stableReturnMax + 1e-9) &&
          positiveRatio >= positiveRatioMin - 1e-9 &&
          maxDrawdown <= maxDrawdownMax + 1e-9;

        if (passes) {
          matched += 1;
          const note =
            `近${stableDays}个交易日累计${periodReturn >= 0 ? "+" : ""}${periodReturn.toFixed(2)}%，` +
            `上涨${positiveDays}/${stableDays}日，最大回撤${maxDrawdown.toFixed(2)}%，` +
            `数据截至${latest.date}`;
          matches.push({
            ...candidate,
            nav: latest.nav,
            date: latest.date,
            latestDate: latest.date,
            dayPercent: latest.changePercent,
            periodReturn,
            positiveDays,
            tradingDays: stableDays,
            maxDrawdown,
            worstDay,
            note,
          });
        }
      } catch (error) {
        if (hooks?.signal?.aborted) {
          throw error;
        }

        failed += 1;
      } finally {
        checked += 1;
        hooks?.onProgress?.(checked, pool.length, matched);
      }
    }
  }

  const workerCount = Math.min(6, Math.max(1, pool.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (sortByRaw === "stableReturn" || sortByRaw === "return") {
    matches.sort((left, right) => right.periodReturn - left.periodReturn);
  } else if (sortByRaw === "maxDrawdown") {
    matches.sort((left, right) => left.maxDrawdown - right.maxDrawdown);
  } else {
    matches.sort(
      (left, right) =>
        right.positiveDays / Math.max(1, right.tradingDays) -
          left.positiveDays / Math.max(1, left.tradingDays) ||
        right.periodReturn - left.periodReturn
    );
  }

  const items = matches.slice(0, limit);

  return {
    dataDate: ranking.dataDate,
    total: matches.length,
    candidatesChecked: checked,
    failedCount: failed,
    truncated: pool.length < stableCandidates.length,
    items,
    filters,
  };
}
