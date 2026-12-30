import { query } from "./db";

export type QuoteSourceName = "tencent" | "sina" | "eastmoney" | "auto";

export type QuoteSourceDefinition = {
  id: QuoteSourceName;
  name: string;
  description: string;
};

export const QUOTE_SOURCE_DEFINITIONS: QuoteSourceDefinition[] = [
  {
    id: "tencent",
    name: "腾讯行情",
    description: "批量实时行情，包含五档盘口、成交额与行情数据时间",
  },
  {
    id: "sina",
    name: "新浪行情",
    description: "直连新浪实时行情，包含五档盘口与行情数据时间",
  },
  {
    id: "eastmoney",
    name: "东方财富",
    description: "通过 stock-api 东方财富源获取基础报价",
  },
  {
    id: "auto",
    name: "自动数据源",
    description: "stock-api 自动多源兜底，用于前序数据源均不可用时",
  },
];

export const DEFAULT_QUOTE_SOURCE_ORDER: QuoteSourceName[] = [
  "tencent",
  "sina",
  "eastmoney",
  "auto",
];

export const DEFAULT_QUOTE_REFRESH_INTERVAL_MS = 1000;
export const MIN_QUOTE_REFRESH_INTERVAL_MS = 200;
export const MAX_QUOTE_REFRESH_INTERVAL_MS = 60_000;

export type QuoteSourceConfig = {
  order: QuoteSourceName[];
  disabled: QuoteSourceName[];
  refreshIntervalMs: number;
};

const sourceCooldownMs = 30_000;

let cachedConfig: QuoteSourceConfig | null = null;

type SourceHealth = {
  downUntil: number;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
};

const sourceHealth = new Map<QuoteSourceName, SourceHealth>();

function getHealth(source: QuoteSourceName): SourceHealth {
  let health = sourceHealth.get(source);

  if (!health) {
    health = {
      downUntil: 0,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastError: null,
    };
    sourceHealth.set(source, health);
  }

  return health;
}

function isQuoteSourceName(value: unknown): value is QuoteSourceName {
  return (
    typeof value === "string" &&
    (DEFAULT_QUOTE_SOURCE_ORDER as string[]).includes(value)
  );
}

export function sanitizeQuoteRefreshIntervalMs(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);

  if (!Number.isFinite(numeric)) {
    return DEFAULT_QUOTE_REFRESH_INTERVAL_MS;
  }

  return Math.round(
    Math.min(
      MAX_QUOTE_REFRESH_INTERVAL_MS,
      Math.max(MIN_QUOTE_REFRESH_INTERVAL_MS, numeric)
    )
  );
}

export function sanitizeQuoteSourceConfig(input: {
  order?: unknown;
  disabled?: unknown;
  refreshIntervalMs?: unknown;
}): QuoteSourceConfig {
  const rawOrder = Array.isArray(input.order)
    ? input.order.filter(isQuoteSourceName)
    : [];
  const order: QuoteSourceName[] = [];

  for (const source of rawOrder) {
    if (!order.includes(source)) {
      order.push(source);
    }
  }

  for (const source of DEFAULT_QUOTE_SOURCE_ORDER) {
    if (!order.includes(source)) {
      order.push(source);
    }
  }

  const rawDisabled = Array.isArray(input.disabled)
    ? input.disabled.filter(isQuoteSourceName)
    : [];
  const disabled = DEFAULT_QUOTE_SOURCE_ORDER.filter((source) =>
    rawDisabled.includes(source)
  );

  return {
    order,
    disabled,
    refreshIntervalMs: sanitizeQuoteRefreshIntervalMs(input.refreshIntervalMs),
  };
}

export async function getQuoteSourceConfig(): Promise<QuoteSourceConfig> {
  if (cachedConfig) {
    return cachedConfig;
  }

  try {
    const result = await query<{
      order_json: string;
      disabled_json: string;
      refresh_interval_ms?: number | null;
    }>(
      "SELECT order_json, disabled_json, refresh_interval_ms FROM quote_source_settings WHERE id = 1"
    );
    const row = result.rows[0];

    if (row) {
      cachedConfig = sanitizeQuoteSourceConfig({
        order: JSON.parse(row.order_json),
        disabled: JSON.parse(row.disabled_json),
        refreshIntervalMs: row.refresh_interval_ms,
      });
      return cachedConfig;
    }
  } catch {
    // 表尚未创建或数据损坏时使用默认顺序
  }

  cachedConfig = {
    order: [...DEFAULT_QUOTE_SOURCE_ORDER],
    disabled: [],
    refreshIntervalMs: DEFAULT_QUOTE_REFRESH_INTERVAL_MS,
  };
  return cachedConfig;
}

export async function saveQuoteSourceConfig(input: {
  order?: unknown;
  disabled?: unknown;
  refreshIntervalMs?: unknown;
}): Promise<QuoteSourceConfig> {
  const config = sanitizeQuoteSourceConfig(input);

  await query(
    `INSERT INTO quote_source_settings (id, order_json, disabled_json, refresh_interval_ms, updated_at)
     VALUES (1, $1, $2, $3, $4)
     ON CONFLICT(id) DO UPDATE SET
       order_json = excluded.order_json,
       disabled_json = excluded.disabled_json,
       refresh_interval_ms = excluded.refresh_interval_ms,
       updated_at = excluded.updated_at`,
    [
      JSON.stringify(config.order),
      JSON.stringify(config.disabled),
      config.refreshIntervalMs,
      new Date().toISOString(),
    ]
  );

  cachedConfig = config;
  clearQuoteSourceCooldowns();
  return config;
}

export function clearQuoteSourceCooldowns(): void {
  for (const health of sourceHealth.values()) {
    health.downUntil = 0;
  }
}

export function isQuoteSourceReady(source: QuoteSourceName): boolean {
  return Date.now() >= getHealth(source).downUntil;
}

export function markQuoteSourceSuccess(source: QuoteSourceName): void {
  const health = getHealth(source);
  health.downUntil = 0;
  health.lastSuccessAt = new Date().toISOString();
  health.lastError = null;
}

export function markQuoteSourceDown(
  source: QuoteSourceName,
  error?: string
): void {
  const health = getHealth(source);
  health.downUntil = Date.now() + sourceCooldownMs;
  health.lastErrorAt = new Date().toISOString();
  health.lastError = (error || "数据源不可用").slice(0, 200);
}

export type QuoteSourceStatus = QuoteSourceDefinition & {
  order: number;
  enabled: boolean;
  available: boolean;
  cooldownRemainingMs: number;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
};

export async function getQuoteSourceStatusList(): Promise<
  QuoteSourceStatus[]
> {
  const config = await getQuoteSourceConfig();
  const now = Date.now();

  return config.order.map((source, index) => {
    const definition = QUOTE_SOURCE_DEFINITIONS.find(
      (item) => item.id === source
    ) as QuoteSourceDefinition;
    const health = sourceHealth.get(source);
    const cooldownRemainingMs = health
      ? Math.max(0, health.downUntil - now)
      : 0;
    const enabled = !config.disabled.includes(source);

    return {
      ...definition,
      order: index + 1,
      enabled,
      available: enabled && cooldownRemainingMs === 0,
      cooldownRemainingMs,
      lastSuccessAt: health?.lastSuccessAt ?? null,
      lastErrorAt: health?.lastErrorAt ?? null,
      lastError: health?.lastError ?? null,
    };
  });
}
