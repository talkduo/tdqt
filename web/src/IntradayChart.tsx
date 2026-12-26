import { useEffect, useMemo, useRef, useState } from "react";
import {
  ColorType,
  CrosshairMode,
  createChart,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type LineData,
  type MouseEventParams,
  type Time,
} from "lightweight-charts";

import { api, type IntradayPoint, type Quote } from "./api";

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

function buildChartPoints(items: IntradayPoint[]): ChartPoint[] {
  if (items.length === 0) {
    return [];
  }

  const start = items[0].time;

  return items.map((item, index) => ({
    ...item,
    chartTime: start + index * 60,
  }));
}

export function IntradayChart({ code, mode, theme, liveQuote }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const priceRef = useRef<ISeriesApi<"Line"> | null>(null);
  const avgRef = useRef<ISeriesApi<"Line"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const baseLineRef = useRef<IPriceLine | null>(null);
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
  const fetchDays: 1 | 5 = mode === "minute" ? 1 : 5;
  const viewKey = `${code}|${mode}`;

  const items = useMemo(
    () => filterItemsForMode(rawItems, mode),
    [rawItems, mode]
  );
  const points = useMemo(() => buildChartPoints(items), [items]);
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

  const quoteTimestamp = liveQuote?.timestamp ?? "";
  const quoteMatch = quoteTimestamp.match(
    /(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2}):(\d{2})/
  );
  const latestQuoteDate = quoteMatch ? quoteMatch[1] : "";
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
        rightOffset: 2,
        lockVisibleTimeRangeOnResize: true,
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: Time) => {
          const key = typeof time === "number" ? time : Number(time);
          const currentMode = modeRef.current;
          let info = labelInfoRef.current.get(key);

          if (!info) {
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

          if (!info && currentPoints.length > 0) {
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
      priceLineVisible: true,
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
    viewKeyRef.current = "";
    chartRef.current = chart;
    priceRef.current = priceSeries;
    avgRef.current = avgSeries;
    volumeRef.current = volumeSeries;
    baseLineRef.current = null;
    viewKeyRef.current = "";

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

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.remove();
      chartRef.current = null;
      priceRef.current = null;
      avgRef.current = null;
      volumeRef.current = null;
      baseLineRef.current = null;
    };
  }, [theme, mode]);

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

    const priceData: LineData<Time>[] = points.map((point) => ({
      time: point.chartTime as Time,
      value: point.price,
    }));
    const avgData: LineData<Time>[] = points.map((point) => ({
      time: point.chartTime as Time,
      value: point.avgPrice,
    }));
    const volumeData: HistogramData<Time>[] = points.map((point, index) => {
      const reference =
        point.prevClose ??
        (index > 0 ? points[index - 1].price : point.price);
      return {
        time: point.chartTime as Time,
        value: point.volume,
        color:
          point.price >= reference ? palette.volumeUp : palette.volumeDown,
      };
    });

    if (points.length > 0) {
      const lastPrice = points[points.length - 1].price;
      const precision = lastPrice < 10 ? 3 : 2;
      const priceFormat = {
        type: "price" as const,
        precision,
        minMove: precision === 3 ? 0.001 : 0.01,
      };
      priceSeries.applyOptions({
        priceFormat,
        priceLineColor: palette.price,
      });
      avgSeries.applyOptions({ priceFormat });
    }

    priceSeries.setData(priceData);
    avgSeries.setData(avgData);
    volumeSeries.setData(volumeData);

    if (baseLineRef.current) {
      priceSeries.removePriceLine(baseLineRef.current);
      baseLineRef.current = null;
    }

    if (prevClose !== null && prevClose > 0) {
      baseLineRef.current = priceSeries.createPriceLine({
        price: prevClose,
        color: palette.baseline,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "昨收",
      });
    }

    if (viewKeyRef.current !== viewKey) {
      if (points.length > 0) {
        viewKeyRef.current = viewKey;
        chart.timeScale().fitContent();
      }
    } else if (previousRange) {
      chart.timeScale().setVisibleLogicalRange(previousRange);
    }

    setHover(null);
  }, [points, theme, viewKey, prevClose]);

  useEffect(() => {
    const priceSeries = priceRef.current;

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
