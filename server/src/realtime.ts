import { evaluateAlerts } from "./alerts";
import { query } from "./db";
import {
  getCachedQuotes,
  saveQuotes,
  type CachedQuoteEntry,
} from "./quoteCache";
import {
  DEFAULT_QUOTE_REFRESH_INTERVAL_MS,
  getQuoteSourceConfig,
  MIN_QUOTE_REFRESH_INTERVAL_MS,
} from "./quoteSourceConfig";
import { fetchQuotesFast, type Quote, type QuoteResult } from "./stocks";

export type RealtimeQuoteItem = {
  code: string;
  quote: Quote | null;
  quoteUpdatedAt: string | null;
  error: string | null;
};

export type QuotesPayload = {
  type: "quotes";
  time: string;
  items: RealtimeQuoteItem[];
};

type Listener = (payload: QuotesPayload) => void;
type ChangeListener = () => void;

const idleIntervalMs = 10000;

class RealtimeHub {
  private listeners = new Set<Listener>();
  private changeListeners = new Set<ChangeListener>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private started = false;

  start(): void {
    if (this.started) {
      return;
    }

    this.started = true;
    this.schedule(0);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    this.kick();

    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeChanges(listener: ChangeListener): () => void {
    this.changeListeners.add(listener);

    return () => {
      this.changeListeners.delete(listener);
    };
  }

  notifyWatchlistChanged(): void {
    for (const listener of this.changeListeners) {
      try {
        listener();
      } catch {
        // 单个订阅者通知失败不影响其他连接
      }
    }

    this.kick();
  }

  kick(): void {
    if (!this.started || this.polling) {
      return;
    }

    this.schedule(0);
  }

  stop(): void {
    this.started = false;

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(delay: number): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.pollOnce();
    }, delay);
  }

  private async pollOnce(): Promise<void> {
    if (this.polling || !this.started) {
      return;
    }

    this.polling = true;
    const startedAt = Date.now();
    let hasActiveRules = false;

    try {
      const rulesResult = await query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM alert_rules WHERE enabled = 1"
      );
      hasActiveRules = Number(rulesResult.rows[0]?.count ?? 0) > 0;

      const hasSubscribers = this.listeners.size > 0;

      if (hasSubscribers || hasActiveRules) {
        const codeResult = await query<{ code: string }>(
          "SELECT code FROM watchlist_items ORDER BY id ASC"
        );
        const codes = codeResult.rows.map((row) => row.code);
        const quoteMap: Record<string, QuoteResult> =
          codes.length > 0 ? await fetchQuotesFast(codes) : {};

        if (codes.length > 0) {
          saveQuotes(
            Object.values(quoteMap).map((entry) => entry.quote ?? undefined)
          );
        }

        const cachedEntries: Record<string, CachedQuoteEntry> =
          hasSubscribers && codes.length > 0
            ? await getCachedQuotes(codes).catch(() => ({}))
            : {};

        if (hasSubscribers) {
          // 自选为空时也推送空列表，便于客户端同步外部变更（如清空自选）
          const payload: QuotesPayload = {
            type: "quotes",
            time: new Date().toISOString(),
            items: codes.map((code) => ({
              code,
              quote: quoteMap[code]?.quote ?? null,
              quoteUpdatedAt: cachedEntries[code]?.updatedAt ?? null,
              error: quoteMap[code]?.error ?? null,
            })),
          };

          for (const listener of this.listeners) {
            try {
              listener(payload);
            } catch {
              // 单个订阅者写入失败不影响其他连接
            }
          }
        }

        if (hasActiveRules && codes.length > 0) {
          await evaluateAlerts(quoteMap);
        }
      }
    } catch (error) {
      console.error(
        `[realtime] 行情轮询失败: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    } finally {
      this.polling = false;

      if (this.started) {
        const active = this.listeners.size > 0 || hasActiveRules;
        const elapsed = Date.now() - startedAt;
        const config = await getQuoteSourceConfig().catch(() => null);
        const activeIntervalMs =
          config?.refreshIntervalMs ?? DEFAULT_QUOTE_REFRESH_INTERVAL_MS;
        this.schedule(
          active
            ? Math.max(MIN_QUOTE_REFRESH_INTERVAL_MS, activeIntervalMs - elapsed)
            : idleIntervalMs
        );
      }
    }
  }
}

export const realtimeHub = new RealtimeHub();
