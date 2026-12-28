import { fetchKlines, StockInputError } from "./stocks";
import { screenStocks, type ScreenFilters, type StockSnapshot } from "./screener";

export type StableStockItem = StockSnapshot & {
  return1y: number;
  positiveMonths: number;
  totalMonths: number;
  positiveMonthsRatio: number;
  upDaysRatio: number;
  maxDrawdown1y: number;
  volatility1y: number;
  stabilityScore: number;
  stabilityPass: boolean;
  note: string;
};

export type StableStockHooks = {
  signal?: AbortSignal;
  onStart?: (candidateCount: number) => void;
  onProgress?: (checked: number, total: number, matched: number) => void;
  onMatch?: (item: StableStockItem) => void;
};

export type StableStockResult = {
  total: number;
  checked: number;
  failedCount: number;
  updatedAt: string;
  items: StableStockItem[];
  filters: Record<string, unknown>;
};

function numValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function strValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function computeStabilityMetrics(
  rows: Array<{ date: string; close: number }>,
  lookbackDays: number
): Omit<StableStockItem, keyof StockSnapshot | "note" | "stabilityPass"> | null {
  if (rows.length < 20) return null;
  const latestDate = rows[rows.length - 1].date;
  const end = new Date(`${latestDate}T00:00:00Z`);
  const start = new Date(end.getTime() - lookbackDays * 24 * 60 * 60 * 1000);
  const startDate = start.toISOString().slice(0, 10);
  const window = rows.filter((row) => row.date >= startDate && row.close > 0);
  if (window.length < 20) return null;

  const firstClose = window[0].close;
  const lastClose = window[window.length - 1].close;
  const return1y = (lastClose / firstClose - 1) * 100;

  let peak = window[0].close;
  let maxDrawdown1y = 0;
  for (const row of window) {
    if (row.close > peak) peak = row.close;
    const drawdown = ((peak - row.close) / peak) * 100;
    if (drawdown > maxDrawdown1y) maxDrawdown1y = drawdown;
  }

  const returns: number[] = [];
  let upDays = 0;
  for (let i = 1; i < window.length; i += 1) {
    const prev = window[i - 1].close;
    const change = (window[i].close - prev) / prev;
    returns.push(change);
    if (change > 0) upDays += 1;
  }
  const upDaysRatio = returns.length > 0 ? upDays / returns.length : 0;
  const mean = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
  const variance =
    returns.length > 1
      ? returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1)
      : 0;
  const volatility1y = Math.sqrt(variance) * Math.sqrt(252) * 100;

  const monthLast = new Map<string, number>();
  for (const row of window) {
    monthLast.set(row.date.slice(0, 7), row.close);
  }
  const monthCloses = Array.from(monthLast.values());
  let positiveMonths = 0;
  let totalMonths = 0;
  for (let i = 1; i < monthCloses.length; i += 1) {
    totalMonths += 1;
    if (monthCloses[i] > monthCloses[i - 1]) positiveMonths += 1;
  }
  const positiveMonthsRatio = totalMonths > 0 ? positiveMonths / totalMonths : 0;

  const stabilityScore =
    return1y * 0.35 +
    positiveMonthsRatio * 40 +
    upDaysRatio * 20 -
    maxDrawdown1y * 0.8 -
    volatility1y * 0.15;

  return {
    return1y: Number(return1y.toFixed(2)),
    positiveMonths,
    totalMonths,
    positiveMonthsRatio: Number(positiveMonthsRatio.toFixed(3)),
    upDaysRatio: Number(upDaysRatio.toFixed(3)),
    maxDrawdown1y: Number(maxDrawdown1y.toFixed(2)),
    volatility1y: Number(volatility1y.toFixed(2)),
    stabilityScore: Number(stabilityScore.toFixed(2)),
  };
}

export async function screenStableStocks(
  args: Record<string, unknown>,
  hooks?: StableStockHooks
): Promise<StableStockResult> {
  const board = strValue(args.board);
  const excludeSt =
    args.excludeSt === undefined ? undefined : Boolean(args.excludeSt);
  const screenFilters: ScreenFilters = {
    market: strValue(args.market),
    board,
    keyword: strValue(args.keyword),
    excludeSt,
    priceMin: numValue(args.priceMin),
    priceMax: numValue(args.priceMax),
    percentMin: numValue(args.percentMin),
    percentMax: numValue(args.percentMax),
    amplitudeMin: numValue(args.amplitudeMin),
    amplitudeMax: numValue(args.amplitudeMax),
    change60dMin: numValue(args.change60dMin),
    change60dMax: numValue(args.change60dMax),
    changeYtdMin: numValue(args.changeYtdMin),
    changeYtdMax: numValue(args.changeYtdMax),
    turnoverMin: numValue(args.turnoverMin),
    turnoverMax: numValue(args.turnoverMax),
    peMin: numValue(args.peMin),
    peMax: numValue(args.peMax),
    pbMin: numValue(args.pbMin),
    pbMax: numValue(args.pbMax),
    marketCapMin: numValue(args.marketCapMin),
    marketCapMax: numValue(args.marketCapMax),
    sortBy: strValue(args.sortBy) || "percent",
    sortOrder: args.sortOrder === "asc" ? "asc" : "desc",
  };
  const scanLimit = Math.min(
    2000,
    Math.max(1, Math.floor(numValue(args.scanLimit) ?? 500))
  );
  const lookbackDays = Math.min(
    1095,
    Math.max(30, Math.floor(numValue(args.lookbackDays) ?? 365))
  );
  const return1yMin = numValue(args.return1yMin);
  const return1yMax = numValue(args.return1yMax);
  let positiveMonthsRatioMin = numValue(args.positiveMonthsRatioMin);
  if (positiveMonthsRatioMin !== undefined && positiveMonthsRatioMin > 1) {
    positiveMonthsRatioMin /= 100;
  }
  const maxDrawdownMax = numValue(args.maxDrawdown1yMax) ?? numValue(args.maxDrawdownMax);
  const upDaysRatioMin = numValue(args.upDaysRatioMin);
  const volatilityMax = numValue(args.volatility1yMax);
  const limit = Math.min(200, Math.max(1, Math.floor(numValue(args.limit) ?? 20)));
  const sortBy = strValue(args.sortBy) || "stabilityScore";
  const sortOrder = args.sortOrder === "asc" ? "asc" : "desc";

  const screened = await screenStocks({ ...screenFilters, limit: scanLimit });
  const candidates = screened.items;
  hooks?.onStart?.(candidates.length);

  const items: StableStockItem[] = [];
  let checked = 0;
  let failedCount = 0;
  let cursor = 0;
  const concurrency = Math.min(12, Math.max(1, candidates.length));

  const worker = async () => {
    while (true) {
      if (hooks?.signal?.aborted) {
        throw new StockInputError("检索任务已取消");
      }
      const index = cursor;
      cursor += 1;
      if (index >= candidates.length) break;
      const candidate = candidates[index];
      try {
        let rows: Awaited<ReturnType<typeof fetchKlines>> | null = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const fetched = await fetchKlines(candidate.code, {
              period: "day",
              adjust: "qfq",
              count: 300,
            });
            if (fetched.length >= 20) {
              rows = fetched;
              break;
            }
          } catch {
            // 网络失败重试一次
          }
          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 180));
          }
        }
        if (!rows) {
          failedCount += 1;
          continue;
        }
        const metrics = computeStabilityMetrics(
          rows.map((row) => ({ date: row.date, close: row.close })),
          lookbackDays
        );
        if (!metrics) {
          failedCount += 1;
          continue;
        }
        if (return1yMin !== undefined && metrics.return1y < return1yMin - 1e-9) continue;
        if (return1yMax !== undefined && metrics.return1y > return1yMax + 1e-9) continue;
        if (
          positiveMonthsRatioMin !== undefined &&
          metrics.positiveMonthsRatio < positiveMonthsRatioMin - 1e-9
        ) {
          continue;
        }
        if (maxDrawdownMax !== undefined && metrics.maxDrawdown1y > maxDrawdownMax + 1e-9) {
          continue;
        }
        if (upDaysRatioMin !== undefined && metrics.upDaysRatio < upDaysRatioMin - 1e-9) {
          continue;
        }
        if (volatilityMax !== undefined && metrics.volatility1y > volatilityMax + 1e-9) {
          continue;
        }
        const stabilityPass =
          metrics.return1y >= 0 &&
          metrics.positiveMonthsRatio >= 0.6 &&
          metrics.maxDrawdown1y <= 25 &&
          metrics.volatility1y <= 35 &&
          metrics.upDaysRatio >= 0.45;
        const note =
          `近1年涨幅${metrics.return1y >= 0 ? "+" : ""}${metrics.return1y.toFixed(2)}%，` +
          `上涨月份 ${metrics.positiveMonths}/${metrics.totalMonths}，` +
          `上涨天数占比${(metrics.upDaysRatio * 100).toFixed(0)}%，` +
          `最大回撤${metrics.maxDrawdown1y.toFixed(2)}%，年化波动${metrics.volatility1y.toFixed(2)}%，` +
          `稳定评分${metrics.stabilityScore.toFixed(1)}，` +
          (stabilityPass
            ? "稳定性达标"
            : "稳定性未达标（需近1年正收益、上涨月份≥60%、最大回撤≤25%、年化波动≤35%、上涨天数占比≥45%）");
        const item: StableStockItem = { ...candidate, ...metrics, stabilityPass, note };
        items.push(item);
        hooks?.onMatch?.(item);
      } catch (error) {
        if (hooks?.signal?.aborted) throw error;
        failedCount += 1;
      } finally {
        checked += 1;
        hooks?.onProgress?.(checked, candidates.length, items.length);
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const numericSort = (field: string, left: StableStockItem, right: StableStockItem) => {
    const a = Number((left as unknown as Record<string, unknown>)[field]);
    const b = Number((right as unknown as Record<string, unknown>)[field]);
    const av = Number.isFinite(a) ? a : -Infinity;
    const bv = Number.isFinite(b) ? b : -Infinity;
    return sortOrder === "asc" ? av - bv : bv - av;
  };
  items.sort((left, right) => {
    if (sortBy === "return1y") return numericSort("return1y", left, right);
    if (sortBy === "maxDrawdown1y" || sortBy === "maxDrawdown1yMax") {
      return numericSort("maxDrawdown1y", left, right);
    }
    if (sortBy === "percent") return numericSort("percent", left, right);
    return numericSort("stabilityScore", left, right);
  });

  return {
    total: items.length,
    checked,
    failedCount,
    updatedAt: screened.updatedAt,
    items: items.slice(0, limit),
    filters: {
      board,
      excludeSt,
      priceMin: screenFilters.priceMin,
      priceMax: screenFilters.priceMax,
      lookbackDays,
      return1yMin,
      return1yMax,
      positiveMonthsRatioMin,
      maxDrawdown1yMax: maxDrawdownMax,
      upDaysRatioMin,
      volatility1yMax: volatilityMax,
      sortBy,
      sortOrder,
      limit,
    },
  };
}
