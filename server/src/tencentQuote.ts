import type { OrderBookLevel, Quote } from "./stocks";

type TencentBatchLine = {
  key: string;
  fields: string[];
};

const quoteBatchSize = 60;

function toNumber(value: string | undefined): number | null {
  if (value === undefined || value === "") {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseTimestamp(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  if (value.includes("/")) {
    return value.replace(/\//g, "-");
  }

  const match = value.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);

  if (!match) {
    return value;
  }

  const [, year, month, day, hour, minute, second] = match;
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

function parseLevels(
  fields: string[],
  startIndex: number
): { levels: OrderBookLevel[]; count: number } {
  const levels: OrderBookLevel[] = [];
  let count = 0;

  for (let index = 0; index < 5; index += 1) {
    const price = toNumber(fields[startIndex + index * 2]);
    const volume = toNumber(fields[startIndex + index * 2 + 1]);

    if (price !== null && price > 0) {
      levels.push({ price, volume });
      count += 1;
    }
  }

  return { levels, count };
}

function parseBoard(code: string, rawType: string | undefined): string {
  const type = rawType ?? "";

  if (code.startsWith("HK")) {
    return "港股";
  }

  if (type.includes("LOF") || code.startsWith("SZ16")) {
    return "LOF";
  }

  if (type.includes("ETF") || code.startsWith("SH5") || code.startsWith("SZ15")) {
    return "ETF";
  }

  if (type.includes("KCB") || code.startsWith("SH688")) {
    return "科创板";
  }

  if (type.includes("CYB") || code.startsWith("SZ30")) {
    return "创业板";
  }

  if (code.startsWith("BJ")) {
    return "北交所";
  }

  return "主板";
}

export function parseTencentQuote(raw: string, code: string): Quote | null {
  const fields = raw.split("~");

  if (fields.length < 50) {
    return null;
  }

  const name = fields[1]?.trim();
  const now = toNumber(fields[3]);
  const yesterday = toNumber(fields[4]);

  if (!name || now === null || now <= 0 || yesterday === null) {
    return null;
  }

  const percentRaw = toNumber(fields[32]);
  const percent =
    percentRaw !== null
      ? percentRaw / 100
      : yesterday !== 0
        ? (now - yesterday) / yesterday
        : 0;
  const high = toNumber(fields[33]) ?? now;
  const low = toNumber(fields[34]) ?? now;
  const timestamp = parseTimestamp(fields[30]);
  const isHK = code.startsWith("HK") || fields[0] === "100";

  if (isHK) {
    const open = toNumber(fields[5]);
    const change = toNumber(fields[31]);
    const volume = toNumber(fields[36]) ?? toNumber(fields[6]);
    const amount = toNumber(fields[37]);
    const pe = toNumber(fields[39]);
    const amplitude = toNumber(fields[43]);
    const marketCap = toNumber(fields[44]);
    const floatMarketCap = toNumber(fields[45]);
    const pb = toNumber(fields[47]);
    const bidPrice = toNumber(fields[9]);
    const askPrice = toNumber(fields[19]);
    const bids: OrderBookLevel[] =
      bidPrice !== null && bidPrice > 0
        ? [{ price: bidPrice, volume: toNumber(fields[10]) }]
        : [];
    const asks: OrderBookLevel[] =
      askPrice !== null && askPrice > 0
        ? [{ price: askPrice, volume: toNumber(fields[20]) }]
        : [];

    return {
      code,
      name,
      now,
      high,
      low,
      percent,
      yesterday,
      source: "tencent",
      board: parseBoard(code, undefined),
      currency: "HKD",
      ...(open !== null ? { open } : {}),
      ...(change !== null ? { change } : {}),
      ...(volume !== null ? { volume } : {}),
      ...(amount !== null ? { amount } : {}),
      ...(pe !== null ? { pe } : {}),
      ...(amplitude !== null ? { amplitude } : {}),
      ...(marketCap !== null ? { marketCap } : {}),
      ...(floatMarketCap !== null ? { floatMarketCap } : {}),
      ...(pb !== null ? { pb } : {}),
      ...(timestamp ? { timestamp } : {}),
      ...(bids.length > 0 ? { bids } : {}),
      ...(asks.length > 0 ? { asks } : {}),
    };
  }

  const open = toNumber(fields[5]);
  const change = toNumber(fields[31]);
  const volume = toNumber(fields[36]) ?? toNumber(fields[6]);
  const amountField35 = fields[35]?.split("/")[2];
  const amountFrom35 = toNumber(amountField35);
  const amountWan = toNumber(fields[57]) ?? toNumber(fields[37]);
  const amount =
    amountFrom35 ?? (amountWan !== null ? amountWan * 10000 : null);
  const turnover = toNumber(fields[38]);
  const peStatic = toNumber(fields[52]);
  const peDynamic = toNumber(fields[39]);
  const pe =
    peStatic !== null && peStatic !== 0 ? peStatic : peDynamic;
  const avgPrice = toNumber(fields[51]);
  const amplitude = toNumber(fields[43]);
  const floatMarketCap = toNumber(fields[44]);
  const marketCap = toNumber(fields[45]);
  const pb = toNumber(fields[46]);
  const limitUp = toNumber(fields[47]);
  const limitDown = toNumber(fields[48]);
  const volumeRatio = toNumber(fields[49]);

  const askLevels = parseLevels(fields, 19);
  const bidLevels = parseLevels(fields, 9);
  const board = parseBoard(code, fields[61]);
  // 场内基金行情扩展字段：78 为 IOPV 盘中估值，81 为最新单位净值
  const isFundQuote = board === "ETF" || board === "LOF";
  const iopv = isFundQuote ? toNumber(fields[78]) : null;
  const latestNav = isFundQuote ? toNumber(fields[81]) : null;

  return {
    code,
    name,
    now,
    high,
    low,
    percent,
    yesterday,
    source: "tencent",
    board,
    ...(iopv !== null && iopv > 0 ? { iopv } : {}),
    ...(latestNav !== null && latestNav > 0 ? { latestNav } : {}),
    currency: fields[82] || "CNY",
    ...(open !== null ? { open } : {}),
    ...(change !== null ? { change } : {}),
    ...(volume !== null ? { volume } : {}),
    ...(amount !== null ? { amount } : {}),
    ...(turnover !== null ? { turnover } : {}),
    ...(pe !== null ? { pe } : {}),
    ...(avgPrice !== null ? { avgPrice } : {}),
    ...(amplitude !== null ? { amplitude } : {}),
    ...(floatMarketCap !== null ? { floatMarketCap } : {}),
    ...(marketCap !== null ? { marketCap } : {}),
    ...(pb !== null ? { pb } : {}),
    ...(limitUp !== null ? { limitUp } : {}),
    ...(limitDown !== null ? { limitDown } : {}),
    ...(volumeRatio !== null ? { volumeRatio } : {}),
    ...(timestamp ? { timestamp } : {}),
    bids: bidLevels.levels,
    asks: askLevels.levels,
  };
}

function parseTencentBody(body: string): TencentBatchLine[] {
  const lines: TencentBatchLine[] = [];
  const pattern = /v_([a-z0-9]+)="([^"]*)"/gi;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(body)) !== null) {
    lines.push({ key: match[1], fields: match[2].split("~") });
  }

  return lines;
}

export async function fetchSinaQuotes(
  codes: string[],
  timeoutMs = 5000
): Promise<Record<string, Quote | null>> {
  const result: Record<string, Quote | null> = {};
  const supported = codes.filter(
    (code) => code.startsWith("SH") || code.startsWith("SZ")
  );

  if (supported.length === 0) {
    return result;
  }

  const unique = [...new Set(supported)];

  for (let offset = 0; offset < unique.length; offset += quoteBatchSize) {
    const batch = unique.slice(offset, offset + quoteBatchSize);
    const query = batch.map((code) => code.toLowerCase()).join(",");

    try {
      const response = await fetch(`https://hq.sinajs.cn/list=${query}`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Referer: "https://finance.sina.com.cn/",
          "User-Agent": "Mozilla/5.0",
        },
      });

      if (!response.ok) {
        continue;
      }

      const buffer = await response.arrayBuffer();
      const body = new TextDecoder("gbk").decode(buffer);
      const pattern = /var hq_str_([a-z0-9]+)="([^"]*)"/gi;
      let match: RegExpExecArray | null;

      while ((match = pattern.exec(body)) !== null) {
        const code = match[1].toUpperCase();
        const fields = match[2].split(",");

        if (fields.length < 32) {
          continue;
        }

        const name = fields[0]?.trim();
        const open = toNumber(fields[1]);
        const yesterday = toNumber(fields[2]);
        const now = toNumber(fields[3]);
        const high = toNumber(fields[4]);
        const low = toNumber(fields[5]);

        if (!name || now === null || now <= 0 || yesterday === null || yesterday <= 0) {
          continue;
        }

        const bids: OrderBookLevel[] = [];
        const asks: OrderBookLevel[] = [];

        for (let level = 0; level < 5; level += 1) {
          const bidVolume = toNumber(fields[10 + level * 2]);
          const bidPrice = toNumber(fields[11 + level * 2]);
          const askVolume = toNumber(fields[20 + level * 2]);
          const askPrice = toNumber(fields[21 + level * 2]);

          if (bidPrice !== null && bidPrice > 0) {
            bids.push({ price: bidPrice, volume: bidVolume });
          }

          if (askPrice !== null && askPrice > 0) {
            asks.push({ price: askPrice, volume: askVolume });
          }
        }

        const date = fields[30]?.trim();
        const time = fields[31]?.trim();
        const timestamp = date
          ? `${date.replace(/\//g, "-")}${time ? ` ${time}` : ""}`
          : null;
        const volume = toNumber(fields[8]);
        const amount = toNumber(fields[9]);

        result[code] = {
          code,
          name,
          now,
          high: high ?? now,
          low: low ?? now,
          percent: (now - yesterday) / yesterday,
          yesterday,
          source: "sina",
          board: parseBoard(code, undefined),
          currency: "CNY",
          ...(open !== null ? { open } : {}),
          change: now - yesterday,
          ...(volume !== null ? { volume } : {}),
          ...(amount !== null ? { amount } : {}),
          ...(timestamp ? { timestamp } : {}),
          bids,
          asks,
        };
      }
    } catch {
      // 单批失败由调用方切换到下一个数据源
    }
  }

  return result;
}

export async function fetchTencentQuotes(
  codes: string[],
  timeoutMs = 5000
): Promise<Record<string, Quote | null>> {
  const result: Record<string, Quote | null> = {};

  if (codes.length === 0) {
    return result;
  }

  const unique = [...new Set(codes)];

  for (let offset = 0; offset < unique.length; offset += quoteBatchSize) {
    const batch = unique.slice(offset, offset + quoteBatchSize);
    const query = batch.map((code) => code.toLowerCase()).join(",");

    try {
      const response = await fetch(`https://qt.gtimg.cn/q=${query}`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Referer: "https://gu.qq.com/",
          "User-Agent": "Mozilla/5.0",
        },
      });

      if (!response.ok) {
        continue;
      }

      const buffer = await response.arrayBuffer();
      const body = new TextDecoder("gbk").decode(buffer);

      for (const line of parseTencentBody(body)) {
        const code = line.key.toUpperCase();
        const quote = parseTencentQuote(line.fields.join("~"), code);

        if (quote) {
          result[code] = quote;
        }
      }
    } catch {
      // 单批失败由调用方回退其他数据源
    }
  }

  return result;
}
