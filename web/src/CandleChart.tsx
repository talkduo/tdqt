import { useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  HistogramSeries,
  LineSeries,
  LineStyle,
  TickMarkType,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type LineData,
  type MouseEventParams,
  type Time,
} from "lightweight-charts";

import type { Kline, Quote } from "./api";

type Theme = "light" | "dark";

type Props = {
  data: Kline[];
  loading: boolean;
  error: string | null;
  periodLabel: string;
  theme: Theme;
  viewKey: string;
  liveQuote: Quote | null;
  rangeStart: string | null;
  rangeEnd: string | null;
  realtime: boolean;
};

type CandlePoint = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

type Legend = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  change: number;
  changePercent: number;
};

const maConfigs = [
  { period: 5, color: "#f59e0b", key: "ma5" },
  { period: 10, color: "#3b82f6", key: "ma10" },
  { period: 20, color: "#a855f7", key: "ma20" },
  { period: 60, color: "#9ca3af", key: "ma60" },
] as const;

const chartPalettes = {
  light: {
    background: "#ffffff",
    text: "#5f6368",
    grid: "#f0f0f0",
    border: "#e5e5e5",
    crosshair: "#9aa0a6",
    crosshairLabel: "#131722",
    separator: "#e5e5e5",
    separatorHover: "rgba(0, 0, 0, 0.06)",
    up: "#e53935",
    down: "#0f9d70",
    volumeUp: "rgba(229, 57, 53, 0.35)",
    volumeDown: "rgba(15, 157, 112, 0.35)",
  },
  dark: {
    background: "#000000",
    text: "#a3a3a3",
    grid: "#141414",
    border: "#262626",
    crosshair: "#737373",
    crosshairLabel: "#e5e5e5",
    separator: "#262626",
    separatorHover: "rgba(255, 255, 255, 0.08)",
    up: "#ef5350",
    down: "#26a69a",
    volumeUp: "rgba(239, 83, 80, 0.35)",
    volumeDown: "rgba(38, 166, 154, 0.35)",
  },
} as const;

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

function formatTickMark(time: Time, tickMarkType: TickMarkType): string {
  const date = timeToDateText(time);
  const [year, month, day] = date.split("-");

  if (!year || !month) {
    return date;
  }

  if (tickMarkType === TickMarkType.Year) {
    return `${year}年`;
  }

  if (tickMarkType === TickMarkType.Month) {
    return `${year}-${month}`;
  }

  if (tickMarkType === TickMarkType.DayOfMonth) {
    return `${month}-${day ?? ""}`;
  }

  return date;
}

const defaultBarSpacing = 8;
const minPreferredSpacing = 1.6;
const maxPreferredSpacing = 12;

function resolveBarSpacing(chart: IChartApi, plotWidth: number): number {
  const visibleRange = chart.timeScale().getVisibleLogicalRange();

  if (visibleRange && visibleRange.to > visibleRange.from) {
    const spacing = plotWidth / (visibleRange.to - visibleRange.from);

    if (
      Number.isFinite(spacing) &&
      spacing >= minPreferredSpacing &&
      spacing <= maxPreferredSpacing
    ) {
      return spacing;
    }
  }

  return defaultBarSpacing;
}

function applyVisibleRange(
  chart: IChartApi,
  rows: CandlePoint[],
  realtime: boolean,
  rangeStart: string | null,
  rangeEnd: string | null
): void {
  if (rows.length === 0) {
    return;
  }

  const timeScale = chart.timeScale();
  const plotWidth = Math.max(120, timeScale.width() || 800);
  const spacing = resolveBarSpacing(chart, plotWidth);
  const targetBars = Math.max(12, Math.floor(plotWidth / spacing));

  if (realtime) {
    const lastIndex = rows.length - 1;
    // 固定蜡烛像素宽度；历史不足时左侧留空，避免少数 K 线被放大铺满
    timeScale.setVisibleLogicalRange({
      from: lastIndex - targetBars + 1,
      to: lastIndex + 1,
    });
    return;
  }

  if (rangeStart && rangeEnd) {
    let first = rows.findIndex((row) => row.date >= rangeStart);

    if (first < 0) {
      first = 0;
    }

    let last = -1;

    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (rows[index].date <= rangeEnd) {
        last = index;
        break;
      }
    }

    if (last < first) {
      timeScale.fitContent();
      return;
    }

    const rangeBars = last - first + 1;

    if (rangeBars > targetBars) {
      // 所选区间内 K 线超过当前可视容量时完整展示该区间
      timeScale.setVisibleLogicalRange({ from: first, to: last + 1 });
    } else {
      // 区间 K 线偏少时向左补充历史，保持与切换前一致的蜡烛宽度
      timeScale.setVisibleLogicalRange({
        from: last - targetBars + 1,
        to: last + 1,
      });
    }

    return;
  }

  timeScale.fitContent();
}

function directionClass(value: number): string {
  if (value > 0) {
    return "up";
  }

  if (value < 0) {
    return "down";
  }

  return "flat";
}

function formatSigned(value: number, digits: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;
}

function formatVolume(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  if (Math.abs(value) >= 100000000) {
    return `${(value / 100000000).toFixed(2)}亿`;
  }

  if (Math.abs(value) >= 10000) {
    return `${(value / 10000).toFixed(2)}万`;
  }

  return String(Math.round(value));
}

function buildLegend(
  row: CandlePoint,
  previousClose: number | undefined
): Legend {
  const base = previousClose ?? row.open;
  const change = row.close - base;
  const changePercent = base ? (change / base) * 100 : 0;

  return {
    date: row.date,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
    change,
    changePercent,
  };
}

export function CandleChart({
  data,
  loading,
  error,
  periodLabel,
  theme,
  viewKey,
  liveQuote,
  rangeStart,
  rangeEnd,
  realtime,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const maRef = useRef<Array<ISeriesApi<"Line">>>([]);
  const viewKeyRef = useRef("");
  const lastRowCountRef = useRef(0);
  const [hover, setHover] = useState<Legend | null>(null);
  const [livePatch, setLivePatch] = useState<Legend | null>(null);

  const rows = useMemo<CandlePoint[]>(() => {
    const seen = new Set<string>();
    const list: CandlePoint[] = [];

    for (const row of data) {
      if (!row || !row.date || seen.has(row.date)) {
        continue;
      }

      if (
        ![row.open, row.high, row.low, row.close].every((value) =>
          Number.isFinite(value)
        )
      ) {
        continue;
      }

      seen.add(row.date);
      list.push({
        date: row.date,
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
      });
    }

    list.sort((left, right) => left.date.localeCompare(right.date));

    return list;
  }, [data]);

  const maData = useMemo(() => {
    return maConfigs.map((config) => {
      const points: LineData<Time>[] = [];
      let sum = 0;

      for (let index = 0; index < rows.length; index++) {
        sum += rows[index].close;

        if (index >= config.period) {
          sum -= rows[index - config.period].close;
        }

        if (index >= config.period - 1) {
          points.push({
            time: rows[index].date as Time,
            value: sum / config.period,
          });
        }
      }

      return { ...config, points };
    });
  }, [rows]);

  const rowByDate = useMemo(
    () => new Map(rows.map((row, index) => [row.date, index])),
    [rows]
  );

  const maByDate = useMemo(() => {
    const map = new Map<string, Record<string, number>>();

    maData.forEach((series) => {
      for (const point of series.points) {
        const date = String(point.time);
        const existing = map.get(date) ?? {};
        existing[series.key] = point.value;
        map.set(date, existing);
      }
    });

    return map;
  }, [maData]);

  const rowsRef = useRef(rows);
  const rowByDateRef = useRef(rowByDate);
  rowsRef.current = rows;
  rowByDateRef.current = rowByDate;

  useEffect(() => {
    const container = containerRef.current;

    if (!container) {
      return;
    }

    const palette = chartPalettes[theme];

    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: palette.background },
        textColor: palette.text,
        fontSize: 11,
        fontFamily:
          "'Noto Sans SC', 'Noto Sans CJK SC', 'Source Han Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif",
        attributionLogo: false,
        panes: {
          enableResize: true,
          separatorColor: palette.separator,
          separatorHoverColor: palette.separatorHover,
        },
      },
      grid: {
        vertLines: { color: palette.grid },
        horzLines: { color: palette.grid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: palette.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: palette.crosshairLabel,
        },
        horzLine: {
          color: palette.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: palette.crosshairLabel,
        },
      },
      rightPriceScale: {
        borderColor: palette.border,
        scaleMargins: { top: 0.08, bottom: 0.06 },
      },
      timeScale: {
        borderColor: palette.border,
        rightOffset: 3,
        lockVisibleTimeRangeOnResize: true,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) =>
          formatTickMark(time, tickMarkType),
      },
      localization: {
        locale: "zh-CN",
        timeFormatter: (time: Time) => timeToDateText(time),
      },
      // 缩放和平移全部复用 lightweight-charts 官方内置交互能力
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: true,
        axisDoubleClickReset: true,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: palette.up,
      downColor: palette.down,
      wickUpColor: palette.up,
      wickDownColor: palette.down,
      borderVisible: false,
      priceLineVisible: true,
      lastValueVisible: true,
      priceLineWidth: 1,
      priceLineStyle: LineStyle.Dashed,
      priceLineColor: palette.up,
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
    });

    const volumeSeries = chart.addSeries(
      HistogramSeries,
      {
        priceFormat: { type: "volume" },
        priceLineVisible: false,
        lastValueVisible: false,
      },
      1
    );

    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.12, bottom: 0 },
    });

    const maSeries = maConfigs.map((config) =>
      chart.addSeries(
        LineSeries,
        {
          color: config.color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        0
      )
    );

    const panes = chart.panes();
    panes[0]?.setStretchFactor(3.2);
    panes[1]?.setStretchFactor(1);

    chartRef.current = chart;
    candleRef.current = candleSeries;
    volumeRef.current = volumeSeries;
    maRef.current = maSeries;
    viewKeyRef.current = "";
    lastRowCountRef.current = 0;

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param.time) {
        setHover(null);
        return;
      }

      const point = param.seriesData.get(candleSeries) as
        | CandlestickData<Time>
        | undefined;

      if (!point) {
        setHover(null);
        return;
      }

      const date = timeToDateText(param.time);
      const index = rowByDateRef.current.get(date);
      const row = index === undefined ? undefined : rowsRef.current[index];

      if (row) {
        const previousClose =
          index !== undefined && index > 0
            ? rowsRef.current[index - 1].close
            : undefined;
        setHover(buildLegend(row, previousClose));
        return;
      }

      const base = point.open;
      const change = point.close - base;

      setHover({
        date,
        open: point.open,
        high: point.high,
        low: point.low,
        close: point.close,
        volume: undefined,
        change,
        changePercent: base ? (change / base) * 100 : 0,
      });
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      maRef.current = [];
    };
  }, [theme]);

  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleRef.current;
    const volumeSeries = volumeRef.current;
    const maSeries = maRef.current;

    if (!chart || !candleSeries || !volumeSeries || !maSeries.length) {
      return;
    }

    const palette = chartPalettes[theme];
    const candleData: CandlestickData<Time>[] = rows.map((row) => ({
      time: row.date as Time,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
    }));

    const previousRowCount = lastRowCountRef.current;
    const previousVisibleRange = chart.timeScale().getVisibleLogicalRange();

    if (rows.length > 0) {
      const lastRow = rows[rows.length - 1];
      const lastClose = lastRow.close;
      const precision = lastClose < 10 ? 3 : 2;
      const priceFormat = {
        type: "price" as const,
        precision,
        minMove: precision === 3 ? 0.001 : 0.01,
      };

      candleSeries.applyOptions({
        priceFormat,
        priceLineColor: lastRow.close >= lastRow.open ? palette.up : palette.down,
      });
      maSeries.forEach((series) => series.applyOptions({ priceFormat }));
    }

    candleSeries.setData(candleData);

    const volumeData: HistogramData<Time>[] = rows.map((row) => ({
      time: row.date as Time,
      value: row.volume ?? 0,
      color: row.close >= row.open ? palette.volumeUp : palette.volumeDown,
    }));

    volumeSeries.setData(volumeData);

    maSeries.forEach((series, index) => {
      series.setData(maData[index]?.points ?? []);
    });

    if (rows.length > 0 && viewKeyRef.current !== viewKey) {
      viewKeyRef.current = viewKey;
      applyVisibleRange(chart, rows, realtime, rangeStart, rangeEnd);
    } else if (
      realtime &&
      previousVisibleRange &&
      previousRowCount > 0 &&
      previousVisibleRange.to >= previousRowCount - 3
    ) {
      // 实时模式下若视图原本停留在最右侧，新数据到达时保持贴住最新一根
      const widthBars = Math.max(
        10,
        previousVisibleRange.to - previousVisibleRange.from
      );
      const rightEdge = rows.length - 1 + 2;
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, rightEdge - widthBars),
        to: rightEdge,
      });
    }

    lastRowCountRef.current = rows.length;
    setHover(null);
    setLivePatch(null);
  }, [rows, maData, theme, viewKey, realtime, rangeStart, rangeEnd]);

  useEffect(() => {
    const candleSeries = candleRef.current;

    if (!candleSeries || rows.length === 0 || !liveQuote) {
      setLivePatch((previous) => (previous === null ? previous : null));
      return;
    }

    const last = rows[rows.length - 1];
    const close = liveQuote.now;

    if (!Number.isFinite(close) || close <= 0) {
      return;
    }

    const high = Math.max(
      last.high,
      close,
      Number.isFinite(liveQuote.high) && liveQuote.high > 0 ? liveQuote.high : 0
    );
    const low = Math.min(
      last.low,
      close,
      Number.isFinite(liveQuote.low) && liveQuote.low > 0
        ? liveQuote.low
        : last.low
    );

    candleSeries.applyOptions({
      priceLineColor:
        liveQuote.percent >= 0
          ? chartPalettes[theme].up
          : chartPalettes[theme].down,
    });
    candleSeries.update({
      time: last.date as Time,
      open: last.open,
      high,
      low,
      close,
    });

    const maSeries = maRef.current;

    maConfigs.forEach((config, index) => {
      const series = maSeries[index];

      if (!series || rows.length < config.period) {
        return;
      }

      let sum = close;

      for (let i = rows.length - config.period; i < rows.length - 1; i++) {
        sum += rows[i].close;
      }

      series.update({
        time: last.date as Time,
        value: sum / config.period,
      });
    });

    const previousClose = rows.length > 1 ? rows[rows.length - 2].close : undefined;

    setLivePatch(
      buildLegend(
        {
          date: last.date,
          open: last.open,
          high,
          low,
          close,
          volume: last.volume,
        },
        previousClose
      )
    );
  }, [liveQuote, rows, theme]);

  const latestRow = rows.length > 0 ? rows[rows.length - 1] : null;
  const latestLegend = latestRow
    ? buildLegend(
        latestRow,
        rows.length > 1 ? rows[rows.length - 2].close : undefined
      )
    : null;
  const liveActive =
    livePatch && latestRow && livePatch.date === latestRow.date
      ? livePatch
      : null;
  const active = hover ?? liveActive ?? latestLegend;
  const precision = active && active.close < 10 ? 3 : 2;
  const maValues = (() => {
    if (!active) {
      return undefined;
    }

    if (liveActive && active.date === liveActive.date) {
      const values: Record<string, number> = {};

      for (const config of maConfigs) {
        if (rows.length < config.period) {
          continue;
        }

        let sum = active.close;

        for (let i = rows.length - config.period; i < rows.length - 1; i++) {
          sum += rows[i].close;
        }

        values[config.key] = sum / config.period;
      }

      return values;
    }

    return maByDate.get(active.date);
  })();

  return (
    <div className="candle-wrap">
      <div className="candle-legend">
        {active ? (
          <>
            <div className="legend-row">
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
                <b className={directionClass(active.change)}>
                  {active.close.toFixed(precision)}
                </b>
              </span>
              <span>
                涨跌{" "}
                <b className={directionClass(active.change)}>
                  {formatSigned(active.change, precision)}（
                  {formatSigned(active.changePercent, 2)}%）
                </b>
              </span>
              <span>
                量 <b>{formatVolume(active.volume)}</b>
              </span>
            </div>
            <div className="legend-row ma-row">
              {maConfigs.map((config) => {
                const value = maValues?.[config.key];

                return (
                  <span
                    key={config.key}
                    className="ma-item"
                    style={{ color: config.color }}
                  >
                    MA{config.period}{" "}
                    <b style={{ color: config.color }}>
                      {value === undefined
                        ? "--"
                        : value.toFixed(precision)}
                    </b>
                  </span>
                );
              })}
            </div>
          </>
        ) : (
          <div className="legend-row">
            <span className="legend-empty">{periodLabel}蜡烛图</span>
          </div>
        )}
      </div>

      <div className="chart-plot">
        <div className="chart-canvas" ref={containerRef} />

        {loading && <div className="chart-overlay">K线加载中...</div>}

        {!loading && error && (
          <div className="chart-overlay error">{error}</div>
        )}

        {!loading && !error && rows.length === 0 && (
          <div className="chart-overlay">该时间范围内暂无K线数据</div>
        )}
      </div>
    </div>
  );
}
