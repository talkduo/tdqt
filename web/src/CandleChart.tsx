import { useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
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
import { formatAxisTime, formatCrosshairTime } from "./chartTime";
import {
  lightweightMarkerStyle,
  resolveMarkersToDates,
} from "./trading/markers";
import type { TradeChartMarker } from "./trading/types";

type Theme = "light" | "dark";

export const MA_PERIODS = [5, 10, 20, 30, 60, 120] as const;
export const DEFAULT_MA_PERIODS: readonly MaPeriod[] = [5, 10, 20];
export const MAX_MA_OVERLAY = 8;
export const MIN_MA_PERIOD = 2;
export const MAX_MA_PERIOD = 500;
export type MaPeriod = number;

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
  enabledMaPeriods?: readonly MaPeriod[];
  showVolume?: boolean;
  tradeMarkers?: TradeChartMarker[];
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

const presetMaColors: Record<number, { light: string; dark: string }> = {
  // 5 日白色、10 日黄色、20 日紫色、30 日绿色、60 日红色、120 日蓝色
  5: { light: "#111827", dark: "#ffffff" },
  10: { light: "#c77700", dark: "#f5c518" },
  20: { light: "#9333ea", dark: "#b57bff" },
  30: { light: "#15803d", dark: "#34d399" },
  60: { light: "#dc2626", dark: "#f87171" },
  120: { light: "#2563eb", dark: "#60a5fa" },
};

const extraMaColors: Array<{ light: string; dark: string }> = [
  { light: "#0e7490", dark: "#22d3ee" },
  { light: "#c2410c", dark: "#fb923c" },
  { light: "#be185d", dark: "#f472b6" },
  { light: "#4d7c0f", dark: "#a3e635" },
  { light: "#4338ca", dark: "#818cf8" },
  { light: "#a16207", dark: "#fde047" },
];

function buildMaConfigs(
  periods: readonly number[],
  theme: Theme
): Array<{ period: number; key: string; color: string }> {
  let customIndex = 0;

  return periods.map((period) => {
    const preset = presetMaColors[period];
    let palette = preset;

    if (!palette) {
      palette = extraMaColors[customIndex % extraMaColors.length];
      customIndex += 1;
    }

    return {
      period,
      key: `ma${period}`,
      color: theme === "dark" ? palette.dark : palette.light,
    };
  });
}

const chartPalettes = {
  light: {
    background: "#ffffff",
    text: "#5f6368",
    grid: "#f0f0f0",
    border: "#e5e5e5",
    crosshair: "rgba(229, 57, 53, 0.65)",
    crosshairLabel: "#e53935",
    separator: "#e5e5e5",
    separatorHover: "rgba(0, 0, 0, 0.06)",
    up: "#e53935",
    down: "#0f9d70",
    line: "#111111",
    volumeUp: "rgba(229, 57, 53, 0.35)",
    volumeDown: "rgba(15, 157, 112, 0.35)",
  },
  dark: {
    background: "#000000",
    text: "#a3a3a3",
    grid: "#141414",
    border: "#262626",
    crosshair: "rgba(239, 83, 80, 0.65)",
    crosshairLabel: "#ef5350",
    separator: "#262626",
    separatorHover: "rgba(255, 255, 255, 0.08)",
    up: "#ef5350",
    down: "#26a69a",
    line: "#f2f2f2",
    volumeUp: "rgba(239, 83, 80, 0.35)",
    volumeDown: "rgba(38, 166, 154, 0.35)",
  },
} as const;

function timeToDateText(time: Time): string {
  return formatCrosshairTime(time);
}

const defaultBarSpacing = 8;
const maxRangeBarSpacing = 24;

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

  if (realtime) {
    // 实时模式使用折线图，固定约 8px 一根的密度，避免数据少时被放大
    const lineBars = Math.max(24, Math.floor(plotWidth / defaultBarSpacing));
    const lastIndex = rows.length - 1;
    timeScale.setVisibleLogicalRange({
      from: lastIndex - lineBars + 1,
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
    const spanDays = Math.max(
      1,
      Math.round(
        (Date.parse(`${rangeEnd}T00:00:00`) -
          Date.parse(`${rangeStart}T00:00:00`)) /
          86400000
      )
    );
    // 同一区间在不同周期下使用相同的目标根数，确保切换日/周/月K时蜡烛宽度一致；
    // 同时限制最大蜡烛宽度不超过 24px，并让近1月/3月/6月/1年各档位产生明显缩放差异
    const minBarsByWidth = Math.max(
      12,
      Math.ceil(plotWidth / maxRangeBarSpacing)
    );
    const rangeFactor =
      spanDays <= 45 ? 1 : spanDays <= 120 ? 1.5 : spanDays <= 220 ? 3 : 6;
    const targetBars = Math.max(
      rangeBars,
      Math.round(minBarsByWidth * rangeFactor)
    );

    timeScale.setVisibleLogicalRange({
      from: last - targetBars + 1,
      to: last + 1,
    });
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
  enabledMaPeriods = DEFAULT_MA_PERIODS,
  showVolume = true,
  tradeMarkers = [],
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const lineRef = useRef<ISeriesApi<"Line"> | null>(null);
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

  const sortedMaPeriods = useMemo(() => {
    const valid = enabledMaPeriods.filter(
      (period) =>
        Number.isInteger(period) &&
        period >= MIN_MA_PERIOD &&
        period <= MAX_MA_PERIOD
    );
    return [...new Set(valid)].sort((a, b) => a - b).slice(0, MAX_MA_OVERLAY);
  }, [enabledMaPeriods]);

  const activeMaConfigs = useMemo(
    () => buildMaConfigs(sortedMaPeriods, theme),
    [sortedMaPeriods, theme]
  );

  const maData = useMemo(() => {
    return sortedMaPeriods.map((period) => {
      const points: LineData<Time>[] = [];
      let sum = 0;

      for (let index = 0; index < rows.length; index++) {
        sum += rows[index].close;

        if (index >= period) {
          sum -= rows[index - period].close;
        }

        if (index >= period - 1) {
          points.push({
            time: rows[index].date as Time,
            value: sum / period,
          });
        }
      }

      return { period, key: `ma${period}`, points };
    });
  }, [rows, sortedMaPeriods]);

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
          formatAxisTime(time, tickMarkType),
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
      priceLineVisible: false,
      lastValueVisible: true,
      priceLineWidth: 1,
      priceLineStyle: LineStyle.Dashed,
      priceLineColor: palette.up,
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
    });

    const lineSeries = chart.addSeries(LineSeries, {
      color: palette.line,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 3,
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
    });

    const volumeSeries = showVolume
      ? chart.addSeries(
          HistogramSeries,
          {
            priceFormat: { type: "volume" },
            priceLineVisible: false,
            lastValueVisible: false,
          },
          1
        )
      : null;

    if (volumeSeries) {
      volumeSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.12, bottom: 0 },
      });
    }

    const maSeries = Array.from({ length: MAX_MA_OVERLAY }, () =>
      chart.addSeries(
        LineSeries,
        {
          color: "transparent",
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          visible: false,
        },
        0
      )
    );

    const panes = chart.panes();

    if (showVolume) {
      panes[0]?.setStretchFactor(3.2);
      panes[1]?.setStretchFactor(1);
    }

    chartRef.current = chart;
    candleRef.current = candleSeries;
    lineRef.current = lineSeries;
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
      const linePoint = param.seriesData.get(lineSeries) as
        | LineData<Time>
        | undefined;

      if (!point && !linePoint) {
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

      if (point) {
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
        return;
      }

      if (linePoint) {
        const close = linePoint.value;
        const previousClose =
          index !== undefined && index > 0
            ? rowsRef.current[index - 1].close
            : undefined;
        const base = previousClose ?? close;
        const change = close - base;

        setHover({
          date,
          open: base,
          high: close,
          low: close,
          close,
          volume: undefined,
          change,
          changePercent: base ? (change / base) * 100 : 0,
        });
      }
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);

    // 鼠标悬浮只根据 X 轴吸附到最近的 K 线，并把横向十字线固定在该 K 线的收盘价位置
    const handlePointerMove = (event: MouseEvent) => {
      const currentRows = rowsRef.current;

      if (currentRows.length === 0) {
        return;
      }

      const rect = container.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const timeScale = chart.timeScale();

      if (
        x < 0 ||
        x > timeScale.width() ||
        y < 0 ||
        y > rect.height
      ) {
        chart.clearCrosshairPosition();
        setHover(null);
        return;
      }

      const logical = timeScale.coordinateToLogical(x);

      if (logical === null) {
        chart.clearCrosshairPosition();
        setHover(null);
        return;
      }

      const index = Math.min(
        currentRows.length - 1,
        Math.max(0, Math.round(logical))
      );
      const row = currentRows[index];
      const previousClose =
        index > 0 ? currentRows[index - 1].close : undefined;

      setHover(buildLegend(row, previousClose));
      chart.setCrosshairPosition(
        row.close,
        row.date as Time,
        candleSeries
      );
    };

    const handlePointerLeave = () => {
      chart.clearCrosshairPosition();
      setHover(null);
    };

    container.addEventListener("mousemove", handlePointerMove);
    container.addEventListener("mouseleave", handlePointerLeave);

    return () => {
      container.removeEventListener("mousemove", handlePointerMove);
      container.removeEventListener("mouseleave", handlePointerLeave);
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      lineRef.current = null;
      volumeRef.current = null;
      maRef.current = [];
    };
  }, [theme, showVolume]);

  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleRef.current;
    const lineSeries = lineRef.current;
    const volumeSeries = volumeRef.current;
    const maSeries = maRef.current;

    if (!chart || !candleSeries || !lineSeries || !maSeries.length) {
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

    if (rows.length === 0) {
      candleSeries.setData([]);
      lineSeries.setData([]);
      volumeSeries?.setData([]);
      maSeries.forEach((series) => series.setData([]));
      viewKeyRef.current = "";
      lastRowCountRef.current = 0;
      setHover(null);
      setLivePatch(null);
      return;
    }

    if (rows.length > 0) {
      const lastRow = rows[rows.length - 1];
      const lastClose = lastRow.close;
      const precision = lastClose < 10 ? 3 : 2;
      const priceFormat = {
        type: "price" as const,
        precision,
        minMove: precision === 3 ? 0.001 : 0.01,
      };

      const priceLineColor =
        lastRow.close >= lastRow.open ? palette.up : palette.down;

      candleSeries.applyOptions({
        priceFormat,
        priceLineColor,
        lastValueVisible: !realtime,
        priceLineVisible: false,
      });
      lineSeries.applyOptions({
        priceFormat,
        priceLineColor,
        lastValueVisible: realtime,
        priceLineVisible: false,
      });
      maSeries.forEach((series, index) => {
        const config = activeMaConfigs[index];
        series.applyOptions({
          priceFormat,
          visible: Boolean(config),
          color: config?.color ?? "transparent",
        });
      });
    }

    if (realtime) {
      candleSeries.setData([]);
      lineSeries.setData(
        rows.map((row) => ({
          time: row.date as Time,
          value: row.close,
        }))
      );
    } else {
      lineSeries.setData([]);
      candleSeries.setData(candleData);
    }

    if (volumeSeries) {
      const volumeData: HistogramData<Time>[] = rows.map((row) => ({
        time: row.date as Time,
        value: row.volume ?? 0,
        color: row.close >= row.open ? palette.volumeUp : palette.volumeDown,
      }));

      volumeSeries.setData(volumeData);
    }

    maSeries.forEach((series, index) => {
      const config = activeMaConfigs[index];
      const data = maData[index];

      if (!config || !data) {
        series.applyOptions({ visible: false, color: "transparent" });
        series.setData([]);
        return;
      }

      series.applyOptions({ visible: true, color: config.color });
      series.setData(data.points);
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
      const rightEdge = rows.length;
      chart.timeScale().setVisibleLogicalRange({
        from: rightEdge - widthBars,
        to: rightEdge,
      });
    }

    lastRowCountRef.current = rows.length;
    setHover(null);
    setLivePatch(null);
  }, [
    rows,
    maData,
    theme,
    viewKey,
    realtime,
    rangeStart,
    rangeEnd,
    activeMaConfigs,
  ]);

  useEffect(() => {
    const series = realtime ? lineRef.current : candleRef.current;
    if (!series) {
      return;
    }

    const precision =
      rows.length > 0 && rows[rows.length - 1].close < 10 ? 3 : 2;
    const resolved = resolveMarkersToDates(
      tradeMarkers,
      rows.map((row) => row.date),
      precision
    );
    const markers = resolved.map((marker) => ({
      time: marker.time as Time,
      ...lightweightMarkerStyle(marker.side),
      size: 1 as const,
      text: marker.text,
    }));
    const plugin = createSeriesMarkers(series, markers);
    return () => {
      plugin.detach();
    };
  }, [rows, tradeMarkers, theme, realtime]);

  useEffect(() => {
    const candleSeries = candleRef.current;
    const lineSeries = lineRef.current;

    if (!candleSeries || !lineSeries || rows.length === 0 || !liveQuote) {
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

    const livePriceLineColor =
      liveQuote.percent >= 0
        ? chartPalettes[theme].up
        : chartPalettes[theme].down;

    if (realtime) {
      lineSeries.applyOptions({ priceLineColor: livePriceLineColor });
      lineSeries.update({
        time: last.date as Time,
        value: close,
      });
    } else {
      candleSeries.applyOptions({ priceLineColor: livePriceLineColor });
      candleSeries.update({
        time: last.date as Time,
        open: last.open,
        high,
        low,
        close,
      });
    }

    const maSeries = maRef.current;

    activeMaConfigs.forEach((config, index) => {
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
  }, [liveQuote, rows, theme, realtime, activeMaConfigs]);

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

      for (const config of activeMaConfigs) {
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
            {activeMaConfigs.length > 0 && (
              <div className="legend-row ma-row">
                {activeMaConfigs.map((config) => {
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
            )}
          </>
        ) : (
          <div className="legend-row">
            <span className="legend-empty">
              {periodLabel}
              {realtime ? "实时折线" : "蜡烛图"}
            </span>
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
