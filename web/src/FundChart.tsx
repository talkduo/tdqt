import { useEffect, useMemo, useRef, useState } from "react";
import {
  ColorType,
  CrosshairMode,
  createChart,
  LineSeries,
  LineStyle,
  TickMarkType,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
} from "lightweight-charts";

import { api, type FundCurveMode, type FundNavPoint } from "./api";
import { formatAxisTime, formatCrosshairTime } from "./chartTime";

type Theme = "light" | "dark";

type Props = {
  code: string;
  from: string | null;
  to: string | null;
  theme: Theme;
  curve?: FundCurveMode;
  onCurveChange?: (curve: FundCurveMode) => void;
  showStats?: boolean;
};

type CurveKey = FundCurveMode;
type FundNavResponse = Awaited<ReturnType<typeof api.fundNav>>;

const NAV_HISTORY_CACHE_TTL = 60_000;
const navHistoryCache = new Map<
  string,
  { at: number; result: FundNavResponse }
>();

function pointValue(point: FundNavPoint, curve: CurveKey): number {
  if (
    curve === "accumulated" &&
    point.accumulatedNav !== null &&
    point.accumulatedNav !== undefined &&
    Number.isFinite(point.accumulatedNav)
  ) {
    return point.accumulatedNav;
  }

  return point.nav;
}

const palettes = {
  light: {
    background: "#ffffff",
    text: "#5f6368",
    grid: "#f0f0f0",
    border: "#e5e5e5",
    crosshair: "rgba(229, 57, 53, 0.65)",
    crosshairLabel: "#e53935",
    line: "#2563eb",
  },
  dark: {
    background: "#000000",
    text: "#a3a3a3",
    grid: "#141414",
    border: "#262626",
    crosshair: "rgba(239, 83, 80, 0.65)",
    crosshairLabel: "#ef5350",
    line: "#60a5fa",
  },
} as const;

function formatNav(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  return value.toFixed(4);
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function toneClass(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "flat";
  }

  return value > 0 ? "up" : value < 0 ? "down" : "flat";
}

export function FundChart({
  code,
  from,
  to,
  theme,
  curve: curveProp,
  onCurveChange,
  showStats = true,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const lineRef = useRef<ISeriesApi<"Line"> | null>(null);
  const pointsRef = useRef<FundNavPoint[]>([]);
  const valueAtRef = useRef<(point: FundNavPoint) => number>(
    (point) => point.nav
  );
  const [items, setItems] = useState<FundNavPoint[]>([]);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"nav" | "money" | "empty">("nav");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [localCurve, setLocalCurve] = useState<CurveKey>("accumulated");
  const curve = curveProp ?? localCurve;
  const setCurve = (next: CurveKey) => {
    if (onCurveChange) {
      onCurveChange(next);
    } else {
      setLocalCurve(next);
    }
  };

  useEffect(() => {
    if (curveProp === undefined) {
      setLocalCurve("accumulated");
    }
  }, [code, curveProp]);

  const hasAccumulated = useMemo(
    () =>
      items.some(
        (point) =>
          point.accumulatedNav !== null &&
          point.accumulatedNav !== undefined &&
          Number.isFinite(point.accumulatedNav)
      ),
    [items]
  );
  const effectiveCurve: CurveKey =
    curve === "accumulated" && hasAccumulated ? "accumulated" : "nav";

  const rangeStats = useMemo(() => {
    if (items.length < 2) {
      return null;
    }

    const values = items
      .map((point) => pointValue(point, effectiveCurve))
      .filter((value) => Number.isFinite(value));

    if (values.length < 2) {
      return null;
    }

    const first = values[0];
    const last = values[values.length - 1];
    const rangeReturn = first > 0 ? (last / first - 1) * 100 : null;
    let peak = values[0];
    let maxDrawdown = 0;
    let currentDrawdown = 0;
    let drawdownPeak = values[0];

    for (const value of values) {
      if (value > peak) {
        peak = value;
      }

      const drawdown = peak > 0 ? (value / peak - 1) * 100 : 0;

      if (drawdown < maxDrawdown) {
        maxDrawdown = drawdown;
        drawdownPeak = peak;
      }

      currentDrawdown = drawdown;
    }

    const noDrawdown = maxDrawdown > -0.0001;
    const recovered = noDrawdown || last >= drawdownPeak;
    const recoveryGap =
      drawdownPeak > 0 ? (last / drawdownPeak - 1) * 100 : 0;

    return {
      rangeReturn,
      maxDrawdown,
      currentDrawdown,
      recovered,
      recoveryGap,
      noDrawdown,
    };
  }, [items, effectiveCurve]);

  useEffect(() => {
    let cancelled = false;
    const cacheKey = `${code}|${from ?? ""}|${to ?? ""}`;
    const cached = navHistoryCache.get(cacheKey);

    if (cached && Date.now() - cached.at < NAV_HISTORY_CACHE_TTL) {
      setItems(cached.result.items);
      setName(cached.result.name);
      setKind(cached.result.kind ?? "nav");
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    api
      .fundNav(code, { from: from ?? undefined, to: to ?? undefined })
      .then((result) => {
        if (cancelled) {
          return;
        }

        navHistoryCache.set(cacheKey, { at: Date.now(), result });
        setItems(result.items);
        setName(result.name);
        setKind(result.kind ?? "nav");
      })
      .catch((fetchError) => {
        if (cancelled) {
          return;
        }

        setItems([]);
        setError(
          fetchError instanceof Error ? fetchError.message : "基金净值加载失败"
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code, from, to]);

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
        fontFamily:
          '"Noto Sans SC", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif',
        fontSize: 11,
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
          style: LineStyle.Solid,
          labelBackgroundColor: palette.crosshairLabel,
        },
        horzLine: {
          color: palette.crosshair,
          width: 1,
          style: LineStyle.Solid,
          labelBackgroundColor: palette.crosshairLabel,
        },
      },
      rightPriceScale: {
        borderColor: palette.border,
        scaleMargins: { top: 0.08, bottom: 0.08 },
      },
      timeScale: {
        borderColor: palette.border,
        rightOffset: 2,
        timeVisible: false,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) =>
          formatAxisTime(time, tickMarkType),
      },
      localization: {
        locale: "zh-CN",
        timeFormatter: (time: Time) => formatCrosshairTime(time),
        priceFormatter: (price: number) => price.toFixed(4),
      },
    });
    const series = chart.addSeries(LineSeries, {
      color: palette.line,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: true,
      priceFormat: { type: "price", precision: 4, minMove: 0.0001 },
    });

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param.time || typeof param.time !== "string") {
        setHoverIndex(null);
        return;
      }

      const target = param.time;
      const list = pointsRef.current;
      const index = list.findIndex((point) => point.date === target);
      setHoverIndex(index >= 0 ? index : null);
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);
    chartRef.current = chart;
    lineRef.current = series;

    // 鼠标悬浮只根据 X 轴吸附到最近净值点，纵向十字线固定在折线净值位置
    const handlePointerMove = (event: MouseEvent) => {
      const list = pointsRef.current;

      if (list.length === 0) {
        return;
      }

      const rect = container.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const timeScale = chart.timeScale();

      if (x < 0 || x > timeScale.width() || y < 0 || y > rect.height) {
        chart.clearCrosshairPosition();
        setHoverIndex(null);
        return;
      }

      const logical = timeScale.coordinateToLogical(x);

      if (logical === null) {
        chart.clearCrosshairPosition();
        setHoverIndex(null);
        return;
      }

      const index = Math.min(
        list.length - 1,
        Math.max(0, Math.round(logical))
      );
      const point = list[index];

      if (!point) {
        return;
      }

      setHoverIndex(index);
      chart.setCrosshairPosition(
        valueAtRef.current(point),
        point.date as Time,
        series
      );
    };

    const handlePointerLeave = () => {
      chart.clearCrosshairPosition();
      setHoverIndex(null);
    };

    container.addEventListener("mousemove", handlePointerMove);
    container.addEventListener("mouseleave", handlePointerLeave);

    const resizeObserver = new ResizeObserver(() => {
      chart.applyOptions({ width: container.clientWidth });
    });
    resizeObserver.observe(container);

    return () => {
      container.removeEventListener("mousemove", handlePointerMove);
      container.removeEventListener("mouseleave", handlePointerLeave);
      resizeObserver.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.remove();
      chartRef.current = null;
      lineRef.current = null;
    };
  }, [theme, code]);

  useEffect(() => {
    pointsRef.current = items;
    valueAtRef.current = (point) => pointValue(point, effectiveCurve);
    const series = lineRef.current;
    const chart = chartRef.current;

    if (!series || !chart) {
      return;
    }

    series.setData(
      items.map((point) => ({
        time: point.date as Time,
        value: pointValue(point, effectiveCurve),
      }))
    );
    chart.timeScale().fitContent();
    setHoverIndex(null);
  }, [items, effectiveCurve, theme]);

  const activeIndex =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < items.length
      ? hoverIndex
      : items.length - 1;
  const active = activeIndex >= 0 ? items[activeIndex] : null;
  const previous = activeIndex > 0 ? items[activeIndex - 1] : null;
  const computedChange =
    active && previous && previous.nav !== 0
      ? ((active.nav / previous.nav - 1) * 100)
      : null;
  const changePercent =
    active?.changePercent !== null && active?.changePercent !== undefined
      ? active.changePercent
      : computedChange;

  return (
    <div className="candle-wrap intraday-wrap">
      <div className="candle-legend">
        <div className="legend-row fund-nav-legend">
          <span className="legend-date">
            {effectiveCurve === "accumulated"
              ? "累计净值走势"
              : curve === "accumulated" && !hasAccumulated && items.length > 0
                ? "单位净值走势（暂无累计净值）"
                : "单位净值走势"}
          </span>
          <div
            className="segmented fund-curve-switch"
            role="group"
            aria-label="净值曲线"
          >
            <button
              type="button"
              className={curve === "nav" ? "active" : undefined}
              onClick={() => setCurve("nav")}
            >
              单位净值
            </button>
            <button
              type="button"
              className={curve === "accumulated" ? "active" : undefined}
              title={
                hasAccumulated
                  ? "累计净值走势"
                  : "暂无累计净值数据，当前按单位净值展示"
              }
              onClick={() => setCurve("accumulated")}
            >
              累计净值
            </button>
          </div>
          {active ? (
            <>
              <span>
                日期 <b>{active.date}</b>
              </span>
              <span>
                单位净值 <b>{formatNav(active.nav)}</b>
              </span>
              <span>
                日涨跌{" "}
                <b className={toneClass(changePercent)}>
                  {formatPercent(changePercent)}
                </b>
              </span>
              {active.accumulatedNav !== null && (
                <span>
                  累计净值 <b>{formatNav(active.accumulatedNav)}</b>
                </span>
              )}
              {name && <span className="legend-muted">{name}</span>}
            </>
          ) : (
            <span className="legend-empty">基金净值走势</span>
          )}
        </div>
        {rangeStats && showStats && !loading && !error && (
          <div className="legend-row fund-nav-stats">
            <span>
              区间涨幅{" "}
              <b className={toneClass(rangeStats.rangeReturn)}>
                {formatPercent(rangeStats.rangeReturn)}
              </b>
            </span>
            <span title="所选时间区间内从高点到低点的最大回撤">
              区间最大回撤{" "}
              <b className="down">{formatPercent(rangeStats.maxDrawdown)}</b>
            </span>
            <span title="最新值相对区间内最高点的回撤">
              当前回撤{" "}
              <b className={rangeStats.currentDrawdown < 0 ? "down" : undefined}>
                {formatPercent(rangeStats.currentDrawdown)}
              </b>
            </span>
            <span title="回撤修复状态：最新值是否回到区间最大回撤前的高点">
              回撤修复{" "}
              <b
                className={
                  rangeStats.noDrawdown
                    ? undefined
                    : rangeStats.recovered
                      ? "up"
                      : "down"
                }
              >
                {rangeStats.noDrawdown
                  ? "无回撤"
                  : rangeStats.recovered
                    ? "已修复"
                    : `未修复（距前高 ${formatPercent(rangeStats.recoveryGap)}）`}
              </b>
            </span>
          </div>
        )}
      </div>

      <div className="chart-plot">
        <div className="chart-canvas" ref={containerRef} />

        {loading && <div className="chart-overlay">净值加载中...</div>}

        {!loading && error && (
          <div className="chart-overlay error">{error}</div>
        )}

        {!loading && !error && items.length === 0 && (
          <div className="chart-overlay">
            {kind === "money"
              ? "货币基金无单位净值走势（单位净值恒为 1.0000，可查看 7 日年化与万份收益）"
              : "暂无净值数据"}
          </div>
        )}
      </div>
    </div>
  );
}
