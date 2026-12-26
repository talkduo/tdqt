import { useEffect, useMemo, useState } from "react";

import { api, type IntradayPoint, type Quote } from "./api";

type Props = {
  code: string;
  quote: Quote | null;
};

function formatPrice(value: number | null | undefined, digits: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  return value.toFixed(digits);
}

function formatLots(volume: number | null | undefined, isHK: boolean): string {
  if (volume === null || volume === undefined || !Number.isFinite(volume)) {
    return "--";
  }

  if (isHK) {
    if (volume >= 10000) {
      return `${(volume / 10000).toFixed(2)}万`;
    }
    return String(Math.round(volume));
  }

  if (volume >= 10000) {
    return `${(volume / 10000).toFixed(2)}万`;
  }

  return String(Math.round(volume));
}

function formatTickTime(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  return `${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes()
  ).padStart(2, "0")}`;
}

export function OrderBook({ code, quote }: Props) {
  const [ticks, setTicks] = useState<IntradayPoint[]>([]);
  const isHK = code.startsWith("HK");
  const precision = quote && quote.now < 10 ? 3 : 2;

  useEffect(() => {
    let cancelled = false;

    const load = () => {
      if (document.visibilityState === "hidden") {
        return;
      }

      api
        .intraday(code, 1)
        .then((response) => {
          if (!cancelled) {
            setTicks(response.items);
          }
        })
        .catch(() => {
          // 明细获取失败时保留已有数据
        });
    };

    setTicks([]);
    load();
    const timer = window.setInterval(load, 30000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [code]);

  const asks = quote?.asks ?? [];
  const bids = quote?.bids ?? [];
  const hasLevels = asks.length > 0 || bids.length > 0;

  const recentTicks = useMemo(() => {
    const points = ticks.slice(-12).reverse();
    return points.map((point, index) => {
      const previous = points[index + 1];
      const direction =
        previous === undefined || point.price === previous.price
          ? "flat"
          : point.price > previous.price
            ? "up"
            : "down";
      return { ...point, direction };
    });
  }, [ticks]);

  const askRows = [...asks].reverse();

  return (
    <aside className="order-book">
      <div className="ob-head">五档盘口</div>

      {hasLevels ? (
        <div className="ob-levels">
          <div className="ob-sells">
            {askRows.map((level, index) => (
              <div className="ob-row" key={`ask-${index}`}>
                <span className="ob-label">卖{askRows.length - index}</span>
                <span className="ob-price">
                  {formatPrice(level.price, precision)}
                </span>
                <span className="ob-vol">
                  {formatLots(level.volume, isHK)}
                </span>
              </div>
            ))}
          </div>

          <div className="ob-mid">
            <span
              className={
                quote && quote.percent > 0
                  ? "up"
                  : quote && quote.percent < 0
                    ? "down"
                    : "flat"
              }
            >
              {formatPrice(quote?.now, precision)}
            </span>
            <span
              className={
                quote && quote.percent > 0
                  ? "up"
                  : quote && quote.percent < 0
                    ? "down"
                    : "flat"
              }
            >
              {quote
                ? `${quote.percent > 0 ? "+" : ""}${(
                    quote.percent * 100
                  ).toFixed(2)}%`
                : "--"}
            </span>
          </div>

          <div className="ob-buys">
            {bids.map((level, index) => (
              <div className="ob-row" key={`bid-${index}`}>
                <span className="ob-label">买{index + 1}</span>
                <span className="ob-price">
                  {formatPrice(level.price, precision)}
                </span>
                <span className="ob-vol">
                  {formatLots(level.volume, isHK)}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="ob-empty">暂无五档盘口</div>
      )}

      <div className="ob-head ob-detail-head">分时明细</div>
      {recentTicks.length > 0 ? (
        <div className="ob-ticks">
          {recentTicks.map((point) => (
            <div className="ob-row" key={point.time}>
              <span className="ob-label">{formatTickTime(point.time)}</span>
              <span className={`ob-price ${point.direction}`}>
                {formatPrice(point.price, precision)}
              </span>
              <span className="ob-vol">
                {formatLots(point.volume, isHK)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="ob-empty">暂无明细</div>
      )}
    </aside>
  );
}
