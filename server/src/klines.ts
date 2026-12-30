import { getRawDatabase, query } from "./db";
import {
  fetchKlines,
  type KlineAdjust,
  type KlinePeriod,
  type KlineRow,
} from "./stocks";

export type CachedKlineQuery = {
  period: KlinePeriod;
  adjust: KlineAdjust;
  from?: string;
  to?: string;
};

// 行情源对单次 K 线数量有上限，按可用上限从大到小回退尝试
const fullCounts: Record<KlinePeriod, number[]> = {
  day: [2000, 1000, 640, 320, 120],
  week: [2000, 1000, 640, 320, 120],
  month: [500, 320, 200, 120, 60],
};

const recentCounts: Record<KlinePeriod, number> = {
  day: 15,
  week: 6,
  month: 4,
};

const freshMs = 10_000;

const inflight = new Map<string, Promise<void>>();

type MetaRow = {
  fetched_at: string;
};

type KlineDbRow = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  source: string | null;
};

function cacheKey(
  code: string,
  period: KlinePeriod,
  adjust: KlineAdjust
): string {
  return `${code}|${period}|${adjust}`;
}

function saveRows(
  code: string,
  period: KlinePeriod,
  adjust: KlineAdjust,
  rows: KlineRow[]
): void {
  if (rows.length === 0) {
    return;
  }

  const db = getRawDatabase();
  const statement = db.prepare(
    `INSERT INTO kline_cache (
       code, period, adjust, date, open, high, low, close, volume, source
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(code, period, adjust, date) DO UPDATE SET
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       volume = excluded.volume,
       source = excluded.source`
  );

  db.exec("BEGIN");
  try {
    for (const row of rows) {
      statement.run(
        code,
        period,
        adjust,
        row.date,
        row.open,
        row.high,
        row.low,
        row.close,
        row.volume ?? null,
        row.source ?? null
      );
    }

    db.prepare(
      `INSERT INTO kline_cache_meta (code, period, adjust, fetched_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(code, period, adjust) DO UPDATE SET
         fetched_at = excluded.fetched_at`
    ).run(code, period, adjust, new Date().toISOString());
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function runOnce(key: string, task: () => Promise<void>): Promise<void> {
  const existing = inflight.get(key);

  if (existing) {
    return existing;
  }

  const promise = task().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, promise);
  return promise;
}

async function fillFullHistory(
  code: string,
  period: KlinePeriod,
  adjust: KlineAdjust
): Promise<void> {
  const key = cacheKey(code, period, adjust);
  await runOnce(`full:${key}`, async () => {
    let lastError: unknown = null;

    for (const count of fullCounts[period]) {
      try {
        const rows = await fetchKlines(code, { period, adjust, count });

        if (rows.length > 0) {
          saveRows(code, period, adjust, rows);
          return;
        }
      } catch (error) {
        lastError = error;
      }
    }

    if (lastError) {
      throw lastError;
    }
  });
}

async function refreshRecent(
  code: string,
  period: KlinePeriod,
  adjust: KlineAdjust
): Promise<void> {
  const key = cacheKey(code, period, adjust);
  await runOnce(`recent:${key}`, async () => {
    const rows = await fetchKlines(code, {
      period,
      adjust,
      count: recentCounts[period],
    });
    saveRows(code, period, adjust, rows);
  });
}

export async function getCachedKlines(
  code: string,
  input: CachedKlineQuery
): Promise<KlineRow[]> {
  const { period, adjust, from, to } = input;
  const metaResult = await query<MetaRow>(
    `SELECT fetched_at FROM kline_cache_meta
     WHERE code = $1 AND period = $2 AND adjust = $3`,
    [code, period, adjust]
  );
  const meta = metaResult.rows[0];

  if (!meta) {
    // 首次加载：拉取完整历史并保存到本地 SQLite
    await fillFullHistory(code, period, adjust);
  } else {
    const fetchedAt = Date.parse(meta.fetched_at);

    if (!Number.isFinite(fetchedAt) || Date.now() - fetchedAt > freshMs) {
      if (from || to) {
        // 区间增量同步需要拿到最新数据，等待刷新完成
        try {
          await refreshRecent(code, period, adjust);
        } catch {
          // 增量刷新失败时继续使用本地缓存
        }
      } else {
        // 全量历史请求直接返回本地缓存，后台刷新，避免切换股票时被上游网络阻塞
        void refreshRecent(code, period, adjust).catch(() => {
          // 后台刷新失败不影响当前使用缓存
        });
      }
    }
  }

  const conditions = ["code = $1", "period = $2", "adjust = $3"];
  const params: Array<string | number> = [code, period, adjust];

  if (from) {
    conditions.push(`date >= $${params.length + 1}`);
    params.push(from);
  }

  if (to) {
    conditions.push(`date <= $${params.length + 1}`);
    params.push(to);
  }

  const { rows } = await query<KlineDbRow>(
    `SELECT date, open, high, low, close, volume, source
     FROM kline_cache
     WHERE ${conditions.join(" AND ")}
     ORDER BY date ASC`,
    params
  );

  return rows.map((row) => ({
    date: row.date,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    ...(row.volume !== null ? { volume: row.volume } : {}),
    ...(row.source !== null ? { source: row.source } : {}),
  }));
}
