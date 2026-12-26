import { StockUpstreamError } from "./stocks";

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
  items: IntradayPoint[];
  prevClose: number | null;
  updatedAt: string;
};

type CacheEntry = {
  fetchedAt: number;
  result: IntradayResult;
};

const cacheTtlMs = 15_000;
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<IntradayResult>>();

type MinuteLine = {
  time: string;
  price: number;
  cumulativeVolume: number;
  cumulativeAmount: number;
};

function parseMinuteLines(lines: unknown): MinuteLine[] {
  if (!Array.isArray(lines)) {
    return [];
  }

  const points: MinuteLine[] = [];

  for (const raw of lines) {
    if (typeof raw !== "string") {
      continue;
    }

    const [time, priceRaw, volumeRaw, amountRaw] = raw.split(" ");
    const price = Number(priceRaw);
    const cumulativeVolume = Number(volumeRaw);
    const cumulativeAmount = Number(amountRaw);

    if (
      !time ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(cumulativeVolume)
    ) {
      continue;
    }

    points.push({
      time,
      price,
      cumulativeVolume,
      cumulativeAmount: Number.isFinite(cumulativeAmount)
        ? cumulativeAmount
        : 0,
    });
  }

  return points;
}

function expandDay(
  dateText: string,
  lines: MinuteLine[],
  prevClose: number | null,
  isHK: boolean
): IntradayPoint[] {
  const match = dateText.match(/^(\d{4})(\d{2})(\d{2})$/);

  if (!match) {
    return [];
  }

  const date = `${match[1]}-${match[2]}-${match[3]}`;
  const points: IntradayPoint[] = [];
  let previousVolume = 0;
  let previousAmount = 0;

  for (const line of lines) {
    const hour = line.time.slice(0, 2);
    const minute = line.time.slice(2, 4);
    const minuteOfDay = Number(hour) * 60 + Number(minute);
    const inSession = isHK
      ? (minuteOfDay >= 570 && minuteOfDay <= 720) ||
        (minuteOfDay >= 780 && minuteOfDay <= 960)
      : (minuteOfDay >= 570 && minuteOfDay <= 690) ||
        (minuteOfDay >= 780 && minuteOfDay <= 900);

    if (!inSession) {
      continue;
    }

    const epochMs = Date.parse(`${date}T${hour}:${minute}:00+08:00`);

    if (!Number.isFinite(epochMs)) {
      continue;
    }

    const volume = Math.max(0, line.cumulativeVolume - previousVolume);
    const amount = Math.max(0, line.cumulativeAmount - previousAmount);
    previousVolume = line.cumulativeVolume;
    previousAmount = line.cumulativeAmount;
    const rawAvg =
      line.cumulativeVolume > 0 && line.cumulativeAmount > 0
        ? line.cumulativeAmount / line.cumulativeVolume
        : line.price;
    const lotsAvg =
      line.cumulativeVolume > 0 && line.cumulativeAmount > 0
        ? line.cumulativeAmount / (line.cumulativeVolume * 100)
        : line.price;
    // A股成交量单位为手（100股），成交额为元；港美股单位不同，取更接近当前价的结果
    const avgPrice =
      Math.abs(rawAvg - line.price) <= Math.abs(lotsAvg - line.price)
        ? rawAvg
        : lotsAvg;

    points.push({
      time: Math.floor(epochMs / 1000),
      date,
      price: line.price,
      avgPrice,
      volume,
      amount,
      prevClose,
    });
  }

  return points;
}

async function requestIntraday(
  code: string,
  days: 1 | 5
): Promise<IntradayResult> {
  const lower = code.toLowerCase();
  const isHK = lower.startsWith("hk");
  const endpoint =
    days === 5
      ? `https://web.ifzq.gtimg.cn/appstock/app/day/query?code=${lower}`
      : `https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${lower}`;
  let payload: {
    data?: Record<
      string,
      {
        data?:
          | { date?: string; data?: unknown }
          | Array<{ date?: string; data?: unknown; prec?: string }>;
        qt?: Record<string, unknown>;
      }
    >;
  };

  try {
    const response = await fetch(endpoint, {
      signal: AbortSignal.timeout(8000),
      headers: {
        Referer: "https://gu.qq.com/",
        "User-Agent": "Mozilla/5.0",
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    payload = (await response.json()) as typeof payload;
  } catch {
    throw new StockUpstreamError("分时数据源暂时不可用，请稍后重试");
  }

  const root = payload.data?.[lower];

  if (!root) {
    throw new StockUpstreamError("未获取到该股票的分时数据");
  }

  const items: IntradayPoint[] = [];
  let baseline: number | null = null;

  if (days === 5 && Array.isArray(root.data)) {
    const blocks = [...root.data].reverse();

    for (const block of blocks) {
      const lines = parseMinuteLines(block.data);
      const prevClose = block.prec ? Number(block.prec) : null;
      const prevValue =
        prevClose !== null && Number.isFinite(prevClose) ? prevClose : null;
      items.push(
        ...expandDay(block.date ?? "", lines, prevValue, isHK)
      );
    }

    const newestBlock = root.data[0];
    const precNumber = newestBlock?.prec ? Number(newestBlock.prec) : null;
    baseline =
      precNumber !== null && Number.isFinite(precNumber) ? precNumber : null;
  } else {
    const block = root.data as
      | { date?: string; data?: unknown }
      | Array<{ date?: string; data?: unknown; prec?: string }>
      | undefined;
    const dayData =
      block && !Array.isArray(block) ? block : undefined;
    const qtRaw = root.qt?.[lower];
    const qtFields = Array.isArray(qtRaw) ? (qtRaw as string[]) : [];
    const prevClose = Number(qtFields[4]);
    const prevValue =
      Number.isFinite(prevClose) && prevClose > 0 ? prevClose : null;
    items.push(
      ...expandDay(
        dayData?.date ?? "",
        parseMinuteLines(dayData?.data),
        prevValue,
        isHK
      )
    );
    baseline = prevValue;
  }

  if (items.length === 0) {
    throw new StockUpstreamError("未获取到该股票的分时数据");
  }

  return {
    items,
    prevClose: baseline,
    updatedAt: new Date().toISOString(),
  };
}

export async function fetchIntraday(
  code: string,
  days: 1 | 5
): Promise<IntradayResult> {
  const key = `${code}|${days}`;
  const cached = cache.get(key);

  if (cached && Date.now() - cached.fetchedAt <= cacheTtlMs) {
    return cached.result;
  }

  const existing = inflight.get(key);

  if (existing) {
    return existing;
  }

  const task = requestIntraday(code, days)
    .then((result) => {
      cache.set(key, { fetchedAt: Date.now(), result });
      return result;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, task);
  return task;
}
