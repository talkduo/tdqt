import { useEffect, useState } from "react";

import {
  api,
  type AiSearchItem,
  type FundCurveMode,
  type Kline,
  type KlineAdjust,
} from "./api";
import { CandleChart, type MaPeriod } from "./CandleChart";
import { FundChart } from "./FundChart";
import { IntradayChart, type IntradayMode } from "./IntradayChart";

type Theme = "light" | "dark";
type KlinePeriod = "day" | "week" | "month";
type IntradayRange = "realtime" | "today" | "yesterday" | "5D" | "1W";
type RangeKey =
  | IntradayRange
  | "1M"
  | "3M"
  | "6M"
  | "1Y"
  | "3Y"
  | "5Y"
  | "ALL";

const intradayRangeKeys: IntradayRange[] = [
  "realtime",
  "today",
  "yesterday",
  "5D",
  "1W",
];

function isIntradayRange(value: RangeKey): value is IntradayRange {
  return intradayRangeKeys.includes(value as IntradayRange);
}

type Props = {
  item: AiSearchItem;
  items: AiSearchItem[];
  theme: Theme;
  sessionSplit?: boolean;
  showBreakData?: boolean;
  enabledMaPeriods?: readonly MaPeriod[];
  priceAdjust?: KlineAdjust;
  fundCurve?: FundCurveMode;
  onFundCurveChange?: (curve: FundCurveMode) => void;
  showFundStats?: boolean;
  showVolume?: boolean;
  leftCollapsed?: boolean;
  onExpandLeft?: () => void;
  onSelect: (item: AiSearchItem) => void;
  onClose: () => void;
};

const periodOptions: Array<{ value: KlinePeriod; label: string }> = [
  { value: "day", label: "日K" },
  { value: "week", label: "周K" },
  { value: "month", label: "月K" },
];

const rangeOptions: Array<{ value: RangeKey; label: string }> = [
  { value: "realtime", label: "实时" },
  { value: "today", label: "今天" },
  { value: "yesterday", label: "昨天" },
  { value: "5D", label: "近5天" },
  { value: "1W", label: "近一周" },
  { value: "1M", label: "近1月" },
  { value: "3M", label: "近3月" },
  { value: "6M", label: "近6月" },
  { value: "1Y", label: "近1年" },
  { value: "3Y", label: "近3年" },
  { value: "5Y", label: "近5年" },
  { value: "ALL", label: "全部" },
];

const fundRangeKeys: RangeKey[] = ["1M", "3M", "6M", "1Y", "3Y", "5Y", "ALL"];
const fundOnlyRangeKeys: RangeKey[] = ["3Y", "5Y"];

const rangeMonths: Record<Exclude<RangeKey, IntradayRange>, number> = {
  "1M": 1,
  "3M": 3,
  "6M": 6,
  "1Y": 12,
  "3Y": 36,
  "5Y": 60,
  "ALL": 600,
};

function toDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function quickRange(key: Exclude<RangeKey, IntradayRange>): {
  from: string;
  to: string;
} {
  const to = new Date();
  const from = new Date(to);
  const day = from.getDate();

  from.setDate(1);
  from.setMonth(from.getMonth() - rangeMonths[key]);

  const lastDay = new Date(
    from.getFullYear(),
    from.getMonth() + 1,
    0
  ).getDate();
  from.setDate(Math.min(day, lastDay));

  return { from: toDateInput(from), to: toDateInput(to) };
}

function formatPrice(value: number | null, isFund = false): string {
  if (value === null || !Number.isFinite(value)) {
    return "--";
  }

  return isFund ? value.toFixed(4) : value.toFixed(value < 10 ? 3 : 2);
}

function isFundItem(code: string): boolean {
  return code.startsWith("OF");
}

function displayAssetCode(code: string): string {
  return code.startsWith("OF") ? code.slice(2) : code;
}

function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "--";
  }

  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

export function SearchKlinePanel({
  item,
  items,
  theme,
  sessionSplit = true,
  showBreakData = true,
  enabledMaPeriods,
  priceAdjust = "none",
  fundCurve,
  onFundCurveChange,
  showFundStats = true,
  showVolume = true,
  leftCollapsed = false,
  onExpandLeft,
  onSelect,
  onClose,
}: Props) {
  const [period, setPeriod] = useState<KlinePeriod>("day");
  const [rangeKey, setRangeKey] = useState<RangeKey>("3M");
  const isFund = isFundItem(item.code);
  const effectiveRangeKey: RangeKey =
    isFund && !fundRangeKeys.includes(rangeKey)
      ? "3M"
      : !isFund && fundOnlyRangeKeys.includes(rangeKey)
        ? "3M"
        : rangeKey;
  const intradayMode = isIntradayRange(effectiveRangeKey)
    ? effectiveRangeKey
    : null;
  const [rows, setRows] = useState<Kline[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isFund && !fundRangeKeys.includes(rangeKey)) {
      setRangeKey("3M");
    } else if (!isFund && fundOnlyRangeKeys.includes(rangeKey)) {
      setRangeKey("3M");
    }
  }, [isFund, rangeKey]);

  useEffect(() => {
    if (isFund || intradayMode) {
      setRows([]);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setRows([]);
    setLoading(true);
    setError(null);

    api
      .klines(item.code, { period, adjust: priceAdjust, full: true })
      .then((result) => {
        if (cancelled) {
          return;
        }

        setRows(result.items ?? []);
        setLoading(false);
      })
      .catch((requestError) => {
        if (cancelled) {
          return;
        }

        setError(
          requestError instanceof Error ? requestError.message : "K线加载失败"
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [item.code, period, priceAdjust, intradayMode, isFund]);

  const index = items.findIndex((entry) => entry.code === item.code);
  const periodLabel =
    periodOptions.find((option) => option.value === period)?.label ?? "日K";
  const quick =
    isIntradayRange(effectiveRangeKey) || effectiveRangeKey === "ALL"
      ? null
      : quickRange(effectiveRangeKey);
  const direction =
    item.percent === null || !Number.isFinite(item.percent) || item.percent === 0
      ? "flat"
      : item.percent > 0
        ? "up"
        : "down";

  return (
    <div className="search-kline-panel" aria-label="K线详情">
      <div className="search-kline-head">
        <div className="search-kline-head-top">
          <div className="search-kline-title">
            <strong>{item.name || item.code}</strong>
            <span className="search-kline-code">
              {displayAssetCode(item.code)}
            </span>
            {isFund && <span className="search-fund-tag">基金</span>}
            <span className="search-kline-price">
              {formatPrice(item.price, isFund)}
            </span>
            <span className={`search-kline-percent ${direction}`}>
              {formatPercent(item.percent)}
            </span>
          </div>

          <div className="search-kline-nav">
            <button
              type="button"
              className="text-btn"
              disabled={index <= 0}
              onClick={() => {
                const previous = items[index - 1];
                if (previous) {
                  onSelect(previous);
                }
              }}
            >
              上一个
            </button>
            <span className="search-kline-count">
              {index >= 0 ? `${index + 1} / ${items.length}` : "--"}
            </span>
            <button
              type="button"
              className="text-btn"
              disabled={index < 0 || index >= items.length - 1}
              onClick={() => {
                const next = items[index + 1];
                if (next) {
                  onSelect(next);
                }
              }}
            >
              下一个
            </button>
          </div>

          <div className="search-kline-head-actions">
            {leftCollapsed && onExpandLeft && (
              <button type="button" className="text-btn" onClick={onExpandLeft}>
                展开左栏
              </button>
            )}
            <button type="button" className="text-btn" onClick={onClose}>
              关闭右栏
            </button>
          </div>
        </div>

        <div className="search-kline-controls">
          {!isFund && (
            <div className="segmented">
              {periodOptions.map((option) => (
                <button
                  type="button"
                  key={option.value}
                  className={period === option.value ? "active" : ""}
                  onClick={() => setPeriod(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          <div className="segmented">
            {(isFund
              ? rangeOptions.filter((option) =>
                  fundRangeKeys.includes(option.value)
                )
              : rangeOptions.filter(
                  (option) => !fundOnlyRangeKeys.includes(option.value)
                )
            ).map((option) => (
              <button
                type="button"
                key={option.value}
                className={effectiveRangeKey === option.value ? "active" : ""}
                onClick={() => setRangeKey(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="search-kline-body">
        {isFund ? (
          <FundChart
            code={item.code}
            from={quick?.from ?? null}
            to={quick?.to ?? null}
            theme={theme}
            curve={fundCurve}
            onCurveChange={onFundCurveChange}
            showStats={showFundStats}
          />
        ) : intradayMode ? (
          <IntradayChart
            code={item.code}
            mode={intradayMode as IntradayMode}
            theme={theme}
            liveQuote={null}
            sessionSplit={sessionSplit}
            showBreakData={showBreakData}
          />
        ) : (
          <CandleChart
            data={rows}
            loading={loading}
            error={error}
            periodLabel={periodLabel}
            theme={theme}
            viewKey={`search|${item.code}|${period}|${priceAdjust}|${rangeKey}`}
            liveQuote={null}
            rangeStart={quick?.from ?? null}
            rangeEnd={quick?.to ?? null}
            realtime={false}
            enabledMaPeriods={enabledMaPeriods}
            showVolume={showVolume}
          />
        )}
      </div>
    </div>
  );
}
