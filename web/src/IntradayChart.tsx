import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ColorType,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type HistogramData,
  type WhitespaceData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
} from "lightweight-charts";

import { api, type IntradayPoint, type Quote } from "./api";
import {
  formatTradeMarkerText,
  lightweightMarkerStyle,
} from "./trading/markers";
import type { TradeChartMarker } from "./trading/types";

type Theme = "light" | "dark";

export type IntradayMode =
  | "minute"
  | "five_day"
  | "today"
  | "yesterday"
  | "5D"
  | "1W"
  | "realtime";

type Props = {
  code: string;
  mode: IntradayMode;
  theme: Theme;
  liveQuote: Quote | null;
  sessionSplit?: boolean;
  showBreakData?: boolean;
  tradeMarkers?: TradeChartMarker[];
};

type LabelInfo = {
  date: string;
  monthDay: string;
  hour: string;
  minute: string;
  hhmm: string;
  hhmmss: string;
  isLast: boolean;
};

const multiDayModes: IntradayMode[] = ["five_day", "5D", "1W"];

const modeTitles: Record<IntradayMode, string> = {
  minute: "分时",
  five_day: "五日分时",
  today: "今日分时",
  yesterday: "昨日分时",
  "5D": "近5天分时",
  "1W": "近一周分时",
  realtime: "实时分时",
};

type SessionOverlayState = {
  lines: Array<{ key: string; x: number; label?: string }>;
  segments: Array<{
    key: string;
    left: number;
    width: number;
    label: string;
    kind: "open" | "break";
  }>;
};

const emptySessionOverlay: SessionOverlayState = {
  lines: [],
  segments: [],
};

function filterItemsForMode(
  items: IntradayPoint[],
  mode: IntradayMode
): IntradayPoint[] {
  const dates: string[] = [];

  for (const item of items) {
    if (!dates.includes(item.date)) {
      dates.push(item.date);
    }
  }

  if (dates.length === 0) {
    return [];
  }

  if (mode === "yesterday") {
    if (dates.length < 2) {
      return [];
    }

    const target = dates[dates.length - 2];
    return items.filter((item) => item.date === target);
  }

  if (mode === "today" || mode === "realtime") {
    const target = dates[dates.length - 1];
    return items.filter((item) => item.date === target);
  }

  if (mode === "5D" || mode === "1W" || mode === "five_day") {
    const keep = new Set(dates.slice(-5));
    return items.filter((item) => keep.has(item.date));
  }

  return items;
}

type ChartPoint = IntradayPoint & {
  chartTime: number;
};

const palettes = {
  light: {
    background: "#ffffff",
    text: "#5f6368",
    grid: "#f0f0f0",
    border: "#e5e5e5",
    crosshair: "rgba(229, 57, 53, 0.65)",
    crosshairLabel: "#e53935",
    baseline: "#9aa0a6",
    up: "#e53935",
    down: "#0f9d70",
    volumeUp: "rgba(229, 57, 53, 0.35)",
    volumeDown: "rgba(15, 157, 112, 0.35)",
    price: "#2563eb",
    avg: "#f59e0b",
    sessionLine: "rgba(15, 23, 42, 0.22)",
  },
  dark: {
    background: "#000000",
    text: "#a3a3a3",
    grid: "#141414",
    border: "#262626",
    crosshair: "rgba(239, 83, 80, 0.65)",
    crosshairLabel: "#ef5350",
    baseline: "#737373",
    up: "#ef5350",
    down: "#26a69a",
    volumeUp: "rgba(239, 83, 80, 0.35)",
    volumeDown: "rgba(38, 166, 154, 0.35)",
    price: "#60a5fa",
    avg: "#fbbf24",
    sessionLine: "rgba(255, 255, 255, 0.38)",
  },
} as const;

function formatVolume(value: number): string {
  if (!Number.isFinite(value)) {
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

function roundTickLabel(label: string): string {
  const [hourRaw, minuteRaw] = label.split(":");
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);

  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    return label;
  }

  const totalMinutes = Math.round((hour * 60 + minute) / 5) * 5;
  const safeMinutes = Math.min(24 * 60, totalMinutes);
  const roundedHour = Math.floor(safeMinutes / 60) % 24;
  const roundedMinute = safeMinutes % 60;

  return `${String(roundedHour).padStart(2, "0")}:${String(roundedMinute).padStart(2, "0")}`;
}

function buildChartPoints(
  items: IntradayPoint[],
  realtime = false
): ChartPoint[] {
  if (items.length === 0) {
    return [];
  }

  const start = items[0].time;

  return items.map((item, index) => ({
    ...item,
    chartTime: realtime ? item.time : start + index * 60,
  }));
}

export function IntradayChart({
  code,
  mode,
  theme,
  liveQuote,
  sessionSplit = true,
  showBreakData = true,
  tradeMarkers = [],
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const liveQuoteRef = useRef<Quote | null>(liveQuote);
  const latestQuoteDateRef = useRef("");
  const priceRef = useRef<ISeriesApi<"Line"> | null>(null);
  const avgRef = useRef<ISeriesApi<"Line"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const baseLineRef = useRef<IPriceLine | null>(null);
  const baseLineOwnerRef = useRef<ISeriesApi<"Line"> | null>(null);
  const priceSegmentsRef = useRef<ISeriesApi<"Line">[]>([]);
  const avgSegmentsRef = useRef<ISeriesApi<"Line">[]>([]);
  const priceBridgeRefs = useRef<ISeriesApi<"Line">[]>([]);
  const avgBridgeRefs = useRef<ISeriesApi<"Line">[]>([]);
  const lastPriceSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const markerSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const sessionSplitRef = useRef(sessionSplit);
  const viewKeyRef = useRef("");
  const pointsRef = useRef<ChartPoint[]>([]);
  const labelInfoRef = useRef(new Map<number, LabelInfo>());
  const modeRef = useRef(mode);
  const multiTickRef = useRef<{ key: number; date: string } | null>(null);
  const [rawItems, setRawItems] = useState<IntradayPoint[]>([]);
  const [rawPrevClose, setRawPrevClose] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<ChartPoint | null>(null);
  const [sessionOverlay, setSessionOverlay] =
    useState<SessionOverlayState>(emptySessionOverlay);
  const lastRealtimeBarCountRef = useRef(0);
  const fetchDays: 1 | 5 = mode === "minute" ? 1 : 5;
  const viewKey = `${code}|${mode}|${sessionSplit ? "split" : "continuous"}`;

  const items = useMemo(
    () => filterItemsForMode(rawItems, mode),
    [rawItems, mode]
  );
  const points = useMemo(
    () => buildChartPoints(items, mode === "realtime"),
    [items, mode]
  );

  const refreshSessionOverlay = useCallback(() => {
    const chart = chartRef.current;
    const currentPoints = pointsRef.current;

    if (
      !chart ||
      modeRef.current !== "realtime" ||
      !sessionSplitRef.current ||
      currentPoints.length === 0
    ) {
      setSessionOverlay((previous) =>
        previous.lines.length === 0 && previous.segments.length === 0
          ? previous
          : emptySessionOverlay
      );
      return;
    }

    const timeScale = chart.timeScale();
    const first = currentPoints[0];
    const last = currentPoints[currentPoints.length - 1];
    const gaps: Array<{ start: number; end: number }> = [];

    for (let index = 1; index < currentPoints.length; index += 1) {
      if (
        currentPoints[index].chartTime - currentPoints[index - 1].chartTime >
        120
      ) {
        gaps.push({
          start: currentPoints[index - 1].chartTime,
          end: currentPoints[index].chartTime,
        });
      }
    }

    const lines: SessionOverlayState["lines"] = [];
    const toX = (time: number): number | null => {
      const x = timeScale.timeToCoordinate(time as Time);
      return x === null || !Number.isFinite(x) ? null : x;
    };
    const openX = toX(first.chartTime);

    if (openX !== null) {
      lines.push({ key: "open", x: openX });
    }

    gaps.forEach((gap, index) => {
      const startX = toX(gap.start);
      const endX = toX(gap.end);

      if (startX !== null) {
        lines.push({ key: `gap-start-${index}`, x: startX });
      }

      if (endX !== null) {
        lines.push({ key: `gap-end-${index}`, x: endX });
      }
    });

    const closeX = toX(last.chartTime);

    if (closeX !== null) {
      lines.push({ key: "close", x: closeX, label: "收盘" });
    }

    const segments: SessionOverlayState["segments"] = [];

    if (gaps.length > 0) {
      let cursor = first.chartTime;

      gaps.forEach((gap, index) => {
        const startX = toX(cursor);
        const breakStartX = toX(gap.start);
        const breakEndX = toX(gap.end);

        if (
          startX !== null &&
          breakStartX !== null &&
          breakStartX - startX > 4
        ) {
          segments.push({
            key: `open-${index}`,
            left: startX,
            width: breakStartX - startX,
            label: "开盘",
            kind: "open",
          });
        }

        if (
          breakStartX !== null &&
          breakEndX !== null &&
          breakEndX - breakStartX > 4
        ) {
          segments.push({
            key: `break-${index}`,
            left: breakStartX,
            width: breakEndX - breakStartX,
            label: "休市",
            kind: "break",
          });
        }

        cursor = gap.end;
      });

      const lastStartX = toX(cursor);
      const closeSegX = toX(last.chartTime);

      if (
        lastStartX !== null &&
        closeSegX !== null &&
        closeSegX - lastStartX > 4
      ) {
        segments.push({
          key: "open-last",
          left: lastStartX,
          width: closeSegX - lastStartX,
          label: "开盘",
          kind: "open",
        });
      }
    } else if (openX !== null && closeX !== null && closeX - openX > 4) {
      segments.push({
        key: "open-0",
        left: openX,
        width: closeX - openX,
        label: "开盘",
        kind: "open",
      });
    }

    setSessionOverlay({ lines, segments });
  }, []);
  const prevClose = useMemo(
    () =>
      points.at(-1)?.prevClose ??
      rawPrevClose ??
      points[0]?.prevClose ??
      null,
    [points, rawPrevClose]
  );
  pointsRef.current = points;
  modeRef.current = mode;
  sessionSplitRef.current = sessionSplit;
  liveQuoteRef.current = liveQuote;

  const quoteTimestamp = liveQuote?.timestamp ?? "";
  const quoteMatch = quoteTimestamp.match(
    /(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2}):(\d{2})/
  );
  const latestQuoteDate = quoteMatch ? quoteMatch[1] : "";
  latestQuoteDateRef.current = latestQuoteDate;
  const latestQuoteSeconds = quoteMatch ? quoteMatch[4] : "00";
  const lastPointDate = points.at(-1)?.date ?? "";
  const latestSeconds =
    mode === "realtime" && lastPointDate === latestQuoteDate
      ? latestQuoteSeconds
      : "00";

  const labelInfo = useMemo(() => {
    const map = new Map<number, LabelInfo>();

    points.forEach((point, index) => {
      const realDate = new Date(point.time * 1000);
      const hour = String(realDate.getHours()).padStart(2, "0");
      const minute = String(realDate.getMinutes()).padStart(2, "0");
      const month = String(realDate.getMonth() + 1).padStart(2, "0");
      const day = String(realDate.getDate()).padStart(2, "0");
      const hhmm = `${hour}:${minute}`;
      const isLast = index === points.length - 1;

      map.set(point.chartTime, {
        date: point.date,
        monthDay: `${month}-${day}`,
        hour,
        minute,
        hhmm,
        hhmmss: `${hhmm}:${isLast ? latestSeconds : "00"}`,
        isLast,
      });
    });

    return map;
  }, [points, latestSeconds]);
  labelInfoRef.current = labelInfo;

  useEffect(() => {
    let cancelled = false;

    const load = (initial: boolean) => {
      if (initial) {
        setLoading(true);
        setError(null);
      }

      api
        .intraday(code, fetchDays)
        .then((response) => {
          if (cancelled) {
            return;
          }

          setRawItems(response.items);
          setRawPrevClose(response.prevClose);
          setError(null);
        })
        .catch((loadError: unknown) => {
          if (!cancelled && initial) {
            setRawItems([]);
            setRawPrevClose(null);
            setError(
              loadError instanceof Error ? loadError.message : "分时加载失败"
            );
          }
        })
        .finally(() => {
          if (!cancelled && initial) {
            setLoading(false);
          }
        });
    };

    setRawItems([]);
    setRawPrevClose(null);
    setHover(null);
    load(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") {
        load(false);
      }
    }, 30000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [code, fetchDays]);

  useEffect(() => {
    const container = containerRef.current;

    if (!container) {
      return;
    }

    const palette = palettes[theme];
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
          separatorColor: palette.border,
          separatorHoverColor:
            theme === "dark"
              ? "rgba(255, 255, 255, 0.08)"
              : "rgba(0, 0, 0, 0.06)",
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
        rightOffset: mode === "realtime" ? 0 : 2,
        lockVisibleTimeRangeOnResize: true,
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: Time) => {
          const key = typeof time === "number" ? time : Number(time);
          const currentMode = modeRef.current;
          let info = labelInfoRef.current.get(key);

          if (!info) {
            if (currentMode === "realtime") {
              return "";
            }

            const currentPoints = pointsRef.current;

            if (currentPoints.length === 0) {
              return "";
            }

            const index = Math.round(
              (key - currentPoints[0].chartTime) / 60
            );

            if (index < 0 || index >= currentPoints.length) {
              return "";
            }

            info = labelInfoRef.current.get(
              currentPoints[index].chartTime
            );
          }

          if (!info) {
            return "";
          }

          if (multiDayModes.includes(currentMode)) {
            const last = multiTickRef.current;

            if (!last || key <= last.key) {
              multiTickRef.current = { key, date: info.date };
              return info.monthDay;
            }

            if (last.date === info.date) {
              last.key = key;
              return "";
            }

            multiTickRef.current = { key, date: info.date };
            return info.monthDay;
          }

          const roundedLabel = roundTickLabel(info.hhmm);

          if (
            currentMode === "today" ||
            currentMode === "yesterday" ||
            currentMode === "minute"
          ) {
            // 今天/昨天/分时按小时显示刻度
            return roundedLabel.endsWith(":00") ? roundedLabel : "";
          }

          // 实时按分钟显示刻度
          return roundedLabel;
        },
      },
      localization: {
        locale: "zh-CN",
        timeFormatter: (time: Time) => {
          const key = typeof time === "number" ? time : Number(time);
          const currentPoints = pointsRef.current;
          let info = labelInfoRef.current.get(key);

          if (
            !info &&
            modeRef.current !== "realtime" &&
            currentPoints.length > 0
          ) {
            const index = Math.round(
              (key - currentPoints[0].chartTime) / 60
            );

            if (index >= 0 && index < currentPoints.length) {
              info = labelInfoRef.current.get(
                currentPoints[index].chartTime
              );
            }
          }

          if (!info) {
            return "";
          }

          if (multiDayModes.includes(modeRef.current)) {
            return `${info.monthDay} ${info.hhmm}`;
          }

          if (modeRef.current === "realtime" && info.isLast) {
            return info.hhmmss;
          }

          return info.hhmm;
        },
      },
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

    const priceSeries = chart.addSeries(LineSeries, {
      color: palette.price,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: true,
      priceLineStyle: LineStyle.Dashed,
      priceLineColor: palette.price,
      crosshairMarkerVisible: false,
    });

    const avgSeries = chart.addSeries(
      LineSeries,
      {
        color: palette.avg,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      },
      0
    );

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

    const panes = chart.panes();
    panes[0]?.setStretchFactor(3.2);
    panes[1]?.setStretchFactor(1);

    multiTickRef.current = null;
    lastRealtimeBarCountRef.current = 0;
    viewKeyRef.current = "";
    chartRef.current = chart;
    priceRef.current = priceSeries;
    avgRef.current = avgSeries;
    volumeRef.current = volumeSeries;
    priceSegmentsRef.current = [priceSeries];
    avgSegmentsRef.current = [avgSeries];
    priceBridgeRefs.current = [];
    avgBridgeRefs.current = [];
    lastPriceSeriesRef.current = priceSeries;
    // 隐藏折线仅用于承载模拟交易买卖点标记，不影响原有分时线
    const markerSeries = chart.addSeries(
      LineSeries,
      {
        color: "transparent",
        lineWidth: 1,
        lineVisible: false,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      },
      0
    );
    markerSeriesRef.current = markerSeries;
    baseLineRef.current = null;
    baseLineOwnerRef.current = null;
    setSessionOverlay(
      mode === "realtime" ? emptySessionOverlay : emptySessionOverlay
    );

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param.time) {
        setHover(null);
        return;
      }

      const key = typeof param.time === "number" ? param.time : Number(param.time);
      const found = pointsRef.current.find(
        (point) => point.chartTime === key
      );
      setHover(found ?? null);
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);

    // 鼠标悬浮只根据 X 轴吸附到最近的分时数据点，横向线跟随该点价格/折线
    const handlePointerMove = (event: MouseEvent) => {
      const currentPoints = pointsRef.current;

      if (currentPoints.length === 0) {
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

      let nearestIndex = -1;
      let nearestDistance = Number.POSITIVE_INFINITY;

      currentPoints.forEach((point, index) => {
        const coord = timeScale.timeToCoordinate(point.chartTime as Time);

        if (coord === null || !Number.isFinite(coord)) {
          return;
        }

        const distance = Math.abs(coord - x);

        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearestIndex = index;
        }
      });

      if (nearestIndex < 0) {
        chart.clearCrosshairPosition();
        setHover(null);
        return;
      }

      const point = currentPoints[nearestIndex];
      const quote = liveQuoteRef.current;
      const currentMode = modeRef.current;
      let price = point.price;

      if (nearestIndex === currentPoints.length - 1 && quote && currentMode !== "yesterday") {
        const quoteDate = latestQuoteDateRef.current;
        const quoteAllowed =
          !quoteDate ||
          point.date === quoteDate ||
          currentMode === "minute" ||
          currentMode === "today" ||
          currentMode === "realtime";

        if (quoteAllowed) {
          price = quote.now;
        }
      }

      setHover(point);

      if (priceRef.current) {
        chart.setCrosshairPosition(
          price,
          point.chartTime as Time,
          priceRef.current
        );
      }
    };

    const handlePointerLeave = () => {
      chart.clearCrosshairPosition();
      setHover(null);
    };

    container.addEventListener("mousemove", handlePointerMove);
    container.addEventListener("mouseleave", handlePointerLeave);

    let frame = 0;
    const scheduleOverlayRefresh = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(refreshSessionOverlay);
    };
    const resizeObserver = new ResizeObserver(scheduleOverlayRefresh);
    resizeObserver.observe(container);
    chart
      .timeScale()
      .subscribeVisibleLogicalRangeChange(scheduleOverlayRefresh);

    return () => {
      container.removeEventListener("mousemove", handlePointerMove);
      container.removeEventListener("mouseleave", handlePointerLeave);
      window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      chart
        .timeScale()
        .unsubscribeVisibleLogicalRangeChange(scheduleOverlayRefresh);
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.remove();
      chartRef.current = null;
      priceRef.current = null;
      avgRef.current = null;
      volumeRef.current = null;
      baseLineRef.current = null;
      baseLineOwnerRef.current = null;
      priceSegmentsRef.current = [];
      avgSegmentsRef.current = [];
      priceBridgeRefs.current = [];
      avgBridgeRefs.current = [];
      lastPriceSeriesRef.current = null;
      markerSeriesRef.current = null;
      setSessionOverlay(emptySessionOverlay);
    };
  }, [theme, mode, refreshSessionOverlay]);

  useEffect(() => {
    const chart = chartRef.current;
    const priceSeries = priceRef.current;
    const avgSeries = avgRef.current;
    const volumeSeries = volumeRef.current;

    if (!chart || !priceSeries || !avgSeries || !volumeSeries) {
      return;
    }

    const palette = palettes[theme];
    const previousRange = chart.timeScale().getVisibleLogicalRange();

    const segments: ChartPoint[][] = [];
    let currentSegment: ChartPoint[] = [];

    points.forEach((point, index) => {
      if (
        mode === "realtime" &&
        sessionSplit &&
        index > 0 &&
        point.chartTime - points[index - 1].chartTime > 120
      ) {
        if (currentSegment.length > 0) {
          segments.push(currentSegment);
        }

        currentSegment = [];
      }

      currentSegment.push(point);
    });

    if (currentSegment.length > 0) {
      segments.push(currentSegment);
    }

    const volumeData: Array<HistogramData<Time> | WhitespaceData<Time>> = [];
    let previousChartTime: number | null = null;
    let lunchBarCount = 0;
    const maxLunchBars = 24;

    points.forEach((point, index) => {
      if (
        mode === "realtime" &&
        sessionSplit &&
        previousChartTime !== null &&
        point.chartTime - previousChartTime > 120
      ) {
        // 实时模式在午间休市插入少量空白柱作为休市区间（最多 24 根宽度），
        // 同时断开各交易时段折线，避免线条横穿休市区域
        const gapMinutes = Math.round((point.chartTime - previousChartTime) / 60);
        const lunchBars = Math.min(Math.max(gapMinutes - 1, 1), maxLunchBars);

        for (let slot = 1; slot <= lunchBars; slot += 1) {
          const time =
            previousChartTime +
            Math.round(((point.chartTime - previousChartTime) * slot) / (lunchBars + 1));
          volumeData.push({ time: time as Time });
          lunchBarCount += 1;
        }
      }

      const reference =
        point.prevClose ??
        (index > 0 ? points[index - 1].price : point.price);

      volumeData.push({
        time: point.chartTime as Time,
        value: point.volume,
        color:
          point.price >= reference ? palette.volumeUp : palette.volumeDown,
      });
      previousChartTime = point.chartTime;
    });

    if (points.length > 0) {
      const lastPrice = points[points.length - 1].price;
      const precision = lastPrice < 10 ? 3 : 2;
      const priceFormat = {
        type: "price" as const,
        precision,
        minMove: precision === 3 ? 0.001 : 0.01,
      };
      priceRef.current?.applyOptions({ priceFormat });
      avgRef.current?.applyOptions({ priceFormat });
      priceSegmentsRef.current.forEach((series) =>
        series.applyOptions({ priceFormat })
      );
      avgSegmentsRef.current.forEach((series) =>
        series.applyOptions({ priceFormat })
      );
      priceBridgeRefs.current.forEach((series) =>
        series.applyOptions({ priceFormat })
      );
      avgBridgeRefs.current.forEach((series) =>
        series.applyOptions({ priceFormat })
      );
    }

    const ensureSegmentSeries = (segmentIndex: number) => {
      while (priceSegmentsRef.current.length <= segmentIndex) {
        const series = chart.addSeries(
          LineSeries,
          {
            color: palette.price,
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
            priceLineStyle: LineStyle.Dashed,
            priceLineColor: palette.price,
            crosshairMarkerVisible: false,
          },
          0
        );
        priceSegmentsRef.current.push(series);
      }

      while (avgSegmentsRef.current.length <= segmentIndex) {
        const series = chart.addSeries(
          LineSeries,
          {
            color: palette.avg,
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          },
          0
        );
        avgSegmentsRef.current.push(series);
      }
    };

    segments.forEach((segment, segmentIndex) => {
      ensureSegmentSeries(segmentIndex);
      const priceSegmentSeries = priceSegmentsRef.current[segmentIndex];
      const avgSegmentSeries = avgSegmentsRef.current[segmentIndex];

      if (!priceSegmentSeries || !avgSegmentSeries) {
        return;
      }

      const isLastSegment = segmentIndex === segments.length - 1;
      const segmentLast = segment[segment.length - 1];
      const segmentPriceLineColor =
        segmentLast.price >= (segmentLast.prevClose ?? segmentLast.price)
          ? palette.up
          : palette.down;

      priceSegmentSeries.applyOptions({
        priceLineVisible: false,
        lastValueVisible: isLastSegment,
        priceLineColor: segmentPriceLineColor,
      });

      priceSegmentSeries.setData(
        segment.map((point) => ({
          time: point.chartTime as Time,
          value: point.price,
        }))
      );
      avgSegmentSeries.setData(
        segment.map((point) => ({
          time: point.chartTime as Time,
          value: point.avgPrice,
        }))
      );
    });

    for (
      let index = segments.length;
      index < priceSegmentsRef.current.length;
      index += 1
    ) {
      priceSegmentsRef.current[index]?.applyOptions({
        priceLineVisible: false,
        lastValueVisible: false,
      });
      priceSegmentsRef.current[index]?.setData([]);
    }

    for (
      let index = segments.length;
      index < avgSegmentsRef.current.length;
      index += 1
    ) {
      avgSegmentsRef.current[index]?.setData([]);
    }

    const bridges: Array<{ from: ChartPoint; to: ChartPoint }> = [];

    if (mode === "realtime" && sessionSplit && showBreakData) {
      for (let index = 1; index < points.length; index += 1) {
        if (points[index].chartTime - points[index - 1].chartTime > 120) {
          bridges.push({ from: points[index - 1], to: points[index] });
        }
      }
    }

    const ensureBridgeSeries = (
      list: ISeriesApi<"Line">[],
      bridgeIndex: number
    ) => {
      while (list.length <= bridgeIndex) {
        list.push(
          chart.addSeries(
            LineSeries,
            {
              color: palette.sessionLine,
              lineWidth: 1,
              priceLineVisible: false,
              lastValueVisible: false,
              crosshairMarkerVisible: false,
            },
            0
          )
        );
      }

      return list[bridgeIndex];
    };

    bridges.forEach((bridge, bridgeIndex) => {
      const bridgePriceSeries = ensureBridgeSeries(
        priceBridgeRefs.current,
        bridgeIndex
      );
      const bridgeAvgSeries = ensureBridgeSeries(
        avgBridgeRefs.current,
        bridgeIndex
      );

      if (points.length > 0) {
        const lastPrice = points[points.length - 1].price;
        const precision = lastPrice < 10 ? 3 : 2;
        const priceFormat = {
          type: "price" as const,
          precision,
          minMove: precision === 3 ? 0.001 : 0.01,
        };
        bridgePriceSeries.applyOptions({ priceFormat });
        bridgeAvgSeries.applyOptions({ priceFormat });
      }

      bridgePriceSeries.setData([
        { time: bridge.from.chartTime as Time, value: bridge.from.price },
        { time: bridge.to.chartTime as Time, value: bridge.to.price },
      ]);
      bridgeAvgSeries.setData([
        { time: bridge.from.chartTime as Time, value: bridge.from.avgPrice },
        { time: bridge.to.chartTime as Time, value: bridge.to.avgPrice },
      ]);
    });

    for (
      let index = bridges.length;
      index < priceBridgeRefs.current.length;
      index += 1
    ) {
      priceBridgeRefs.current[index]?.setData([]);
    }

    for (
      let index = bridges.length;
      index < avgBridgeRefs.current.length;
      index += 1
    ) {
      avgBridgeRefs.current[index]?.setData([]);
    }

    lastPriceSeriesRef.current =
      priceSegmentsRef.current[Math.max(segments.length - 1, 0)] ?? null;

    if (points.length > 0 && lastPriceSeriesRef.current) {
      const lastPrice = points[points.length - 1].price;
      const precision = lastPrice < 10 ? 3 : 2;
      const priceFormat = {
        type: "price" as const,
        precision,
        minMove: precision === 3 ? 0.001 : 0.01,
      };
      priceRef.current?.applyOptions({ priceFormat });
      avgRef.current?.applyOptions({ priceFormat });
      priceSegmentsRef.current.forEach((series) =>
        series.applyOptions({ priceFormat })
      );
      avgSegmentsRef.current.forEach((series) =>
        series.applyOptions({ priceFormat })
      );
      priceBridgeRefs.current.forEach((series) =>
        series.applyOptions({ priceFormat })
      );
      avgBridgeRefs.current.forEach((series) =>
        series.applyOptions({ priceFormat })
      );
    }

    volumeSeries.setData(volumeData);
    markerSeriesRef.current?.setData(
      points.map((point) => ({
        time: point.chartTime as Time,
        value: point.price,
      }))
    );

    if (baseLineRef.current && baseLineOwnerRef.current) {
      baseLineOwnerRef.current.removePriceLine(baseLineRef.current);
      baseLineRef.current = null;
      baseLineOwnerRef.current = null;
    }

    if (prevClose !== null && prevClose > 0) {
      const owner = lastPriceSeriesRef.current ?? priceSeries;
      baseLineRef.current = owner.createPriceLine({
        price: prevClose,
        color: palette.baseline,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "昨收",
      });
      baseLineOwnerRef.current = owner;
    }

    const totalBars = points.length + lunchBarCount;

    if (mode === "realtime") {
      if (totalBars > 0) {
        const shouldReset =
          viewKeyRef.current !== viewKey ||
          lastRealtimeBarCountRef.current !== totalBars;

        if (shouldReset) {
          viewKeyRef.current = viewKey;
          lastRealtimeBarCountRef.current = totalBars;
          // 右侧默认留出 20% 空白，用于最新价持续更新
          const visibleBars = totalBars / 0.8;
          chart.timeScale().setVisibleLogicalRange({
            from: 0,
            to: visibleBars - 1,
          });
        } else if (previousRange) {
          chart.timeScale().setVisibleLogicalRange(previousRange);
        }
      }
    } else if (viewKeyRef.current !== viewKey) {
      if (points.length > 0) {
        viewKeyRef.current = viewKey;
        chart.timeScale().fitContent();
      }
    } else if (previousRange) {
      chart.timeScale().setVisibleLogicalRange(previousRange);
    }

    setHover(null);
    window.requestAnimationFrame(refreshSessionOverlay);
  }, [
    points,
    theme,
    viewKey,
    prevClose,
    mode,
    sessionSplit,
    showBreakData,
    refreshSessionOverlay,
  ]);

  useEffect(() => {
    const priceSeries = lastPriceSeriesRef.current ?? priceRef.current;

    if (!priceSeries || points.length === 0 || !liveQuote || mode === "yesterday") {
      return;
    }

    const last = points[points.length - 1];

    if (
      latestQuoteDate &&
      last.date !== latestQuoteDate &&
      mode !== "minute" &&
      mode !== "today" &&
      mode !== "realtime"
    ) {
      return;
    }

    priceSeries.applyOptions({
      priceLineColor:
        liveQuote.percent >= 0 ? palettes[theme].up : palettes[theme].down,
    });
    priceSeries.update({
      time: last.chartTime as Time,
      value: liveQuote.now,
    });
  }, [liveQuote, points, theme, mode, latestQuoteDate]);

  useEffect(() => {
    const markerSeries = markerSeriesRef.current;
    if (!markerSeries) {
      return;
    }

    const byDate = new Map<string, ChartPoint[]>();
    for (const point of points) {
      const list = byDate.get(point.date);
      if (list) {
        list.push(point);
      } else {
        byDate.set(point.date, [point]);
      }
    }

    const markers = tradeMarkers.flatMap((marker) => {
      if (!Number.isFinite(marker.price) || marker.price <= 0) {
        return [];
      }
      const list = byDate.get(marker.date);
      if (!list || list.length === 0) {
        return [];
      }

      let chosen = list[list.length - 1];
      if (marker.timestamp && Number.isFinite(marker.timestamp)) {
        let bestDiff = Number.POSITIVE_INFINITY;
        for (const point of list) {
          const pointMs = point.time > 1e12 ? point.time : point.time * 1000;
          const diff = Math.abs(pointMs - marker.timestamp);
          if (diff < bestDiff) {
            bestDiff = diff;
            chosen = point;
          }
        }
      }

      const precision = marker.price < 10 ? 3 : 2;
      return [
        {
          time: chosen.chartTime as Time,
          ...lightweightMarkerStyle(marker.side),
          size: 1 as const,
          text: formatTradeMarkerText(marker, precision),
        },
      ];
    });

    const plugin = createSeriesMarkers(markerSeries, markers);
    return () => {
      plugin.detach();
    };
  }, [tradeMarkers, points, theme, mode]);

  const baseline =
    points.at(-1)?.prevClose ?? prevClose ?? points.at(-1)?.price ?? null;
  const latestPoint = points.at(-1) ?? null;
  const active = hover ?? latestPoint;
  const activePrice =
    !hover && liveQuote && latestPoint && mode !== "yesterday"
      ? liveQuote.now
      : active?.price;
  const activeInfo = active ? labelInfo.get(active.chartTime) ?? null : null;
  const activeTimeText = activeInfo
    ? multiDayModes.includes(mode)
      ? `${activeInfo.monthDay} ${activeInfo.hhmm}`
      : mode === "realtime" && activeInfo.isLast
        ? activeInfo.hhmmss
        : activeInfo.hhmm
    : "--";
  const precision = (activePrice ?? 10) < 10 ? 3 : 2;
  const change =
    activePrice !== undefined && activePrice !== null && baseline
      ? activePrice - baseline
      : null;
  const changePercent =
    change !== null && baseline ? (change / baseline) * 100 : null;

  return (
    <div className="candle-wrap intraday-wrap">
      <div className="candle-legend">
        <div className="legend-row">
          <span className="legend-date">{modeTitles[mode]}</span>
          {active && activePrice !== undefined && activePrice !== null ? (
            <>
              <span>
                时间 <b>{activeTimeText}</b>
              </span>
              <span>
                价 <b>{activePrice.toFixed(precision)}</b>
              </span>
              <span>
                均价 <b style={{ color: palettes[theme].avg }}>
                  {active.avgPrice.toFixed(precision)}
                </b>
              </span>
              <span>
                涨跌{" "}
                <b
                  className={
                    change === null
                      ? "flat"
                      : change > 0
                        ? "up"
                        : change < 0
                          ? "down"
                          : "flat"
                  }
                >
                  {change !== null
                    ? `${change > 0 ? "+" : ""}${change.toFixed(precision)}`
                    : "--"}
                  {changePercent !== null
                    ? `（${changePercent > 0 ? "+" : ""}${changePercent.toFixed(2)}%）`
                    : ""}
                </b>
              </span>
              <span>
                量 <b>{formatVolume(active.volume)}</b>
              </span>
            </>
          ) : (
            <span className="legend-empty">{modeTitles[mode]}走势</span>
          )}
        </div>
      </div>

      <div className="chart-plot">
        <div className="chart-canvas" ref={containerRef} />

        {mode === "realtime" &&
          sessionSplit &&
          (sessionOverlay.lines.length > 0 ||
            sessionOverlay.segments.length > 0) && (
            <div className="intraday-session-overlay" aria-hidden="true">
              {sessionOverlay.segments.map((segment) => (
                <div
                  key={segment.key}
                  className={`intraday-session-segment${segment.kind === "break" ? " is-break" : ""}`}
                  style={{ left: segment.left, width: segment.width }}
                >
                  <span>{segment.label}</span>
                </div>
              ))}
              {sessionOverlay.lines.map((line) => (
                <div
                  key={line.key}
                  className="intraday-session-line"
                  style={{ left: line.x }}
                >
                  {line.label && (
                    <span className="intraday-session-tag">{line.label}</span>
                  )}
                </div>
              ))}
            </div>
          )}

        {loading && <div className="chart-overlay">分时加载中...</div>}

        {!loading && error && (
          <div className="chart-overlay error">{error}</div>
        )}

        {!loading && !error && points.length === 0 && (
          <div className="chart-overlay">
            {mode === "yesterday" ? "暂无昨日分时数据" : "暂无分时数据"}
          </div>
        )}
      </div>
    </div>
  );
}
