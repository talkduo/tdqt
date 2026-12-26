import { pool } from "./db";
import { fetchQuotesFast, type Quote } from "./stocks";

export type RealtimeQuoteItem = {
  code: string;
  quote: Quote | null;
  error: string | null;
};

export type QuotesPayload = {
  type: "quotes";
  time: string;
  items: RealtimeQuoteItem[];
};

type Listener = (payload: QuotesPayload) => void;

const pollIntervalMs = 2000;

class RealtimeHub {
  private listeners = new Set<Listener>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);

    if (this.listeners.size === 1) {
      this.schedule(0);
    }

    return () => {
      this.listeners.delete(listener);

      if (this.listeners.size === 0) {
        this.stop();
      }
    };
  }

  kick(): void {
    if (this.listeners.size === 0) {
      return;
    }

    if (this.polling) {
      return;
    }

    this.schedule(0);
  }

  stop(): void {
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
    if (this.polling) {
      return;
    }

    this.polling = true;
    const startedAt = Date.now();

    try {
      const { rows } = await pool.query<{ code: string }>(
        "SELECT code FROM watchlist_items ORDER BY id ASC"
      );
      const codes = rows.map((row) => row.code);

      if (codes.length > 0 && this.listeners.size > 0) {
        const quoteMap = await fetchQuotesFast(codes);
        const payload: QuotesPayload = {
          type: "quotes",
          time: new Date().toISOString(),
          items: codes.map((code) => ({
            code,
            quote: quoteMap[code]?.quote ?? null,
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
    } catch (error) {
      console.error(
        `[realtime] 行情轮询失败: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    } finally {
      this.polling = false;

      if (this.listeners.size > 0) {
        const elapsed = Date.now() - startedAt;
        this.schedule(Math.max(500, pollIntervalMs - elapsed));
      }
    }
  }
}

export const realtimeHub = new RealtimeHub();
