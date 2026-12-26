import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  LineStyle,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
} from "lightweight-charts";

import type { Kline } from "./api";

type Props = {
  data: Kline[];
  loading: boolean;
  error: string | null;
  periodLabel: string;
};

type Legend = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
};

function timeToDateText(time: Time): string {
  if (typeof time === "string") {
    return time;
  }

  if (typeof time === "number") {
    return new Date(time * 1000).toISOString().slice(0, 10);
  }

  return `${time.year}-${String(time.month).padStart(2, "0")}-${String(
    time.day
  ).padStart(2, "0")}`;
}

function directionClass(open: number, close: number): string {
  if (close > open) {
    return "up";
  }

  if (close < open) {
    return "down";
  }

  return "flat";
}

export function CandleChart({ data, loading, error, periodLabel }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const [hover, setHover] = useState<Legend | null>(null);

  useEffect(() => {
    const container = containerRef.current;

    if (!container) {
      return;
    }

    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#8ea0bb",
        fontSize: 12,
        fontFamily:
          "'Noto Sans SC', 'Noto Sans CJK SC', 'Source Han Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif",
      },
      grid: {
        vertLines: { color: "rgba(148, 163, 184, 0.07)" },
        horzLines: { color: "rgba(148, 163, 184, 0.07)" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: "rgba(148, 163, 184, 0.45)",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#243247",
        },
        horzLine: {
          color: "rgba(148, 163, 184, 0.45)",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#243247",
        },
      },
      rightPriceScale: {
        borderColor: "rgba(148, 163, 184, 0.18)",
      },
      timeScale: {
        borderColor: "rgba(148, 163, 184, 0.18)",
        rightOffset: 4,
        minBarSpacing: 4,
        lockVisibleTimeRangeOnResize: true,
      },
      localization: {
        locale: "zh-CN",
      },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#f04747",
      downColor: "#16c784",
      borderVisible: false,
      wickUpColor: "#f04747",
      wickDownColor: "#16c784",
      priceFormat: {
        type: "price",
        precision: 3,
        minMove: 0.001,
      },
    });

    chartRef.current = chart;
    seriesRef.current = series;

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param.time) {
        setHover(null);
        return;
      }

      const point = param.seriesData.get(series) as
        | CandlestickData<Time>
        | undefined;

      if (!point) {
        setHover(null);
        return;
      }

      setHover({
        date: timeToDateText(param.time),
        open: point.open,
        high: point.high,
        low: point.low,
        close: point.close,
      });
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;

    if (!chart || !series) {
      return;
    }

    const seen = new Set<string>();
    const points: CandlestickData<Time>[] = [];

    for (const row of data) {
      if (seen.has(row.date)) {
        continue;
      }

      seen.add(row.date);
      points.push({
        time: row.date as Time,
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
      });
    }

    points.sort((left, right) => String(left.time).localeCompare(String(right.time)));

    if (points.length > 0) {
      const lastClose = points[points.length - 1].close as number;
      const precision = lastClose < 10 ? 3 : 2;

      series.applyOptions({
        priceFormat: {
          type: "price",
          precision,
          minMove: precision === 3 ? 0.001 : 0.01,
        },
      });
    }

    series.setData(points);
    chart.timeScale().fitContent();
    setHover(null);
  }, [data]);

  const latest = data.length > 0 ? data[data.length - 1] : null;
  const active: Legend | null =
    hover ??
    (latest
      ? {
          date: latest.date,
          open: latest.open,
          high: latest.high,
          low: latest.low,
          close: latest.close,
        }
      : null);
  const precision = active && active.close < 10 ? 3 : 2;

  return (
    <div className="candle-wrap">
      <div className="candle-legend">
        {active ? (
          <>
            <span className="legend-date">{active.date}</span>
            <span>
              开 <b>{active.open.toFixed(precision)}</b>
            </span>
            <span>
              高 <b>{active.high.toFixed(precision)}</b>
            </span>
            <span>
              低 <b>{active.low.toFixed(precision)}</b>
            </span>
            <span>
              收{" "}
              <b className={directionClass(active.open, active.close)}>
                {active.close.toFixed(precision)}
              </b>
            </span>
          </>
        ) : (
          <span className="legend-empty">{periodLabel}蜡烛图</span>
        )}
      </div>

      <div className="chart-plot">
        <div className="chart-canvas" ref={containerRef} />

        {loading && <div className="chart-overlay">K线加载中...</div>}

        {!loading && error && (
          <div className="chart-overlay error">{error}</div>
        )}

        {!loading && !error && data.length === 0 && (
          <div className="chart-overlay">该时间范围内暂无K线数据</div>
        )}
      </div>
    </div>
  );
}
