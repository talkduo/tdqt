import { akshareCall } from "./akshare";
import { getRawDatabase, query } from "./db";
import {
  StockInputError,
  StockUpstreamError,
  type Quote,
} from "./stocks";

export type FundDirectoryItem = {
  code: string;
  name: string;
  type: string;
  pinyin: string;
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

const directorySourceUrl =
  "https://LST-Serendipity.github.io/fund-data-api/funds_simple.json";
const directoryFallbackUrl = "https://fund.eastmoney.com/js/fundcode_search.js";
const directoryMetaKey = "fund_directory_v2_updated_at";
const directoryTtlMs = 24 * 60 * 60 * 1000;
const quoteCacheTtlMs = 60 * 1000;
const navCacheTtlMs = 30 * 60 * 1000;

let directoryRefresh: Promise<void> | null = null;
let directoryMapCache: {
  at: number;
  map: Map<string, { name: string; type: string }>;
} | null = null;
const fundQuoteCache = new Map<string, { at: number; quote: Quote }>();
const fundRecentNavCache = new Map<
  string,
  { at: number; rows: FundNavPoint[] }
>();
const fundNavCache = new Map<
  string,
  { at: number; name: string; items: FundNavPoint[] }
>();

function timeoutSignal(ms = 15000): AbortSignal {
  return AbortSignal.timeout(ms);
}

export function isFundWatchCode(raw: string): boolean {
  return /^OF\d{6}$/.test(String(raw || "").trim().toUpperCase());
}

export function normalizeFundCode(raw: string): string {
  const value = String(raw || "")
    .trim()
    .toUpperCase();
  const match = value.match(/^(?:OF)?(\d{6})$/);

  if (!match) {
    throw new StockInputError("基金代码应为 6 位数字，例如 000001 或 OF000001");
  }

  return match[1];
}

export function fundWatchCode(fundCode: string): string {
  return `OF${normalizeFundCode(fundCode)}`;
}

export function isExchangeTradedFund(
  code: string,
  _name: string,
  _type: string
): boolean {
  // 以基金代码判断场内/场外：场内基金代码仅分布在沪市 5xxxxx 与深市 15/16/18xxxx；
  // 名称中的 ETF/LOF 不能作为依据（如 ETF 联接基金、FOF-LOF 的场外份额代码为 0xxxxx）。
  if (/^5\d{5}$/.test(code)) {
    return true;
  }

  return /^(15|16|18)\d{4}$/.test(code);
}

function toSearchItem(row: FundDirectoryItem): FundSearchItem {
  const exchangeTraded = isExchangeTradedFund(row.code, row.name, row.type);
  const market: FundSearchItem["market"] = exchangeTraded
    ? row.code.startsWith("5")
      ? "SH"
      : "SZ"
    : "OF";

  return {
    code: exchangeTraded ? `${market}${row.code}` : `OF${row.code}`,
    fundCode: row.code,
    name: row.name,
    type: row.type,
    market,
    exchangeTraded,
  };
}

async function fetchDirectoryUpstream(): Promise<FundDirectoryItem[]> {
  let lastError: unknown = null;

  try {
    const result = await akshareCall<{
      items?: Array<{ code?: unknown; name?: unknown; type?: unknown; pinyin?: unknown }>;
    }>("directory", {}, 60000);
    const list = (result.items ?? [])
      .map((entry) => ({
        code: String(entry.code ?? "").trim(),
        name: String(entry.name ?? "").trim(),
        type: String(entry.type ?? "").trim(),
        pinyin: String(entry.pinyin ?? "").trim().toUpperCase(),
      }))
      .filter((entry) => /^\d{6}$/.test(entry.code) && entry.name);

    if (list.length > 10000) {
      return list;
    }
  } catch (error) {
    lastError = error;
  }

  try {
    const response = await fetch(directorySourceUrl, {
      headers: { "User-Agent": "Mozilla/5.0 (TDQT fund directory)" },
      signal: timeoutSignal(20000),
    });

    if (response.ok) {
      const payload = (await response.json()) as {
        funds?: Array<{ code?: unknown; name?: unknown; type?: unknown; pinyin?: unknown }>;
      };
      const list = (payload.funds ?? [])
        .map((entry) => ({
          code: String(entry.code ?? "").trim(),
          name: String(entry.name ?? "").trim(),
          type: String(entry.type ?? "").trim(),
          pinyin: String(entry.pinyin ?? "").trim().toUpperCase(),
        }))
        .filter((entry) => /^\d{6}$/.test(entry.code) && entry.name);

      if (list.length > 0) {
        return list;
      }
    }

    lastError = new StockUpstreamError(
      `基金目录接口返回异常（HTTP ${response.status}）`
    );
  } catch (error) {
    lastError = error;
  }

  try {
    const response = await fetch(directoryFallbackUrl, {
      headers: {
        Referer: "https://fund.eastmoney.com/",
        "User-Agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      },
      signal: timeoutSignal(20000),
    });

    if (!response.ok) {
      throw new StockUpstreamError(`基金目录备用接口返回 HTTP ${response.status}`);
    }

    const text = await response.text();
    const start = text.indexOf("var r =");

    if (start < 0) {
      throw new StockUpstreamError("基金目录备用接口格式异常");
    }

    const arrayStart = text.indexOf("[", start);
    const arrayEnd = text.lastIndexOf("]");

    if (arrayStart < 0 || arrayEnd <= arrayStart) {
      throw new StockUpstreamError("基金目录备用接口格式异常");
    }

    const rows = JSON.parse(text.slice(arrayStart, arrayEnd + 1)) as unknown[][];

    return rows
      .map((row) => ({
        code: String(row[0] ?? "").trim(),
        pinyin: String(row[1] ?? "").trim().toUpperCase(),
        name: String(row[2] ?? "").trim(),
        type: String(row[3] ?? "").trim(),
      }))
      .filter((entry) => /^\d{6}$/.test(entry.code) && entry.name);
  } catch (error) {
    throw lastError instanceof Error
      ? lastError
      : error instanceof Error
        ? error
        : new StockUpstreamError("基金目录数据源暂时不可用");
  }
}

function saveDirectory(items: FundDirectoryItem[]): void {
  const db = getRawDatabase();
  const now = new Date().toISOString();
  const statement = db.prepare(
    `INSERT OR REPLACE INTO fund_directory (code, name, type, pinyin, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  const metaStatement = db.prepare(
    `INSERT INTO app_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  );

  db.exec("BEGIN");
  try {
    const deleteStatement = db.prepare("DELETE FROM fund_directory");
    deleteStatement.run();
    for (const entry of items) {
      statement.run(entry.code, entry.name, entry.type, entry.pinyin, now);
    }
    metaStatement.run(directoryMetaKey, now);
    db.exec("COMMIT");
    directoryMapCache = null;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

async function getDirectoryUpdatedAt(): Promise<string | null> {
  const { rows } = await query<{ value: string }>(
    "SELECT value FROM app_meta WHERE key = $1",
    [directoryMetaKey]
  );
  return rows[0]?.value ?? null;
}

export async function refreshFundDirectory(force = false): Promise<void> {
  if (directoryRefresh) {
    return directoryRefresh;
  }

  directoryRefresh = (async () => {
    if (!force) {
      const updatedAt = await getDirectoryUpdatedAt();

      if (updatedAt) {
        const age = Date.now() - Date.parse(updatedAt);

        if (Number.isFinite(age) && age < directoryTtlMs && age >= 0) {
          return;
        }
      }
    }

    const items = await fetchDirectoryUpstream();

    if (items.length > 0) {
      saveDirectory(items);
    }
  })().finally(() => {
    directoryRefresh = null;
  });

  return directoryRefresh;
}

export async function ensureFundDirectory(): Promise<void> {
  const updatedAt = await getDirectoryUpdatedAt().catch(() => null);

  if (!updatedAt) {
    await refreshFundDirectory(true);
    return;
  }

  const age = Date.now() - Date.parse(updatedAt);

  if (!Number.isFinite(age) || age >= directoryTtlMs || age < 0) {
    void refreshFundDirectory(true).catch(() => {
      // 后台刷新失败时继续使用缓存目录
    });
  }
}

export async function getFundDirectoryMap(): Promise<
  Map<string, { name: string; type: string }>
> {
  if (directoryMapCache && Date.now() - directoryMapCache.at < 10 * 60 * 1000) {
    return directoryMapCache.map;
  }

  await ensureFundDirectory().catch(() => undefined);
  const { rows } = await query<{ code: string; name: string; type: string }>(
    "SELECT code, name, type FROM fund_directory"
  );
  const map = new Map<string, { name: string; type: string }>();

  for (const row of rows) {
    map.set(row.code, { name: row.name, type: row.type });
  }

  directoryMapCache = { at: Date.now(), map };
  return map;
}

async function fetchFundNavRowsFromLsjz(
  fundCode: string,
  pageSize: number
): Promise<FundNavRow[]> {
  const url = `https://api.fund.eastmoney.com/f10/lsjz?fundCode=${fundCode}&pageIndex=1&pageSize=${pageSize}`;
  const response = await fetch(url, {
    headers: {
      Referer: "https://fundf10.eastmoney.com/",
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    },
    signal: timeoutSignal(12000),
  });

  if (!response.ok) {
    throw new StockUpstreamError(`基金净值接口返回异常（HTTP ${response.status}）`);
  }

  const payload = (await response.json()) as {
    Data?: { LSJZList?: FundNavRow[] };
  };
  return payload.Data?.LSJZList ?? [];
}

export async function fetchFundRecentNav(
  fundCode: string,
  tradingDays: number
): Promise<FundNavPoint[]> {
  const code = normalizeFundCode(fundCode);
  const days = Math.min(160, Math.max(5, Math.floor(tradingDays)));
  const cacheKey = `${code}:${days}`;
  const cached = fundRecentNavCache.get(cacheKey);

  if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
    return cached.rows;
  }

  const list = await fetchFundNavRowsFromLsjz(code, days);
  const rows: FundNavPoint[] = list
    .map((row) => {
      const nav = Number(row.DWJZ);
      const changeRaw = Number(row.JZZZL);
      const accumulated = Number(row.LJJZ);

      if (!Number.isFinite(nav) || nav <= 0) {
        return null;
      }

      return {
        date: String(row.FSRQ ?? ""),
        nav,
        accumulatedNav: Number.isFinite(accumulated) ? accumulated : null,
        changePercent: Number.isFinite(changeRaw) ? changeRaw : null,
      } as FundNavPoint;
    })
    .filter((row): row is FundNavPoint => Boolean(row && row.date))
    .sort((left, right) => left.date.localeCompare(right.date));

  if (rows.length > 0) {
    fundRecentNavCache.set(cacheKey, { at: Date.now(), rows });
  }

  return rows;
}

function shiftAnalysisDateYears(date: string, years: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime())) return date;
  parsed.setUTCFullYear(parsed.getUTCFullYear() - years);
  return parsed.toISOString().slice(0, 10);
}

async function fetchFundNavSeriesFromMobile(
  code: string,
  windowYears: number
): Promise<FundNavPoint[]> {
  const items: FundNavPoint[] = [];
  const pageSize = 800;
  const all: FundNavPoint[] = [];
  let cutoff = "";

  for (let pageIndex = 1; pageIndex <= 20; pageIndex += 1) {
    const url =
      `https://fundmobapi.eastmoney.com/FundMNewApi/FundMNHisNetList` +
      `?FCODE=${code}&IsShareNet=1&pageIndex=${pageIndex}&pageSize=${pageSize}` +
      `&deviceid=1&plat=Android&product=EFund&version=6.2.0`;
    const response = await fetch(url, {
      headers: {
        Referer: "https://fund.eastmoney.com/",
        "User-Agent": "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36",
      },
      signal: timeoutSignal(9000),
    });

    if (!response.ok) {
      throw new StockUpstreamError(`基金历史净值接口返回异常（HTTP ${response.status}）`);
    }

    const payload = (await response.json()) as {
      Datas?: Array<Record<string, unknown>>;
    };
    const datas = Array.isArray(payload.Datas) ? payload.Datas : [];
    if (datas.length === 0) break;

    for (const record of datas) {
      const date = String(record.FSRQ ?? "");
      const nav = Number(record.DWJZ);
      if (!date || !Number.isFinite(nav) || nav <= 0) continue;
      const changeRaw = Number(record.JZZZL);
      all.push({
        date,
        nav,
        accumulatedNav: null,
        changePercent: Number.isFinite(changeRaw) ? changeRaw : null,
      });
    }

    all.sort((left, right) => left.date.localeCompare(right.date));
    if (all.length < 2) break;
    const latestDate = all[all.length - 1].date;
    if (!cutoff && windowYears > 0) {
      cutoff = shiftAnalysisDateYears(latestDate, windowYears);
    }
    const earliest = all[0].date;
    if (datas.length < pageSize) break;
    if (cutoff && earliest <= cutoff) break;
  }

  if (all.length < 2) return items;
  return all;
}

async function fetchFundNavSeriesFromPingzhong(
  code: string
): Promise<FundNavPoint[]> {
  const url = `https://fund.eastmoney.com/pingzhongdata/${code}.js`;
  const response = await fetch(url, {
    headers: {
      Referer: "https://fund.eastmoney.com/",
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
    },
    signal: timeoutSignal(9000),
  });

  if (!response.ok) {
    throw new StockUpstreamError(`基金历史净值接口返回异常（HTTP ${response.status}）`);
  }

  let source = "";

  if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          source += decoder.decode();
          break;
        }

        source += decoder.decode(value, { stream: true });
        const markerIndex = source.indexOf("var Data_netWorthTrend");

        if (markerIndex >= 0) {
          const equalsIndex = source.indexOf("=", markerIndex);
          const start = equalsIndex >= 0 ? source.indexOf("[", equalsIndex) : -1;
          if (start >= 0) {
            const markerEnd = source.indexOf("];", start);
            if (markerEnd >= 0) {
              source = source.slice(0, markerEnd + 2);
              await reader.cancel().catch(() => undefined);
              break;
            }
          }
        }
      }
    } catch (error) {
      if (!source.includes("Data_netWorthTrend")) {
        throw error;
      }
    }
  } else {
    source = await response.text();
  }

  const netWorth = extractJsJsonArray(source, "Data_netWorthTrend");
  const items: FundNavPoint[] = [];

  for (const entry of netWorth) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { x?: unknown; y?: unknown; equityReturn?: unknown };
    const timestamp = Number(record.x);
    const nav = Number(record.y);
    if (!Number.isFinite(timestamp) || !Number.isFinite(nav) || nav <= 0) continue;
    const changeRaw = Number(record.equityReturn);
    items.push({
      date: msToShanghaiDate(timestamp),
      nav,
      accumulatedNav: null,
      changePercent: Number.isFinite(changeRaw) ? changeRaw : null,
    });
  }

  items.sort((left, right) => left.date.localeCompare(right.date));
  return items;
}

export async function fetchFundNavSeriesForAnalysis(
  fundCode: string,
  windowYears = 3
): Promise<FundNavPoint[]> {
  const code = normalizeFundCode(fundCode);

  try {
    const mobileItems = await fetchFundNavSeriesFromMobile(code, windowYears);
    if (mobileItems.length >= 2) {
      return mobileItems;
    }
  } catch {
    // 移动端接口不可用时走网页端完整历史净值
  }

  return fetchFundNavSeriesFromPingzhong(code);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export async function searchFunds(
  keyword: string,
  limit = 20
): Promise<FundSearchItem[]> {
  const q = String(keyword || "").trim();
  const cappedLimit = Math.min(50, Math.max(1, Math.floor(limit)));

  if (!q) {
    return [];
  }

  await ensureFundDirectory().catch(() => {
    // 目录已有缓存时即使刷新失败也继续检索
  });

  const escaped = escapeLike(q);
  const contains = `%${escaped}%`;
  const prefix = `${escaped}%`;
  const { rows } = await query<FundDirectoryItem>(
    `SELECT code, name, type, pinyin
     FROM fund_directory
     WHERE code LIKE $1 ESCAPE '\\'
        OR name LIKE $2 ESCAPE '\\'
        OR pinyin LIKE $3 ESCAPE '\\'
     ORDER BY
       CASE WHEN code = $4 THEN 0
            WHEN code LIKE $5 ESCAPE '\\' THEN 1
            WHEN name LIKE $5 ESCAPE '\\' THEN 2
            ELSE 3 END,
       code ASC
     LIMIT $6`,
    [contains, contains, `%${escaped.toUpperCase()}%`, q, prefix, cappedLimit]
  );

  return rows.map(toSearchItem);
}

async function getFundMeta(
  fundCode: string
): Promise<{ name: string; type: string } | null> {
  let result = await query<{ name: string; type: string }>(
    "SELECT name, type FROM fund_directory WHERE code = $1",
    [fundCode]
  );

  if (!result.rows[0]) {
    await ensureFundDirectory().catch(() => undefined);
    result = await query<{ name: string; type: string }>(
      "SELECT name, type FROM fund_directory WHERE code = $1",
      [fundCode]
    );
  }

  return result.rows[0] ?? null;
}

type FundNavRow = {
  FSRQ?: string;
  DWJZ?: string;
  LJJZ?: string;
  JZZZL?: string;
};

async function fetchLatestFundNavFromLsjz(fundCode: string): Promise<{
  date: string;
  nav: number;
  accumulatedNav: number | null;
  changePercent: number | null;
  previousNav: number | null;
}> {
  const url = `https://api.fund.eastmoney.com/f10/lsjz?fundCode=${fundCode}&pageIndex=1&pageSize=2`;
  const response = await fetch(url, {
    headers: {
      Referer: "https://fundf10.eastmoney.com/",
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
    },
    signal: timeoutSignal(12000),
  });

  if (!response.ok) {
    throw new StockUpstreamError(`基金净值接口返回异常（HTTP ${response.status}）`);
  }

  const payload = (await response.json()) as {
    Data?: { LSJZList?: FundNavRow[] };
  };
  const list = payload.Data?.LSJZList ?? [];
  const latest = list[0];

  if (!latest) {
    throw new StockUpstreamError("未找到该基金的净值数据");
  }

  const nav = Number(latest.DWJZ);
  const previousNav = list[1] ? Number(list[1].DWJZ) : null;
  const percentRaw = Number(latest.JZZZL);

  if (!Number.isFinite(nav) || nav <= 0) {
    throw new StockUpstreamError("基金净值数据格式异常");
  }

  const accumulatedNav = Number(latest.LJJZ);

  return {
    date: String(latest.FSRQ ?? ""),
    nav,
    accumulatedNav: Number.isFinite(accumulatedNav) ? accumulatedNav : null,
    changePercent: Number.isFinite(percentRaw)
      ? percentRaw
      : previousNav && previousNav > 0
        ? ((nav / previousNav - 1) * 100)
        : null,
    previousNav: previousNav && Number.isFinite(previousNav) ? previousNav : null,
  };
}

function extractJsJsonArray(source: string, variableName: string): unknown[] {
  const marker = `var ${variableName}`;
  const markerIndex = source.indexOf(marker);

  if (markerIndex < 0) {
    return [];
  }

  const equalsIndex = source.indexOf("=", markerIndex);

  if (equalsIndex < 0) {
    return [];
  }

  const start = source.indexOf("[", equalsIndex);

  if (start < 0) {
    return [];
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < source.length; index += 1) {
    const char = source[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
    } else if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;

      if (depth === 0) {
        try {
          const parsed = JSON.parse(source.slice(start, index + 1));
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      }
    }
  }

  return [];
}

function msToShanghaiDate(ms: number): string {
  return new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function fetchFundNavFile(fundCode: string): Promise<{
  name: string;
  items: FundNavPoint[];
}> {
  const url = `https://fund.eastmoney.com/pingzhongdata/${fundCode}.js?v=${Date.now()}`;
  const response = await fetch(url, {
    headers: {
      Referer: "https://fund.eastmoney.com/",
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
    },
    signal: timeoutSignal(15000),
  });

  if (!response.ok) {
    throw new StockUpstreamError(`基金历史净值接口返回异常（HTTP ${response.status}）`);
  }

  const source = await response.text();
  const nameMatch = source.match(/var\s+fS_name\s*=\s*"([^"]*)"/);
  const netWorth = extractJsJsonArray(source, "Data_netWorthTrend");
  const accumulated = extractJsJsonArray(source, "Data_ACWorthTrend");
  const accumulatedMap = new Map<string, number>();

  for (const entry of accumulated) {
    if (!Array.isArray(entry)) {
      continue;
    }

    const timestamp = Number(entry[0]);
    const value = Number(entry[1]);

    if (Number.isFinite(timestamp) && Number.isFinite(value)) {
      accumulatedMap.set(msToShanghaiDate(timestamp), value);
    }
  }

  const items: FundNavPoint[] = [];

  for (const entry of netWorth) {
    if (!entry || typeof entry !== "object") {
      continue;
    }

    const record = entry as { x?: unknown; y?: unknown; equityReturn?: unknown };
    const timestamp = Number(record.x);
    const nav = Number(record.y);

    if (!Number.isFinite(timestamp) || !Number.isFinite(nav)) {
      continue;
    }

    const date = msToShanghaiDate(timestamp);
    const changeRaw = Number(record.equityReturn);

    items.push({
      date,
      nav,
      accumulatedNav: accumulatedMap.get(date) ?? null,
      changePercent: Number.isFinite(changeRaw) ? changeRaw : null,
    });
  }

  items.sort((left, right) => left.date.localeCompare(right.date));

  return {
    name: nameMatch?.[1] ?? "",
    items,
  };
}

export async function fetchFundQuote(watchCode: string): Promise<Quote> {
  const normalized = watchCode.trim().toUpperCase();
  const fundCode = normalizeFundCode(normalized);

  if (!isFundWatchCode(normalized)) {
    throw new StockInputError("基金代码应为 OF 加 6 位数字");
  }

  const cached = fundQuoteCache.get(fundCode);

  if (cached && Date.now() - cached.at < quoteCacheTtlMs) {
    return { ...cached.quote, code: normalized };
  }

  const meta = await getFundMeta(fundCode).catch(() => null);
  const name = meta?.name || `基金${fundCode}`;
  const fundType = meta?.type ?? "";
  let latest: {
    date: string;
    nav: number;
    accumulatedNav: number | null;
    changePercent: number | null;
    previousNav: number | null;
  } | null = null;
  let moneyQuote: {
    sevenDayYield: number | null;
    tenThousandYield: number | null;
  } | null = null;

  const isMoneyByMeta = /货币/.test(fundType) || /货币/.test(name);

  try {
    const lsjzLatest = await fetchLatestFundNavFromLsjz(fundCode);

    if (isMoneyByMeta) {
      moneyQuote = {
        sevenDayYield: lsjzLatest.accumulatedNav ?? null,
        tenThousandYield: lsjzLatest.nav ?? null,
      };
      latest = {
        date: lsjzLatest.date,
        nav: 1,
        accumulatedNav: null,
        changePercent: null,
        previousNav: 1,
      };
    } else {
      latest = {
        date: lsjzLatest.date,
        nav: lsjzLatest.nav,
        accumulatedNav: lsjzLatest.accumulatedNav,
        changePercent: lsjzLatest.changePercent,
        previousNav: lsjzLatest.previousNav,
      };
    }
  } catch {
    latest = null;
  }

  if (!latest) {
    try {
      const result = await akshareCall<{
        quotes?: Record<
          string,
          {
            name?: string;
            date?: string;
            nav?: number | null;
            accumulatedNav?: number | null;
            prevNav?: number | null;
            dayPercent?: number | null;
            money?: boolean;
            sevenDayYield?: number | null;
            tenThousandYield?: number | null;
          }
        >;
      }>(
        "quotes",
        {
          codes: [fundCode],
          moneyCodes: isMoneyByMeta ? [fundCode] : [],
        },
        60000
      );
      const akQuote = result.quotes?.[fundCode];

      if (akQuote && Number.isFinite(akQuote.nav) && (akQuote.nav ?? 0) > 0) {
        if (akQuote.money) {
          moneyQuote = {
            sevenDayYield: akQuote.sevenDayYield ?? null,
            tenThousandYield: akQuote.tenThousandYield ?? null,
          };
          latest = {
            date: akQuote.date ?? "",
            nav: 1,
            accumulatedNav: null,
            changePercent: null,
            previousNav: 1,
          };
        } else {
          latest = {
            date: akQuote.date ?? "",
            nav: Number(akQuote.nav),
            accumulatedNav: akQuote.accumulatedNav ?? null,
            changePercent: akQuote.dayPercent ?? null,
            previousNav: akQuote.prevNav ?? null,
          };
        }
      }
    } catch {
      latest = null;
    }
  }

  if (!latest) {
    const file = await fetchFundNavFile(fundCode);
    const last = file.items[file.items.length - 1];

    if (!last) {
      throw new StockUpstreamError("未找到该基金的净值数据");
    }

    const previous = file.items[file.items.length - 2] ?? null;
    latest = {
      date: last.date,
      nav: last.nav,
      accumulatedNav: last.accumulatedNav,
      changePercent: last.changePercent,
      previousNav: previous?.nav ?? null,
    };

  }

  const previousNav =
    latest.previousNav && latest.previousNav > 0
      ? latest.previousNav
      : latest.changePercent !== null && latest.changePercent !== -100
        ? latest.nav / (1 + latest.changePercent / 100)
        : latest.nav;
  const percent =
    latest.changePercent !== null
      ? latest.changePercent / 100
      : previousNav > 0
        ? latest.nav / previousNav - 1
        : 0;
  const change = latest.nav - previousNav;

  const isMoney =
    Boolean(moneyQuote) || /货币/.test(fundType) || /货币/.test(name);
  const quote: Quote = {
    code: normalized,
    name,
    now: latest.nav,
    low: Math.min(latest.nav, previousNav),
    high: Math.max(latest.nav, previousNav),
    percent: isMoney ? 0 : percent,
    yesterday: previousNav,
    source: moneyQuote ? "eastmoney-money" : "eastmoney-fund",
    open: latest.nav,
    change: isMoney ? 0 : change,
    timestamp: latest.date,
    board: isMoney ? "货币基金" : "场外基金",
    currency: "CNY",
    assetType: "fund",
    fundCode,
    fundType,
    unitNav: latest.nav,
    accumulatedNav: latest.accumulatedNav ?? undefined,
    navDate: latest.date,
    moneyFund: isMoney,
    sevenDayYield: moneyQuote?.sevenDayYield ?? undefined,
    tenThousandYield: moneyQuote?.tenThousandYield ?? undefined,
  };

  fundQuoteCache.set(fundCode, { at: Date.now(), quote });
  return quote;
}

export async function fetchFundQuotes(
  codes: string[]
): Promise<Record<string, { quote: Quote | null; error: string | null }>> {
  const entries = await Promise.all(
    codes.map(async (code) => {
      try {
        const quote = await fetchFundQuote(code);
        return [code, { quote, error: null }] as const;
      } catch (error) {
        const message = error instanceof Error ? error.message : "基金净值获取失败";
        return [code, { quote: null, error: message }] as const;
      }
    })
  );

  return Object.fromEntries(entries);
}

export async function fetchFundNavHistory(
  code: string,
  from?: string,
  to?: string
): Promise<FundNavHistory> {
  const fundCode = normalizeFundCode(code);
  const watchCode = `OF${fundCode}`;
  const cached = fundNavCache.get(fundCode);
  let name = cached?.name || "";
  let items: FundNavPoint[];
  let kind: FundNavHistory["kind"] = "nav";

  if (cached && Date.now() - cached.at < navCacheTtlMs) {
    items = cached.items;
  } else {
    const meta = await getFundMeta(fundCode).catch(() => null);
    name = meta?.name || "";
    const isMoney = /货币/.test(meta?.type ?? "") || /货币/.test(name);

    if (isMoney) {
      return {
        code: watchCode,
        fundCode,
        name: name || `基金${fundCode}`,
        kind: "money",
        items: [],
      };
    }

    items = [];

    // 优先直连东方财富历史净值文件（单次请求即可获得成立以来单位/累计净值，速度远快于 Python worker）
    try {
      const file = await fetchFundNavFile(fundCode);
      if (file.items.length > 0) {
        items = file.items;
        name = file.name || name;
        kind = "nav";
      }
    } catch {
      // 文件接口失败时回退 AkShare
    }

    if (items.length === 0) {
      try {
        const result = await akshareCall<{
          kind?: "nav" | "money" | "empty";
          items?: FundNavPoint[];
        }>("nav", { code: fundCode, money: false }, 30000);

        if (result.kind) {
          kind = result.kind;
        }

        if (Array.isArray(result.items)) {
          items = result.items
            .map((point) => ({
              date: String(point.date ?? ""),
              nav: Number(point.nav),
              accumulatedNav:
                point.accumulatedNav === null ||
                point.accumulatedNav === undefined
                  ? null
                  : Number(point.accumulatedNav),
              changePercent:
                point.changePercent === null ||
                point.changePercent === undefined
                  ? null
                  : Number(point.changePercent),
            }))
            .filter(
              (point) =>
                Boolean(point.date) &&
                Number.isFinite(point.nav) &&
                point.nav > 0
            );
        }

        if (items.length === 0 && kind === "nav") {
          kind = "empty";
        }
      } catch {
        kind = "empty";
      }
    }

    if (items.length > 0 || name) {
      fundNavCache.set(fundCode, { at: Date.now(), name, items });
    }
  }

  if (!name) {
    name = `基金${fundCode}`;
  }

  const filtered = items.filter((point) => {
    if (from && point.date < from) {
      return false;
    }

    if (to && point.date > to) {
      return false;
    }

    return true;
  });

  return { code: watchCode, fundCode, name, kind, items: filtered };
}
