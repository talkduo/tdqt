import { getFundDirectoryMap, fetchFundRecentNav } from "./funds";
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
  returnYtd: number | null;
  returnSince: number | null;
  inceptionDate: string;
};

export type FundScreenMatch = FundRankingItem & {
  latestDate: string;
  periodReturn: number;
  positiveDays: number;
  tradingDays: number;
  maxDrawdown: number;
  worstDay: number;
  note: string;
};

export type FundScreenHooks = {
  signal?: AbortSignal;
  onProgress?: (checked: number, total: number, matched: number) => void;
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

async function fetchRanking(ft: string): Promise<{
  dataDate: string;
  items: FundRankingItem[];
}> {
  const cached = rankingCache.get(ft);

  if (cached && Date.now() - cached.at < rankingTtlMs) {
    return { dataDate: cached.dataDate, items: cached.items };
  }

  const existing = rankingInflight.get(ft);

  if (existing) {
    return { dataDate: (await existing)[0]?.date ?? "", items: await existing };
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
        returnYtd: toNumber(row[14]),
        returnSince: toNumber(row[15]),
        inceptionDate: String(row[16] ?? ""),
      });
    }

    return items;
  })();

  rankingInflight.set(ft, promise);

  try {
    const items = await promise;
    const dataDate =
      items.find((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.date))?.date ?? "";
    rankingCache.set(ft, { at: Date.now(), dataDate, items });
    return { dataDate, items };
  } finally {
    rankingInflight.delete(ft);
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
  const limit = Math.min(100, Math.max(1, Math.floor(limitRaw)));
  const candidatePool = Math.min(
    160,
    Math.max(20, Math.floor(minValue("candidatePool") ?? 120))
  );
  const sortByRaw =
    typeof args.sortBy === "string" ? args.sortBy.trim() : "return1m";
  const sortOrder =
    typeof args.sortOrder === "string" && args.sortOrder === "asc"
      ? "asc"
      : "desc";

  const ranking = await fetchRanking(typeInfo.ft);
  let candidates = ranking.items;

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

  candidates = candidates.filter((item) => {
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

    return true;
  });

  const total = candidates.length;
  const filters: Record<string, unknown> = {
    fundType: typeInfo.label,
    stableDays: stableDays || undefined,
    stableReturnMin: stableDays ? stableReturnMin : undefined,
    stableReturnMax: stableDays ? stableReturnMax : undefined,
    positiveRatioMin: stableDays ? positiveRatioMin : undefined,
    maxDrawdownMax: stableDays ? maxDrawdownMax : undefined,
  };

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
      note: `单位净值 ${item.nav.toFixed(4)}，近1月 ${item.return1m ?? "--"}%，近1年 ${item.return1y ?? "--"}%`,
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

  const pool = pickCandidatePool(candidates, candidatePool, typeInfo.ft === "all");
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
    total,
    candidatesChecked: checked,
    failedCount: failed,
    truncated: pool.length < total,
    items,
    filters,
  };
}
