import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent as ReactMouseEvent } from "react";

import {
  api,
  type AlertDirection,
  type AlertRule,
  type FundCurveMode,
  type FundSearchItem,
  type StockSearchItem,
  type Kline,
  type KlineAdjust,
  type OrderBookMode,
  type Quote,
  type QuotesStreamPayload,
  type WatchItem,
} from "./api";
import {
  CandleChart,
  DEFAULT_MA_PERIODS,
  MAX_MA_OVERLAY,
  MAX_MA_PERIOD,
  MA_PERIODS,
  MIN_MA_PERIOD,
  type MaPeriod,
} from "./CandleChart";
import { ChartChat } from "./ChartChat";
import { FundChart } from "./FundChart";
import { IntradayChart } from "./IntradayChart";
import { ORDER_BOOK_CONFIG, OrderBook } from "./OrderBook";
import { SearchPage } from "./SearchPage";
import { SettingsPage } from "./SettingsPage";
import { TradingPage } from "./TradingPage";
import { TradingPanel } from "./TradingPanel";
import type { TradeChartMarker, TradeMarket, TradingMode } from "./trading/types";

type Period = "minute" | "five_day" | "day" | "week" | "month";
type KlinePeriod = Exclude<Period, "minute" | "five_day">;
type IntradayRange = "realtime" | "today" | "yesterday" | "5D" | "1W";
type RangeKey =
  | IntradayRange
  | "1M"
  | "3M"
  | "6M"
  | "1Y"
  | "3Y"
  | "5Y"
  | "ALL"
  | "custom";
type Theme = "light" | "dark";
type StreamState = "connecting" | "live" | "reconnecting";
type View = "market" | "trading" | "search" | "settings";
type ViewScope = "all" | "stock" | "exchangeFund" | "offExchangeFund";

const periodOptions: Array<{ value: Period; label: string }> = [
  { value: "minute", label: "分时" },
  { value: "five_day", label: "五日" },
  { value: "day", label: "日K" },
  { value: "week", label: "周K" },
  { value: "month", label: "月K" },
];

const klinePeriods: KlinePeriod[] = ["day", "week", "month"];
const fundRangeKeys: RangeKey[] = ["1M", "3M", "6M", "1Y", "3Y", "5Y", "ALL"];
const fundOnlyRangeKeys: RangeKey[] = ["3Y", "5Y"];

function isFundCode(code: string): boolean {
  return code.startsWith("OF");
}

function displayAssetCode(code: string): string {
  return code.startsWith("OF") ? code.slice(2) : code;
}

function formatFundNav(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  return value.toFixed(4);
}

function isKlinePeriod(value: Period): value is KlinePeriod {
  return klinePeriods.includes(value as KlinePeriod);
}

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
  { value: "custom", label: "自定义" },
];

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

const rangeMonths: Record<Exclude<RangeKey, "custom" | IntradayRange>, number> = {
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

function quickRange(key: Exclude<RangeKey, "custom" | IntradayRange>): {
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

function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  return value.toFixed(value < 10 ? 3 : 2);
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  const percent = value * 100;
  return `${percent > 0 ? "+" : ""}${percent.toFixed(2)}%`;
}

function formatAmount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  const abs = Math.abs(value);

  if (abs >= 100000000) {
    return `${(value / 100000000).toFixed(2)}亿`;
  }

  if (abs >= 10000) {
    return `${(value / 10000).toFixed(2)}万`;
  }

  return value.toFixed(2);
}

function formatVolumeShares(
  value: number | null | undefined,
  isHK: boolean
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  if (isHK) {
    return `${formatAmount(value)}股`;
  }

  const lots = value / 100;

  if (lots >= 10000) {
    return `${(lots / 10000).toFixed(2)}万手`;
  }

  return `${Math.round(lots)}手`;
}

function formatMetric(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  return value.toFixed(digits);
}

type QuoteStat = {
  label: string;
  value: string;
  tone?: "up" | "down" | "flat";
};

function buildQuoteStats(
  quote: Quote | null,
  code: string
): QuoteStat[] {
  if (!quote) {
    return [];
  }

  if (isFundCode(code)) {
    if (quote.moneyFund) {
      return [
        {
          label: "7日年化",
          value:
            quote.sevenDayYield !== null && quote.sevenDayYield !== undefined
              ? `${quote.sevenDayYield.toFixed(3)}%`
              : "--",
        },
        {
          label: "万份收益",
          value:
            quote.tenThousandYield !== null &&
            quote.tenThousandYield !== undefined
              ? formatFundNav(quote.tenThousandYield)
              : "--",
        },
        { label: "单位净值", value: formatFundNav(quote.now) },
        {
          label: "净值日期",
          value: quote.navDate || quote.timestamp || "--",
        },
        { label: "基金类型", value: quote.fundType || "货币型" },
        { label: "数据来源", value: "AkShare 基金数据" },
      ];
    }

    return [
      { label: "单位净值", value: formatFundNav(quote.now) },
      {
        label: "日涨跌幅",
        value: formatPercent(quote.percent),
        tone: percentClass(quote.percent),
      },
      {
        label: "净值日期",
        value: quote.navDate || quote.timestamp || "--",
      },
      {
        label: "累计净值",
        value: formatFundNav(quote.accumulatedNav),
      },
      { label: "基金类型", value: quote.fundType || "--" },
      { label: "数据来源", value: "AkShare 基金数据" },
    ];
  }

  const isHK = code.startsWith("HK");
  const base = quote.yesterday;
  const toneOf = (value: number | null | undefined): QuoteStat["tone"] => {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      return "flat";
    }

    if (value > base) {
      return "up";
    }

    if (value < base) {
      return "down";
    }

    return "flat";
  };

  return [
    { label: "今开", value: formatPrice(quote.open), tone: toneOf(quote.open) },
    { label: "最高", value: formatPrice(quote.high), tone: toneOf(quote.high) },
    { label: "最低", value: formatPrice(quote.low), tone: toneOf(quote.low) },
    { label: "昨收", value: formatPrice(quote.yesterday) },
    {
      label: "涨跌额",
      value:
        quote.change === null || quote.change === undefined
          ? "--"
          : `${quote.change > 0 ? "+" : ""}${quote.change.toFixed(2)}`,
      tone: percentClass(quote.change),
    },
    {
      label: "换手",
      value:
        quote.turnover === null || quote.turnover === undefined
          ? "--"
          : `${quote.turnover.toFixed(2)}%`,
    },
    { label: "市盈", value: formatMetric(quote.pe) },
    { label: "均价", value: formatPrice(quote.avgPrice) },
    {
      label: "成交量",
      value: formatVolumeShares(quote.volume, isHK),
    },
    { label: "成交额", value: formatAmount(quote.amount) },
    {
      label: "市值",
      value:
        quote.marketCap === null || quote.marketCap === undefined
          ? "--"
          : `${quote.marketCap.toFixed(2)}亿`,
    },
    {
      label: "振幅",
      value:
        quote.amplitude === null || quote.amplitude === undefined
          ? "--"
          : `${quote.amplitude.toFixed(2)}%`,
    },
    { label: "市净率", value: formatMetric(quote.pb) },
    { label: "量比", value: formatMetric(quote.volumeRatio) },
    {
      label: "涨停",
      value: formatPrice(quote.limitUp),
      tone: "up",
    },
    {
      label: "跌停",
      value: formatPrice(quote.limitDown),
      tone: "down",
    },
  ];
}

function getInitialOrderBookMode(): OrderBookMode {
  try {
    const saved = window.localStorage.getItem("tdqt.orderBookMode");
    if (saved === "off" || saved === "l1" || saved === "l2" || saved === "queue") {
      return saved;
    }
    if (window.localStorage.getItem("tdqt.orderBook") === "0") {
      return "off";
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return "l1";
}

function getInitialPremiumThreshold(): number {
  try {
    const saved = Number(window.localStorage.getItem("tdqt.premiumThreshold"));
    if (Number.isFinite(saved) && saved >= 0 && saved <= 20) {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return 1;
}

function percentClass(value: number | null | undefined): "up" | "down" | "flat" {
  if (
    value === null ||
    value === undefined ||
    !Number.isFinite(value) ||
    value === 0
  ) {
    return "flat";
  }

  return value > 0 ? "up" : "down";
}

function formatClock(date: Date): string {
  return date.toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function toBeijingDate(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) {
    return "";
  }
  return new Date(date.getTime() + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function latestQuoteCacheTime(
  items: Array<{ quoteUpdatedAt?: string | null }>
): number | null {
  let latest: number | null = null;

  for (const item of items) {
    if (!item.quoteUpdatedAt) {
      continue;
    }

    const time = Date.parse(item.quoteUpdatedAt);

    if (Number.isFinite(time) && (latest === null || time > latest)) {
      latest = time;
    }
  }

  return latest;
}

function getInitialSelected(): string {
  try {
    return window.localStorage.getItem("tdqt.selected") || "";
  } catch {
    return "";
  }
}

function getInitialLeftWidth(): number {
  try {
    const saved = Number(window.localStorage.getItem("tdqt.leftWidth"));
    if (Number.isFinite(saved) && saved >= 200 && saved <= 560) {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return 300;
}

function getInitialRightPanelWidth(key: string): number {
  try {
    const saved = Number(window.localStorage.getItem(key));
    if (Number.isFinite(saved) && saved >= 260 && saved <= 720) {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return 360;
}

function getInitialLeftCollapsed(): boolean {
  try {
    return window.localStorage.getItem("tdqt.leftCollapsed") === "1";
  } catch {
    return false;
  }
}

function getInitialTheme(): Theme {
  try {
    const saved = window.localStorage.getItem("tdqt.theme");
    if (saved === "light" || saved === "dark") {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return "dark";
}

function getInitialTradeMode(): TradingMode {
  try {
    const saved = window.localStorage.getItem("tdqt.tradeMode");
    if (saved === "real" || saved === "sim") {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return "real";
}

function getInitialPriceAdjust(): KlineAdjust {
  try {
    const saved = window.localStorage.getItem("tdqt.adjust");
    if (saved === "none" || saved === "qfq" || saved === "hfq") {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return "none";
}

function getInitialFundCurve(): FundCurveMode {
  try {
    const saved = window.localStorage.getItem("tdqt.fundCurve");
    if (saved === "nav" || saved === "accumulated") {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return "accumulated";
}

function getInitialBoolean(key: string, fallback: boolean): boolean {
  try {
    const saved = window.localStorage.getItem(key);
    if (saved === "1") {
      return true;
    }
    if (saved === "0") {
      return false;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return fallback;
}

function getInitialMaPeriods(): MaPeriod[] {
  try {
    const saved = window.localStorage.getItem("tdqt.maPeriods");

    if (saved) {
      const parsed = JSON.parse(saved) as unknown;

      if (Array.isArray(parsed)) {
        const list = parsed.filter(
          (value): value is number =>
            typeof value === "number" &&
            Number.isInteger(value) &&
            value >= MIN_MA_PERIOD &&
            value <= MAX_MA_PERIOD
        );
        return [...new Set(list)].sort((a, b) => a - b).slice(0, MAX_MA_OVERLAY);
      }
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return [...DEFAULT_MA_PERIODS];
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [tradeMode, setTradeMode] = useState<TradingMode>(getInitialTradeMode);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [tradeCollapsed, setTradeCollapsed] = useState(false);
  const [tradeRevision, setTradeRevision] = useState(0);
  const [chartMarkers, setChartMarkers] = useState<TradeChartMarker[]>([]);
  const [enabledMaPeriods, setEnabledMaPeriods] = useState<MaPeriod[]>(
    getInitialMaPeriods
  );
  const [view, setView] = useState<View>("market");
  const [chartMenu, setChartMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [tradeWidth, setTradeWidth] = useState(() =>
    getInitialRightPanelWidth("tdqt.tradeWidth")
  );
  const [chatWidth, setChatWidth] = useState(() =>
    getInitialRightPanelWidth("tdqt.chatWidth")
  );
  const [items, setItems] = useState<WatchItem[]>([]);
  const [leftWidth, setLeftWidth] = useState(getInitialLeftWidth);
  const [leftCollapsed, setLeftCollapsed] = useState(getInitialLeftCollapsed);
  const [orderBookMode, setOrderBookMode] = useState<OrderBookMode>(
    getInitialOrderBookMode
  );
  const orderBookEnabled = orderBookMode !== "off";
  const [priceAdjust, setPriceAdjust] = useState<KlineAdjust>(
    getInitialPriceAdjust
  );
  const [fundCurve, setFundCurve] = useState<FundCurveMode>(
    getInitialFundCurve
  );
  const [showFundStats, setShowFundStats] = useState(() =>
    getInitialBoolean("tdqt.fundStats", true)
  );
  const [showExchangePremium, setShowExchangePremium] = useState(() =>
    getInitialBoolean("tdqt.exchangePremium", true)
  );
  const [premiumThreshold, setPremiumThreshold] = useState(
    getInitialPremiumThreshold
  );
  const [showVolume, setShowVolume] = useState(() =>
    getInitialBoolean("tdqt.showVolume", true)
  );
  const [customMaInput, setCustomMaInput] = useState("");
  const [customMaError, setCustomMaError] = useState<string | null>(null);
  const [fundSuggestions, setFundSuggestions] = useState<FundSearchItem[]>([]);
  const [stockSuggestions, setStockSuggestions] = useState<StockSearchItem[]>([]);
  const [sessionSplit, setSessionSplit] = useState(() =>
    getInitialBoolean("tdqt.sessionSplit", true)
  );
  const [showBreakData, setShowBreakData] = useState(() =>
    getInitialBoolean("tdqt.showBreakData", true)
  );
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuRef = useRef<HTMLDivElement | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [cacheUpdatedAt, setCacheUpdatedAt] = useState<number | null>(null);
  const [lastLiveAt, setLastLiveAt] = useState<number | null>(null);
  const [offlineStream, setOfflineStream] = useState(false);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [networkOnline, setNetworkOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine
  );
  const [streamState, setStreamState] = useState<StreamState>("connecting");
  const [liveQuote, setLiveQuote] = useState<Quote | null>(null);
  const [klineCode, setKlineCode] = useState("");
  const [exchangeFundNav, setExchangeFundNav] = useState<{
    nav: number;
    date: string;
  } | null>(null);

  const [addCode, setAddCode] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const [selectedCode, setSelectedCode] = useState(getInitialSelected);
  const [removingCode, setRemovingCode] = useState<string | null>(null);

  const [period, setPeriod] = useState<Period>("day");
  const [rangeKey, setRangeKey] = useState<RangeKey>("3M");
  const [customFrom, setCustomFrom] = useState(() => quickRange("3M").from);
  const [customTo, setCustomTo] = useState(() => quickRange("3M").to);
  const [customApplied, setCustomApplied] = useState(() => quickRange("3M"));

  const [klines, setKlines] = useState<Kline[]>([]);
  const [klinesLoading, setKlinesLoading] = useState(false);
  const [klinesError, setKlinesError] = useState<string | null>(null);

  const [alerts, setAlerts] = useState<AlertRule[]>([]);
  const [mailConfigured, setMailConfigured] = useState(false);
  const [alertDirection, setAlertDirection] = useState<AlertDirection>("above");
  const [alertThreshold, setAlertThreshold] = useState("");
  const [alertError, setAlertError] = useState<string | null>(null);
  const [alertSaving, setAlertSaving] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;

    try {
      window.localStorage.setItem("tdqt.theme", theme);
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [theme]);

  useEffect(() => {
    try {
      window.localStorage.setItem("tdqt.tradeMode", tradeMode);
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [tradeMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        "tdqt.maPeriods",
        JSON.stringify(enabledMaPeriods)
      );
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [enabledMaPeriods]);

  useEffect(() => {
    try {
      window.localStorage.setItem("tdqt.leftWidth", String(leftWidth));
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [leftWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem("tdqt.tradeWidth", String(tradeWidth));
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [tradeWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem("tdqt.chatWidth", String(chatWidth));
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [chatWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        "tdqt.leftCollapsed",
        leftCollapsed ? "1" : "0"
      );
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [leftCollapsed]);

  useEffect(() => {
    try {
      window.localStorage.setItem("tdqt.orderBookMode", orderBookMode);
      window.localStorage.setItem(
        "tdqt.sessionSplit",
        sessionSplit ? "1" : "0"
      );
      window.localStorage.setItem(
        "tdqt.showBreakData",
        showBreakData ? "1" : "0"
      );
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [orderBookMode, sessionSplit, showBreakData]);

  useEffect(() => {
    try {
      window.localStorage.setItem("tdqt.adjust", priceAdjust);
      window.localStorage.setItem("tdqt.fundCurve", fundCurve);
      window.localStorage.setItem("tdqt.fundStats", showFundStats ? "1" : "0");
      window.localStorage.setItem(
        "tdqt.exchangePremium",
        showExchangePremium ? "1" : "0"
      );
      window.localStorage.setItem(
        "tdqt.premiumThreshold",
        String(premiumThreshold)
      );
      window.localStorage.setItem("tdqt.showVolume", showVolume ? "1" : "0");
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [
    priceAdjust,
    fundCurve,
    showFundStats,
    showExchangePremium,
    premiumThreshold,
    showVolume,
  ]);

  const loadWatchlist = useCallback(async (silent = false) => {
    if (!silent) {
      setListLoading(true);
    }

    try {
      const response = await api.listWatchlist();
      setItems(response.items);
      const cacheTime = latestQuoteCacheTime(response.items);
      if (cacheTime !== null) {
        setCacheUpdatedAt((previous) =>
          previous === null ? cacheTime : Math.max(previous, cacheTime)
        );
      }
      setListError(null);
      setSelectedCode((previous) => {
        if (previous && response.items.some((item) => item.code === previous)) {
          return previous;
        }

        return response.items[0]?.code ?? "";
      });
    } catch (error) {
      setListError(error instanceof Error ? error.message : "加载自选列表失败");
    } finally {
      if (!silent) {
        setListLoading(false);
      }
    }
  }, []);

  const loadAlertState = useCallback(async () => {
    try {
      const [alertResult, mailResult] = await Promise.all([
        api.listAlerts(),
        api.getMailSettings(),
      ]);
      setAlerts(alertResult.items);
      setMailConfigured(mailResult.configured);
    } catch {
      // 提醒状态加载失败不影响行情展示
    }
  }, []);

  useEffect(() => {
    void loadWatchlist();
    void loadAlertState();
  }, [loadWatchlist, loadAlertState]);

  useEffect(() => {
    if (view === "market") {
      void loadAlertState();
    }
  }, [view, loadAlertState]);

  useEffect(() => {
    if (!chartMenu) {
      return;
    }

    const closeMenu = () => setChartMenu(null);
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setChartMenu(null);
      }
    };
    window.addEventListener("mousedown", closeMenu);
    window.addEventListener("keydown", handleKey);

    return () => {
      window.removeEventListener("mousedown", closeMenu);
      window.removeEventListener("keydown", handleKey);
    };
  }, [chartMenu]);

  const selectedCodeRef = useRef(selectedCode);
  selectedCodeRef.current = selectedCode;
  const itemsRef = useRef<WatchItem[]>([]);
  itemsRef.current = items;

  const sortedEnabledMaPeriods = useMemo(
    () =>
      [...new Set(enabledMaPeriods)]
        .filter(
          (period) =>
            Number.isInteger(period) &&
            period >= MIN_MA_PERIOD &&
            period <= MAX_MA_PERIOD
        )
        .sort((a, b) => a - b)
        .slice(0, MAX_MA_OVERLAY),
    [enabledMaPeriods]
  );

  function toggleMaPeriod(period: MaPeriod, checked: boolean) {
    setEnabledMaPeriods((previous) => {
      if (checked) {
        if (
          previous.includes(period) ||
          previous.length >= MAX_MA_OVERLAY
        ) {
          return previous;
        }

        return [...previous, period].sort((a, b) => a - b);
      }

      return previous.filter((value) => value !== period);
    });
  }

  function handleAddCustomMa() {
    const value = Number(customMaInput);

    if (
      !Number.isInteger(value) ||
      value < MIN_MA_PERIOD ||
      value > MAX_MA_PERIOD
    ) {
      setCustomMaError(
        `请输入 ${MIN_MA_PERIOD}–${MAX_MA_PERIOD} 的整数周期`
      );
      return;
    }

    if (sortedEnabledMaPeriods.includes(value)) {
      setCustomMaError(`MA${value} 已显示`);
      return;
    }

    if (sortedEnabledMaPeriods.length >= MAX_MA_OVERLAY) {
      setCustomMaError(`最多叠加 ${MAX_MA_OVERLAY} 条均线`);
      return;
    }

    setEnabledMaPeriods((previous) =>
      [...new Set([...previous, value])].sort((a, b) => a - b)
    );
    setCustomMaInput("");
    setCustomMaError(null);
  }

  const selectedItem = items.find((item) => item.code === selectedCode) ?? null;
  const isFundSelected =
    selectedItem?.market === "OF" ||
    isFundCode(selectedItem?.code ?? "");
  const selectedIsExchangeFund =
    Boolean(selectedItem) &&
    selectedItem?.assetType === "fund" &&
    !isFundSelected &&
    !isFundCode(selectedItem?.code ?? "");
  // 场外基金按基金类型自动使用净值视图，场内基金与股票使用行情视图
  const isOffExchangeView = isFundSelected;
  const tradeMarket: TradeMarket = isOffExchangeView ? "fund" : "stock";
  const fundChartCode = selectedItem
    ? selectedItem.code.replace(/^(OF|SH|SZ)/, "")
    : "";

  const quoteIopv = selectedItem?.quote?.iopv;
  const quoteLatestNav = selectedItem?.quote?.latestNav;

  // 按当前交易模式读取对应账户的成交记录（模拟 / 真实数据隔离），
  // 在图表上标记买入/卖出位置；真实模式来自截图识别导入的买入订单。
  useEffect(() => {
    if (!selectedCode) {
      setChartMarkers([]);
      return;
    }

    let cancelled = false;
    const market: TradeMarket = isFundCode(selectedCode) ? "fund" : "stock";

    api
      .listTradeOrders(market, tradeMode)
      .then(({ orders }) => {
        if (cancelled) {
          return;
        }
        const markers: TradeChartMarker[] = orders
          .filter(
            (order) =>
              order.code === selectedCode &&
              order.status === "filled" &&
              order.price !== null &&
              order.price !== undefined &&
              Number.isFinite(order.price) &&
              order.price > 0
          )
          .map((order) => ({
            code: selectedCode,
            side: order.side,
            price: order.price as number,
            date:
              market === "fund"
                ? order.confirmDate || toBeijingDate(order.updatedAt)
                : toBeijingDate(order.createdAt),
            timestamp: Date.parse(order.createdAt) || undefined,
            placeTime: order.createdAt,
            confirmTime:
              market === "fund"
                ? order.confirmDate || order.updatedAt
                : order.confirmDate,
          }))
          .filter((marker) => Boolean(marker.date));
        setChartMarkers(markers);
      })
      .catch(() => {
        if (!cancelled) {
          setChartMarkers([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [tradeMode, selectedCode, view, tradeRevision]);

  useEffect(() => {
    if (
      !selectedCode ||
      !selectedIsExchangeFund ||
      quoteIopv ||
      quoteLatestNav
    ) {
      setExchangeFundNav(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) {
        return;
      }

      const to = new Date();
      const from = new Date(to);
      from.setDate(from.getDate() - 10);
      const code = selectedCode.replace(/^(SH|SZ)/, "");

      api
        .fundNav(code, { from: toDateInput(from), to: toDateInput(to) })
        .then((history) => {
          if (cancelled) {
            return;
          }

          const last = history.items[history.items.length - 1];

          if (last && Number.isFinite(last.nav)) {
            setExchangeFundNav({ nav: last.nav, date: last.date });
          }
        })
        .catch(() => {
          if (!cancelled) {
            setExchangeFundNav(null);
          }
        });
    }, 1200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    selectedCode,
    selectedIsExchangeFund,
    quoteIopv,
    quoteLatestNav,
  ]);

  const applyRealtimeQuotes = useCallback((payload: QuotesStreamPayload) => {
    const updateMap = new Map(payload.items.map((item) => [item.code, item]));
    const payloadCacheTime = latestQuoteCacheTime(payload.items);

    if (payloadCacheTime !== null) {
      setCacheUpdatedAt((previous) =>
        previous === null
          ? payloadCacheTime
          : Math.max(previous, payloadCacheTime)
      );
    }

    const hasFreshQuotes = payload.items.some((item) => Boolean(item.quote));

    if (payload.items.length === 0 || hasFreshQuotes) {
      setOfflineStream(false);
      setLastLiveAt(Date.now());
      setClockNow(Date.now());
    } else {
      // 本轮没有任何新报价，保留已有缓存行情并标记离线缓存
      setOfflineStream(true);
    }

    setItems((previous) =>
      previous.map((item) => {
        const update = updateMap.get(item.code);

        if (!update) {
          return item;
        }

        if (update.quote) {
          return {
            ...item,
            name: update.quote.name || item.name,
            quote: update.quote,
            quoteUpdatedAt: update.quoteUpdatedAt ?? item.quoteUpdatedAt,
            error: null,
          };
        }

        return {
          ...item,
          quoteUpdatedAt: update.quoteUpdatedAt ?? item.quoteUpdatedAt,
          error: update.error ?? item.error,
        };
      })
    );

    const code = selectedCodeRef.current;

    if (code) {
      const update = updateMap.get(code);

      if (update?.quote) {
        setLiveQuote(update.quote);
      }
    }
  }, []);

  useEffect(() => {
    let source: EventSource | null = null;
    let disposed = false;

    const closeSource = () => {
      if (source) {
        source.close();
        source = null;
      }
    };

    const connect = () => {
      if (disposed || document.visibilityState === "hidden") {
        return;
      }

      closeSource();
      setStreamState("connecting");

      const eventSource = new EventSource("/api/quotes/stream");
      source = eventSource;

      eventSource.onopen = () => {
        if (!disposed && source === eventSource) {
          setStreamState("live");
        }
      };

      eventSource.addEventListener("watchlist", () => {
        if (!disposed && source === eventSource) {
          void loadWatchlist(true);
        }
      });

      eventSource.addEventListener("quotes", (event) => {
        if (disposed) {
          return;
        }

        try {
          const payload = JSON.parse(
            (event as MessageEvent<string>).data
          ) as QuotesStreamPayload;
          const remoteCodes = payload.items.map((item) => item.code);
          const localCodes = new Set(itemsRef.current.map((item) => item.code));
          const changed =
            remoteCodes.length !== localCodes.size ||
            remoteCodes.some((code) => !localCodes.has(code));

          if (changed) {
            // 服务端自选列表变化（含其他客户端/接口修改）时自动同步列表
            void loadWatchlist(true);
          }

          applyRealtimeQuotes(payload);
        } catch {
          // 忽略格式异常的数据帧
        }
      });

      eventSource.onerror = () => {
        if (!disposed && source === eventSource) {
          setStreamState("reconnecting");
        }
      };
    };

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        closeSource();
        setStreamState("connecting");
      } else {
        connect();
      }
    };

    connect();
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      closeSource();
    };
  }, [applyRealtimeQuotes, loadWatchlist]);

  useEffect(() => {
    if (streamState === "live") {
      return;
    }

    const timer = window.setInterval(() => {
      void loadWatchlist(true);
    }, 15000);

    return () => window.clearInterval(timer);
  }, [streamState, loadWatchlist]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const handleOnline = () => setNetworkOnline(true);
    const handleOffline = () => setNetworkOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    setNetworkOnline(navigator.onLine);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!selectedCode) {
      return;
    }

    try {
      window.localStorage.setItem("tdqt.selected", selectedCode);
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [selectedCode]);

  useEffect(() => {
    setLiveQuote(null);
    setKlines([]);
    setKlineCode("");
    setKlinesError(null);
  }, [selectedCode]);

  const klinesRef = useRef<Kline[]>([]);
  const klineCacheRef = useRef<Map<string, Kline[]>>(new Map());

  useEffect(() => {
    klinesRef.current = klines;
  }, [klines]);

  useEffect(() => {
    if (!selectedCode || isOffExchangeView || !isKlinePeriod(period)) {
      setKlines([]);
      klinesRef.current = [];
      setKlinesLoading(false);
      setKlinesError(null);
      return;
    }

    const cacheKey = `${selectedCode}|${period}|${priceAdjust}`;
    const cachedRows = klineCacheRef.current.get(cacheKey);
    let cancelled = false;

    if (cachedRows) {
      klinesRef.current = cachedRows;
      setKlines(cachedRows);
      setKlineCode(selectedCode);
      setKlinesLoading(false);
    } else {
      setKlines([]);
      klinesRef.current = [];
      setKlineCode("");
      setKlinesLoading(true);
    }
    setKlinesError(null);

    // 首次加载该股票/周期的全部历史 K 线（后端 SQLite 本地缓存），再次切换直接复用前端缓存
    api
      .klines(selectedCode, { period, adjust: priceAdjust, full: true })
      .then((response) => {
        if (!cancelled) {
          klineCacheRef.current.set(cacheKey, response.items);
          klinesRef.current = response.items;
          setKlines(response.items);
          setKlineCode(selectedCode);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled && !cachedRows) {
          setKlines([]);
          setKlinesError(error instanceof Error ? error.message : "K线加载失败");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setKlinesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedCode, period, priceAdjust, isOffExchangeView]);

  useEffect(() => {
    if (!selectedCode || isOffExchangeView || !isKlinePeriod(period)) {
      return;
    }

    let cancelled = false;

    const syncLatest = () => {
      if (cancelled || document.visibilityState === "hidden") {
        return;
      }

      const rows = klinesRef.current;

      if (rows.length === 0) {
        return;
      }

      const lastDate = rows[rows.length - 1].date;
      const fromDate = new Date(`${lastDate}T00:00:00`);
      fromDate.setDate(fromDate.getDate() - 10);

      // 增量同步最近交易日，合并进本地全量历史，不触发全量重复请求
      api
        .klines(selectedCode, {
          period,
          adjust: priceAdjust,
          from: toDateInput(fromDate),
          to: toDateInput(new Date()),
        })
        .then((response) => {
          if (cancelled || response.items.length === 0) {
            return;
          }

          const mergedMap = new Map(
            klinesRef.current.map((row) => [row.date, row])
          );

          for (const row of response.items) {
            mergedMap.set(row.date, row);
          }

          const merged = [...mergedMap.values()].sort((left, right) =>
            left.date.localeCompare(right.date)
          );
          klinesRef.current = merged;
          klineCacheRef.current.set(
            `${selectedCode}|${period}|${priceAdjust}`,
            merged
          );
          setKlines(merged);
          setKlineCode(selectedCode);
        })
        .catch(() => {
          // 静默同步失败时保留当前图表数据
        });
    };

    const timer = window.setInterval(syncLatest, 15000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedCode, period, priceAdjust, isOffExchangeView]);

  function handleLeftResizeStart(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = leftWidth;

    const handleMove = (moveEvent: MouseEvent) => {
      const next = Math.min(
        560,
        Math.max(200, startWidth + moveEvent.clientX - startX)
      );
      setLeftWidth(next);
    };

    const handleUp = () => {
      document.removeEventListener("mousemove", handleMove);
      document.removeEventListener("mouseup", handleUp);
      document.body.classList.remove("resizing");
    };

    document.body.classList.add("resizing");
    document.addEventListener("mousemove", handleMove);
    document.addEventListener("mouseup", handleUp);
  }

  function handleRightPanelResizeStart(
    event: ReactMouseEvent<HTMLDivElement>,
    panel: "trade" | "chat"
  ) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = panel === "trade" ? tradeWidth : chatWidth;

    const handleMove = (moveEvent: MouseEvent) => {
      // 右侧面板的拖动手柄在其左边缘：向左拖变宽，向右拖变窄
      const next = Math.min(
        720,
        Math.max(260, startWidth - (moveEvent.clientX - startX))
      );
      if (panel === "trade") {
        setTradeWidth(Math.round(next));
      } else {
        setChatWidth(Math.round(next));
      }
    };

    const handleUp = () => {
      document.removeEventListener("mousemove", handleMove);
      document.removeEventListener("mouseup", handleUp);
      document.body.classList.remove("resizing");
    };

    document.body.classList.add("resizing");
    document.addEventListener("mousemove", handleMove);
    document.addEventListener("mouseup", handleUp);
  }

  function handleRightSplitResizeStart(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startTradeWidth = tradeWidth;
    const startChatWidth = chatWidth;
    const totalWidth = startTradeWidth + startChatWidth;
    const minWidth = 260;
    const maxWidth = 720;
    const minTrade = Math.max(minWidth, totalWidth - maxWidth);
    const maxTrade = Math.min(maxWidth, totalWidth - minWidth);

    const handleMove = (moveEvent: MouseEvent) => {
      const nextTrade = Math.min(
        maxTrade,
        Math.max(minTrade, startTradeWidth + moveEvent.clientX - startX)
      );
      setTradeWidth(Math.round(nextTrade));
      setChatWidth(Math.round(totalWidth - nextTrade));
    };

    const handleUp = () => {
      document.removeEventListener("mousemove", handleMove);
      document.removeEventListener("mouseup", handleUp);
      document.body.classList.remove("resizing");
    };

    document.body.classList.add("resizing");
    document.addEventListener("mousemove", handleMove);
    document.addEventListener("mouseup", handleUp);
  }

  async function addWatchByCode(
    rawCode: string,
    assetType?: "stock" | "fund"
  ) {
    if (adding) {
      return;
    }

    const code = rawCode.trim();

    if (!code) {
      setAddError("请输入股票或基金代码");
      return;
    }

    setAdding(true);
    setAddError(null);
    setFundSuggestions([]);
    setStockSuggestions([]);

    try {
      const response = await api.addWatch(code, assetType);
      setAddCode("");
      setItems((previous) => {
        if (previous.some((item) => item.code === response.item.code)) {
          return previous;
        }

        return [...previous, response.item];
      });
      setSelectedCode(response.item.code);
      void loadWatchlist(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : "添加自选失败";
      setAddError(message);

      if (message.includes("已在自选")) {
        // 前端列表过期时自动重新同步
        void loadWatchlist(true);
      }
    } finally {
      setAdding(false);
    }
  }

  function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void addWatchByCode(addCode);
  }

  useEffect(() => {
    const keyword = addCode.trim();

    if (!keyword) {
      setFundSuggestions([]);
      setStockSuggestions([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .searchFunds(keyword, 12)
        .then((response) => {
          if (!cancelled) {
            setFundSuggestions(response.items);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setFundSuggestions([]);
          }
        });

      api
        .searchStocks(keyword, 12)
        .then((response) => {
          if (!cancelled) {
            setStockSuggestions(response.items);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setStockSuggestions([]);
          }
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addCode]);

  async function handleRemove(item: WatchItem) {
    if (removingCode) {
      return;
    }

    const label = item.name ? `${item.name}（${item.code}）` : item.code;
    const confirmed = window.confirm(`确认将 ${label} 移出自选列表？`);

    if (!confirmed) {
      return;
    }

    setRemovingCode(item.code);
    setListError(null);

    try {
      await api.removeWatch(item.id);
      const remaining = items.filter((entry) => entry.id !== item.id);
      setItems(remaining);
      setSelectedCode((previous) =>
        previous === item.code ? remaining[0]?.code ?? "" : previous
      );
      void loadAlertState();
    } catch (error) {
      setListError(error instanceof Error ? error.message : "移出自选失败");
    } finally {
      setRemovingCode(null);
    }
  }

  function handleApplyCustom() {
    if (!customFrom || !customTo) {
      setKlinesError("请选择开始日期和结束日期");
      return;
    }

    if (customFrom > customTo) {
      setKlinesError("开始日期不能晚于结束日期");
      return;
    }

    setKlinesError(null);
    setCustomApplied({ from: customFrom, to: customTo });
  }

  async function handleAddAlert(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (alertSaving || !selectedCode) {
      return;
    }

    const threshold = Number(alertThreshold);

    if (!alertThreshold.trim() || !Number.isFinite(threshold) || threshold <= 0) {
      setAlertError("请输入大于 0 的提醒价格");
      return;
    }

    setAlertSaving(true);
    setAlertError(null);

    try {
      const result = await api.addAlert({
        code: selectedCode,
        direction: alertDirection,
        threshold,
      });
      setAlerts((previous) => [
        result.item,
        ...previous.filter((item) => item.id !== result.item.id),
      ]);
      setAlertThreshold("");
    } catch (error) {
      setAlertError(error instanceof Error ? error.message : "添加提醒失败");
    } finally {
      setAlertSaving(false);
    }
  }

  async function handleToggleAlert(rule: AlertRule) {
    setAlertError(null);

    try {
      const result = await api.updateAlert(rule.id, { enabled: !rule.enabled });
      setAlerts((previous) =>
        previous.map((item) => (item.id === rule.id ? result.item : item))
      );
    } catch (error) {
      setAlertError(error instanceof Error ? error.message : "更新提醒规则失败");
    }
  }

  async function handleRemoveAlert(rule: AlertRule) {
    const confirmed = window.confirm(
      `确认删除 ${rule.name}（${rule.code}）的提醒规则？`
    );

    if (!confirmed) {
      return;
    }

    setAlertError(null);

    try {
      await api.removeAlert(rule.id);
      setAlerts((previous) => previous.filter((item) => item.id !== rule.id));
    } catch (error) {
      setAlertError(error instanceof Error ? error.message : "删除提醒规则失败");
    }
  }

  useEffect(() => {
    if (!viewMenuOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (
        viewMenuRef.current &&
        !viewMenuRef.current.contains(event.target as Node)
      ) {
        setViewMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setViewMenuOpen(false);
      }
    };

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [viewMenuOpen]);

  const visibleRangeOptions = isOffExchangeView
    ? rangeOptions.filter((option) => fundRangeKeys.includes(option.value))
    : rangeOptions.filter((option) => !fundOnlyRangeKeys.includes(option.value));
  const periodLabel =
    periodOptions.find((option) => option.value === period)?.label ?? "";
  const currentRange =
    rangeKey === "custom"
      ? customApplied
      : isIntradayRange(rangeKey)
        ? quickRange("3M")
        : quickRange(rangeKey);
  const rangeStart =
    isIntradayRange(rangeKey) || rangeKey === "ALL" ? null : currentRange.from;
  const rangeEnd =
    isIntradayRange(rangeKey) || rangeKey === "ALL" ? null : currentRange.to;
  const viewKey = `${selectedCode}|${period}|${priceAdjust}|${rangeKey}|${currentRange.from}|${currentRange.to}`;
  useEffect(() => {
    if (isOffExchangeView && !fundRangeKeys.includes(rangeKey)) {
      setRangeKey("3M");
    } else if (!isOffExchangeView && fundOnlyRangeKeys.includes(rangeKey)) {
      setRangeKey("3M");
    }
  }, [isOffExchangeView, rangeKey]);

  const selectedAlerts = alerts.filter((rule) => rule.code === selectedCode);
  const alertCodes = new Set(
    alerts.filter((rule) => rule.enabled).map((rule) => rule.code)
  );
  const liveFresh =
    networkOnline &&
    streamState === "live" &&
    !offlineStream &&
    lastLiveAt !== null &&
    clockNow - lastLiveAt <= 10_000;
  // 显示请求成功拿到行情的时间，不使用行情数据自带的交易时间戳
  const requestTime = cacheUpdatedAt ?? lastLiveAt;
  const timeLabel =
    requestTime !== null
      ? formatClock(new Date(requestTime))
      : "--:--:--";
  const forceOffline =
    !networkOnline || streamState === "reconnecting" || offlineStream;
  const statusClass = liveFresh
    ? "updated-at is-live"
    : requestTime !== null || forceOffline
      ? "updated-at is-offline"
      : "updated-at";
  const statusText = liveFresh
    ? `实时行情 ${timeLabel}`
    : requestTime !== null || forceOffline
      ? `离线缓存 ${timeLabel}`
      : "正在连接实时行情";
  const statusTitle = liveFresh
    ? `实时行情正常，最近获取时间 ${timeLabel}`
    : requestTime !== null || forceOffline
      ? `无法获取新数据，显示最新缓存行情，最近获取时间 ${timeLabel}`
      : "尚未获取到实时行情";

  const selectedAssetScope: ViewScope = isFundSelected
    ? "offExchangeFund"
    : selectedIsExchangeFund
      ? "exchangeFund"
      : "stock";
  const selectedAssetScopeLabel =
    selectedAssetScope === "offExchangeFund"
      ? "场外基金"
      : selectedAssetScope === "exchangeFund"
        ? "场内基金"
        : "股票";

  function renderViewSettings(scope: ViewScope, idPrefix: string) {
    const showCommon = scope !== "offExchangeFund";
    const showStock = scope !== "offExchangeFund";
    const showExchangeFund = scope === "all" || scope === "exchangeFund";
    const showOffExchangeFund = scope === "all" || scope === "offExchangeFund";
    const stockSectionTitle = scope === "exchangeFund" ? "K线" : "股票";

    return (
      <>
        {showCommon && (
          <>
            <div className="view-menu-title">通用</div>
            <label className="view-menu-item" title="午休、收盘等非交易时段显示分隔线">
              <input
                type="checkbox"
                checked={sessionSplit}
                onChange={(event) => setSessionSplit(event.target.checked)}
              />
              <span>交易时段分隔线</span>
            </label>
            <div className="view-menu-hint">午休/收盘时段分隔显示</div>
            {sessionSplit && (
              <>
                <label className="view-menu-item view-menu-sub">
                  <input
                    type="checkbox"
                    checked={showBreakData}
                    onChange={(event) => setShowBreakData(event.target.checked)}
                  />
                  <span>显示休市时数据</span>
                </label>
                <div className="view-menu-hint">
                  休市区间连接走势，不新增行情快照
                </div>
              </>
            )}
            <div className="view-menu-field">
              <span className="view-menu-field-label">盘口</span>
              <div className="view-menu-options">
                <label className="view-menu-radio">
                  <input
                    type="radio"
                    name={`${idPrefix}-order-book-mode`}
                    checked={orderBookMode === "off"}
                    onChange={() => setOrderBookMode("off")}
                  />
                  <span>关闭</span>
                </label>
                {(["l1", "l2", "queue"] as const).map((mode) => (
                  <label key={mode} className="view-menu-radio">
                    <input
                      type="radio"
                      name={`${idPrefix}-order-book-mode`}
                      checked={orderBookMode === mode}
                      onChange={() => setOrderBookMode(mode)}
                    />
                    <span>{ORDER_BOOK_CONFIG[mode].label}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="view-menu-hint">
              L2 十档/委托队列数据源已预留，当前按 L1 五档展示
            </div>
          </>
        )}

        {showStock && (
          <>
            {showCommon && <div className="view-menu-divider" role="separator" />}
            <div className="view-menu-title">{stockSectionTitle}</div>
            <div className="view-menu-field">
              <span className="view-menu-field-label">复权</span>
              <div className="view-menu-options">
                {(
                  [
                    { value: "none", label: "不复权" },
                    { value: "qfq", label: "前复权" },
                    { value: "hfq", label: "后复权" },
                  ] as Array<{ value: KlineAdjust; label: string }>
                ).map((option) => (
                  <label key={option.value} className="view-menu-radio">
                    <input
                      type="radio"
                      name={`${idPrefix}-price-adjust`}
                      checked={priceAdjust === option.value}
                      onChange={() => setPriceAdjust(option.value)}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="view-menu-hint">
              前复权以最新价为基准回溯；后复权以上市首日为基准；不复权保留真实历史成交价
            </div>
            <label className="view-menu-item">
              <input
                type="checkbox"
                checked={showVolume}
                onChange={(event) => setShowVolume(event.target.checked)}
              />
              <span>成交量副图</span>
            </label>
            <div className="view-menu-subtitle">
              均线（已选 {sortedEnabledMaPeriods.length}/{MAX_MA_OVERLAY}）
            </div>
            {MA_PERIODS.map((period) => {
              const checked = sortedEnabledMaPeriods.includes(period);
              return (
                <label key={period} className="view-menu-item view-menu-sub">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={
                      !checked &&
                      sortedEnabledMaPeriods.length >= MAX_MA_OVERLAY
                    }
                    onChange={(event) =>
                      toggleMaPeriod(period, event.target.checked)
                    }
                  />
                  <span>{period}日移动平均线</span>
                </label>
              );
            })}
            {sortedEnabledMaPeriods
              .filter(
                (period) =>
                  !MA_PERIODS.includes(period as (typeof MA_PERIODS)[number])
              )
              .map((period) => (
                <div className="view-menu-custom-item" key={period}>
                  <label className="view-menu-item view-menu-sub">
                    <input
                      type="checkbox"
                      checked
                      onChange={() => toggleMaPeriod(period, false)}
                    />
                    <span>MA{period}（自定义）</span>
                  </label>
                  <button
                    type="button"
                    className="view-menu-remove"
                    title={`移除 MA${period}`}
                    onClick={() => toggleMaPeriod(period, false)}
                  >
                    ×
                  </button>
                </div>
              ))}
            <div className="view-menu-inline-input">
              <input
                type="number"
                min={MIN_MA_PERIOD}
                max={MAX_MA_PERIOD}
                step={1}
                value={customMaInput}
                disabled={sortedEnabledMaPeriods.length >= MAX_MA_OVERLAY}
                placeholder={`自定义 ${MIN_MA_PERIOD}-${MAX_MA_PERIOD}`}
                onChange={(event) => {
                  setCustomMaInput(event.target.value);
                  if (customMaError) {
                    setCustomMaError(null);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleAddCustomMa();
                  }
                }}
              />
              <button
                type="button"
                className="btn small"
                disabled={sortedEnabledMaPeriods.length >= MAX_MA_OVERLAY}
                onClick={handleAddCustomMa}
              >
                添加
              </button>
            </div>
            {customMaError && (
              <div className="view-menu-hint error">{customMaError}</div>
            )}
            <div className="view-menu-hint">
              默认展示 MA5/10/20，最多叠加 {MAX_MA_OVERLAY} 条
            </div>
          </>
        )}

        {showExchangeFund && (
          <>
            {(showCommon || showStock || scope === "all") && (
              <div className="view-menu-divider" role="separator" />
            )}
            {scope === "all" ? (
              <>
                <div className="view-menu-title">基金</div>
                <div className="view-menu-subtitle">场内</div>
              </>
            ) : (
              <div className="view-menu-title">基金 · 场内</div>
            )}
            <label className="view-menu-item view-menu-sub">
              <input
                type="checkbox"
                checked={showExchangePremium}
                onChange={(event) =>
                  setShowExchangePremium(event.target.checked)
                }
              />
              <span>显示 IOPV / 折溢价率</span>
            </label>
            <div className="view-menu-field">
              <span className="view-menu-field-label">预警阈值</span>
              <div className="view-menu-number-field">
                <input
                  type="number"
                  min={0}
                  max={20}
                  step={0.1}
                  value={premiumThreshold}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isFinite(value)) {
                      setPremiumThreshold(Math.min(20, Math.max(0, value)));
                    }
                  }}
                />
                <span>%</span>
              </div>
            </div>
            <div className="view-menu-hint">
              优先用 IOPV 计算折溢价，绝对值达到阈值时高亮
            </div>
          </>
        )}

        {showOffExchangeFund && (
          <>
            {scope === "all" ? (
              <div className="view-menu-subtitle">场外</div>
            ) : (
              <div className="view-menu-title">基金 · 场外</div>
            )}
            <div className="view-menu-field">
              <span className="view-menu-field-label">净值曲线</span>
              <div className="view-menu-options">
                <label className="view-menu-radio">
                  <input
                    type="radio"
                    name={`${idPrefix}-fund-curve`}
                    checked={fundCurve === "accumulated"}
                    onChange={() => setFundCurve("accumulated")}
                  />
                  <span>累计净值</span>
                </label>
                <label className="view-menu-radio">
                  <input
                    type="radio"
                    name={`${idPrefix}-fund-curve`}
                    checked={fundCurve === "nav"}
                    onChange={() => setFundCurve("nav")}
                  />
                  <span>单位净值</span>
                </label>
              </div>
            </div>
            <label className="view-menu-item view-menu-sub">
              <input
                type="checkbox"
                checked={showFundStats}
                onChange={(event) => setShowFundStats(event.target.checked)}
              />
              <span>显示区间涨幅/回撤</span>
            </label>
            <div className="view-menu-hint">
              默认累计净值；回撤为所选区间口径，修复状态看最新是否回到前高
            </div>
          </>
        )}
      </>
    );
  }

  const tradeRailCollapsed = tradeOpen && tradeCollapsed;
  const chatRailCollapsed = chatOpen && Boolean(selectedItem) && chatCollapsed;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-name">TDQT</span>
            <span className="brand-sub">TalkDuo Quantitative Trading</span>
          </div>

          <nav className="main-nav">
            <button
              type="button"
              className={view === "market" ? "active" : undefined}
              onClick={() => setView("market")}
            >
              行情
            </button>
            <button
              type="button"
              className={view === "trading" ? "active" : undefined}
              onClick={() => setView("trading")}
            >
              交易
            </button>
            <button
              type="button"
              className={view === "search" ? "active" : undefined}
              onClick={() => setView("search")}
            >
              检索
            </button>
            <button
              type="button"
              className={view === "settings" ? "active" : undefined}
              onClick={() => setView("settings")}
            >
              设置
            </button>
            <div className="view-menu-wrap" ref={viewMenuRef}>
              <button
                type="button"
                className={viewMenuOpen ? "open" : undefined}
                onClick={() => setViewMenuOpen((previous) => !previous)}
              >
                视图
              </button>
              {viewMenuOpen && (
                <div className="view-menu" role="menu">
                  {renderViewSettings("all", "top")}
                </div>
              )}
            </div>
          </nav>
        </div>

        <div className="topbar-actions">
          <span className={statusClass} title={statusTitle}>
            {statusText}
          </span>
          <button
            type="button"
            className="theme-toggle"
            onClick={() =>
              setTheme((previous) => (previous === "dark" ? "light" : "dark"))
            }
            aria-label={theme === "dark" ? "切换到白底" : "切换到黑底"}
            title={theme === "dark" ? "切换到白底" : "切换到黑底"}
          >
            {theme === "dark" ? (
              <svg
                viewBox="0 0 1024 1024"
                width="16"
                height="16"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M514.213 499.016m-224 0a224 224 0 1 0 448 0 224 224 0 1 0-448 0Z" />
                <path d="M513.763 224.744c-14.359 0-26-11.641-26-26v-72c0-14.359 11.641-26 26-26s26 11.641 26 26v72c0 14.359-11.641 26-26 26zM719.691 294.725c-10.154-10.154-10.154-26.616 0-36.77l50.912-50.912c10.154-10.154 26.616-10.154 36.769 0 10.154 10.154 10.154 26.616 0 36.77l-50.912 50.912c-10.153 10.153-26.615 10.153-36.769 0zM789.499 498.696c0-14.359 11.641-26 26-26h72c14.359 0 26 11.641 26 26s-11.641 26-26 26h-72c-14.359 0-26-11.641-26-26zM710.536 692.19c10.154-10.154 26.616-10.154 36.77 0l50.912 50.912c10.154 10.154 10.154 26.616 0 36.769-10.154 10.154-26.616 10.154-36.77 0l-50.912-50.912c-10.153-10.154-10.153-26.616 0-36.769zM515.038 769.891c14.359 0 26 11.641 26 26v72c0 14.359-11.641 26-26 26s-26-11.641-26-26v-72c0-14.36 11.64-26 26-26zM334.054 680.955c10.154 10.154 10.154 26.616 0 36.77l-50.912 50.912c-10.154 10.154-26.616 10.154-36.77 0-10.154-10.154-10.154-26.616 0-36.77l50.912-50.912c10.154-10.153 26.616-10.153 36.77 0zM240.753 497.492c0 14.359-11.641 26-26 26h-72c-14.359 0-26-11.641-26-26s11.641-26 26-26h72c14.36 0 26 11.641 26 26zM320.233 305.999c-10.154 10.154-26.616 10.154-36.77 0l-50.912-50.912c-10.154-10.154-10.154-26.616 0-36.77 10.154-10.154 26.616-10.154 36.77 0l50.912 50.912c10.153 10.154 10.153 26.617 0 36.77z" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 1024 1024"
                width="16"
                height="16"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M535.703967 0.057275c273.838778 17.117423 488.294844 240.676458 488.294844 511.441597 0 283.059696-233.64757 512.501128-521.882975 512.501128-231.514514-0.014993-435.382267-149.764703-500.780317-367.85416-5.087748-16.970488 4.808871-34.778604 22.088222-39.764397a33.192307 33.192307 0 0 1 20.250036 0.588739c42.132349 14.926392 86.823565 22.646975 132.64728 22.646975 215.941408 0 391.029901-171.911899 391.029901-383.971025 0-74.236137-21.427515-145.235708-61.191912-206.38264-9.69071-14.911399-5.234683-34.72063 9.940599-44.235418C521.93906 1.366695 528.80702-0.354543 535.703967 0.057275" fill="currentColor" />
              </svg>
            )}
          </button>
          <div
            className={`trade-mode-toggle is-${tradeMode}`}
            role="group"
            aria-label="交易模式"
          >
            <span className="trade-mode-slider" aria-hidden="true" />
            <button
              type="button"
              className={`trade-mode-option trade-mode-option-real${
                tradeMode === "real" ? " is-active" : ""
              }`}
              onClick={() => setTradeMode("real")}
              aria-pressed={tradeMode === "real"}
              title={tradeMode === "real" ? "当前：真实交易" : "切换到真实交易"}
            >
              真实交易
            </button>
            <button
              type="button"
              className={`trade-mode-option trade-mode-option-sim${
                tradeMode === "sim" ? " is-active" : ""
              }`}
              onClick={() => setTradeMode("sim")}
              aria-pressed={tradeMode === "sim"}
              title={tradeMode === "sim" ? "当前：模拟交易" : "切换到模拟交易"}
            >
              模拟交易
            </button>
          </div>
        </div>
      </header>

      <div
        className={`page-host${view === "settings" ? "" : " page-hidden"}`}
      >
        <SettingsPage />
      </div>

      <div
        className={`page-host${view === "trading" ? "" : " page-hidden"}`}
      >
        <TradingPage
          active={view === "trading"}
          tradeMode={tradeMode}
          items={items}
          selectedCode={selectedCode}
          onOpenChart={(code) => {
            setSelectedCode(code);
            setView("market");
          }}
          onOrderChanged={() => {
            setTradeRevision((value) => value + 1);
            void loadWatchlist(true);
          }}
        />
      </div>

      <div className={`page-host${view === "search" ? "" : " page-hidden"}`}>
        <SearchPage
          existingCodes={items.map((item) => item.code)}
          theme={theme}
          sessionSplit={sessionSplit}
          showBreakData={showBreakData}
          enabledMaPeriods={enabledMaPeriods}
          priceAdjust={priceAdjust}
          fundCurve={fundCurve}
          showFundStats={showFundStats}
          showVolume={showVolume}
          onWatchAdded={() => {
            void loadWatchlist();
            void loadAlertState();
          }}
          onOpenSettings={() => setView("settings")}
        />
      </div>

      <main
        className={`layout${view === "market" ? "" : " page-hidden"}`}
        style={{
          gridTemplateColumns: `${leftCollapsed ? "48px" : `${leftWidth}px`} minmax(0, 1fr)${
            tradeOpen && !tradeCollapsed ? ` ${tradeWidth}px` : ""
          }${
            chatOpen && selectedItem && !chatCollapsed ? ` ${chatWidth}px` : ""
          }${tradeRailCollapsed || chatRailCollapsed ? " 36px" : ""}`,
        }}
      >
        <aside
          className={`watchlist-panel${leftCollapsed ? " collapsed" : ""}`}
        >
          {!leftCollapsed && (
            <div
              className="left-resize-handle"
              role="separator"
              aria-orientation="vertical"
              title="拖动调整自选栏宽度"
              onMouseDown={handleLeftResizeStart}
            />
          )}

          {leftCollapsed ? (
            <>
              <button
                type="button"
                className="collapsed-expand-btn"
                title="展开自选列表"
                onClick={() => setLeftCollapsed(false)}
              >
                展开
              </button>
              <div className="collapsed-watch-list">
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`collapsed-watch-row${
                      item.code === selectedCode ? " active" : ""
                    }`}
                    title={`${item.name || item.code} ${item.code}`}
                    onClick={() => setSelectedCode(item.code)}
                  >
                    {(item.name || item.code).trim().slice(0, 2)}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
          <div className="panel-head">
            <h1>自选列表</h1>
            <div className="panel-head-actions">
              <span className="count">{items.length} 只</span>
              <button
                type="button"
                className="text-btn"
                onClick={() => setLeftCollapsed(true)}
              >
                收起
              </button>
            </div>
          </div>

          <div className="add-form-wrap">
            <form className="add-form" onSubmit={handleAdd}>
              <input
                className="code-input"
                value={addCode}
                onChange={(event) => {
                  setAddCode(event.target.value);
                  if (addError) {
                    setAddError(null);
                  }
                }}
                placeholder="代码或名称，如 600519、SZ000001、OF000001"
                autoComplete="off"
                spellCheck={false}
                aria-label="股票或基金代码"
                onBlur={() => {
                  window.setTimeout(() => {
                    setFundSuggestions([]);
                    setStockSuggestions([]);
                  }, 120);
                }}
              />
              <button type="submit" className="btn primary" disabled={adding}>
                {adding ? "添加中" : "添加"}
              </button>
            </form>
            {(stockSuggestions.length > 0 || fundSuggestions.length > 0) && (
              <div className="fund-suggest" role="listbox" aria-label="股票和基金搜索结果">
                {stockSuggestions.length > 0 && (
                  <>
                    <div className="fund-suggest-head">股票</div>
                    {stockSuggestions.map((item) => (
                      <button
                        key={`stock-${item.code}`}
                        type="button"
                        className="fund-suggest-item"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void addWatchByCode(item.code, "stock")}
                      >
                        <span className="fund-suggest-code">{item.stockCode}</span>
                        <span className="fund-suggest-name">{item.name}</span>
                        <span className="fund-suggest-type">
                          {item.market === "HK"
                            ? "港股"
                            : `${item.market === "SH" ? "沪" : "深"} · ${item.boardLabel}`}
                        </span>
                      </button>
                    ))}
                  </>
                )}
                {fundSuggestions.length > 0 && (
                  <>
                    <div className="fund-suggest-head">基金</div>
                    {fundSuggestions.map((item) => (
                      <button
                        key={`fund-${item.code}`}
                        type="button"
                        className="fund-suggest-item"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void addWatchByCode(item.code, "fund")}
                      >
                        <span className="fund-suggest-code">{item.fundCode}</span>
                        <span className="fund-suggest-name">{item.name}</span>
                        <span className="fund-suggest-type">
                          {item.exchangeTraded ? "场内" : "场外"} · {item.type}
                        </span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {addError && (
            <div className="inline-error" role="alert">
              {addError}
            </div>
          )}

          <div className="watch-list">
            {listLoading ? (
              <div className="empty">正在加载自选列表...</div>
            ) : items.length === 0 ? (
              <div className="empty">
                <div className="empty-title">尚未添加自选股票或基金</div>
                <div className="empty-desc">
                  在上方输入代码，或搜索基金名称添加到自选列表
                </div>
              </div>
            ) : (
              items.map((item) => {
                const active = item.code === selectedCode;

                return (
                  <div
                    key={item.id}
                    className={`watch-row${active ? " active" : ""}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedCode(item.code)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setSelectedCode(item.code);
                      }
                    }}
                  >
                    <div className="watch-main">
                      <div className="watch-name">
                        {item.name || displayAssetCode(item.code)}
                        {(item.market === "OF" || item.assetType === "fund") && (
                          <span className="fund-badge">基金</span>
                        )}
                      </div>
                      <div className="watch-code">
                        {displayAssetCode(item.code)}
                        {alertCodes.has(item.code) && (
                          <span className="rule-tag">提醒</span>
                        )}
                      </div>
                    </div>

                    <div className="watch-quote">
                      {item.quote ? (
                        <>
                          <div className="watch-price">
                            {formatPrice(item.quote.now)}
                          </div>
                          <div
                            className={`watch-percent ${percentClass(
                              item.quote.percent
                            )}`}
                          >
                            {formatPercent(item.quote.percent)}
                          </div>
                        </>
                      ) : (
                        <div className="watch-error">
                          {item.error || "暂无行情"}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      className="remove-btn"
                      title="移出自选"
                      aria-label={`将 ${item.code} 移出自选`}
                      disabled={removingCode === item.code}
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleRemove(item);
                      }}
                    >
                      {removingCode === item.code ? "移出中" : "移出"}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {listError && items.length > 0 && (
            <div className="inline-error" role="alert">
              <span>{listError}</span>
              <button
                type="button"
                className="text-btn"
                onClick={() => void loadWatchlist(true)}
              >
                重试
              </button>
            </div>
          )}
            </>
          )}
        </aside>

        <section className="chart-panel">
          <div className="chart-head">
            {selectedItem ? (
              <div className="chart-title">
                <div className="chart-name-row">
                  <h2>{selectedItem.name}</h2>
                  <span className="code-tag">
                    {displayAssetCode(selectedItem.code)}
                  </span>
                  {selectedItem.quote?.board && (
                    <span className="stock-tag">
                      {selectedItem.quote.board}
                    </span>
                  )}
                </div>

                <div className="chart-price-row">
                  <span
                    className={`big-price ${percentClass(
                      selectedItem.quote?.percent
                    )}`}
                  >
                    {isFundSelected
                      ? formatFundNav(selectedItem.quote?.now)
                      : formatPrice(selectedItem.quote?.now)}
                  </span>
                  <span
                    className={`big-change ${percentClass(
                      selectedItem.quote?.percent
                    )}`}
                  >
                    {selectedItem.quote?.change !== null &&
                    selectedItem.quote?.change !== undefined
                      ? `${selectedItem.quote.change > 0 ? "+" : ""}${selectedItem.quote.change.toFixed(isFundSelected ? 4 : 2)}`
                      : "--"}
                  </span>
                  <span
                    className={`big-percent ${percentClass(
                      selectedItem.quote?.percent
                    )}`}
                  >
                    {formatPercent(selectedItem.quote?.percent)}
                  </span>
                  {selectedItem.quote?.timestamp && (
                    <span className="quote-meta">
                      <span>
                        {isFundSelected ? "净值" : "更新"}{" "}
                        {selectedItem.quote.timestamp}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="chart-title">
                <h2 className="muted-title">请选择自选股票或基金</h2>
              </div>
            )}

            <div className="chart-controls">
              {!isOffExchangeView && (
                <div className="segmented" role="group" aria-label="K线周期">
                  {periodOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={period === option.value ? "active" : undefined}
                      onClick={() => {
                        setPeriod(option.value);

                        if (option.value === "minute") {
                          setRangeKey("realtime");
                        } else if (option.value === "five_day") {
                          setRangeKey("5D");
                        } else if (isIntradayRange(rangeKey)) {
                          setRangeKey("3M");
                        }
                      }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="segmented" role="group" aria-label="时间范围">
                {visibleRangeOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={
                      rangeKey === option.value ? "active" : undefined
                    }
                    onClick={() => {
                      setRangeKey(option.value);
                      setKlinesError(null);

                      if (!isIntradayRange(option.value) && !isKlinePeriod(period)) {
                        setPeriod("day");
                      }
                    }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {selectedItem && !isOffExchangeView && (
                <button
                  type="button"
                  className={`btn small${orderBookEnabled ? " primary" : ""}`}
                  onClick={() =>
                    setOrderBookMode((previous) =>
                      previous === "off" ? "l1" : "off"
                    )
                  }
                >
                  {orderBookEnabled ? "隐藏盘口" : "显示盘口"}
                </button>
              )}

              <button
                type="button"
                className={`btn small${tradeOpen && !tradeCollapsed ? " primary" : ""}`}
                onClick={() => {
                  if (!tradeOpen) {
                    setTradeCollapsed(false);
                    setTradeOpen(true);
                  } else if (tradeCollapsed) {
                    setTradeCollapsed(false);
                  } else {
                    setTradeCollapsed(true);
                  }
                }}
              >
                {tradeOpen
                  ? tradeCollapsed
                    ? "展开交易"
                    : "收起交易"
                  : tradeMode === "sim"
                    ? "模拟交易"
                    : "交易"}
              </button>

              {!isOffExchangeView &&
                isKlinePeriod(period) &&
                !isIntradayRange(rangeKey) &&
                rangeKey === "custom" && (
                <div className="custom-range">
                  <input
                    type="date"
                    value={customFrom}
                    max={customTo || undefined}
                    onChange={(event) => setCustomFrom(event.target.value)}
                    aria-label="开始日期"
                  />
                  <span className="range-sep">至</span>
                  <input
                    type="date"
                    value={customTo}
                    min={customFrom || undefined}
                    onChange={(event) => setCustomTo(event.target.value)}
                    aria-label="结束日期"
                  />
                  <button
                    type="button"
                    className="btn small primary"
                    onClick={handleApplyCustom}
                  >
                    应用
                  </button>
                </div>
              )}
            </div>
          </div>

          {selectedItem && (() => {
            const quote = selectedItem.quote;
            const stats: Array<{
              label: string;
              value: string;
              tone?: string;
              alert?: boolean;
            }> = [...buildQuoteStats(quote, selectedItem.code)];
            const iopv = quote?.iopv && quote.iopv > 0 ? quote.iopv : null;
            const latestNav =
              iopv === null
                ? (quote?.latestNav && quote.latestNav > 0
                    ? quote.latestNav
                    : exchangeFundNav?.nav ?? null)
                : null;
            const reference = iopv ?? latestNav;

            if (
              selectedIsExchangeFund &&
              showExchangePremium &&
              reference &&
              reference > 0 &&
              quote?.now
            ) {
              const premium = ((quote.now - reference) / reference) * 100;

              if (Number.isFinite(premium)) {
                if (iopv !== null) {
                  stats.push({
                    label: "IOPV 估值",
                    value: formatFundNav(iopv),
                  });
                } else if (exchangeFundNav) {
                  stats.push({
                    label: "最新净值",
                    value: `${formatFundNav(exchangeFundNav.nav)} (${exchangeFundNav.date})`,
                  });
                } else if (latestNav !== null) {
                  stats.push({
                    label: "最新净值",
                    value: formatFundNav(latestNav),
                  });
                }

                const overThreshold =
                  premiumThreshold > 0 &&
                  Math.abs(premium) >= premiumThreshold;

                stats.push({
                  label: iopv !== null ? "IOPV 溢价率" : "净值折溢价",
                  value: `${premium >= 0 ? "溢价" : "折价"} ${Math.abs(premium).toFixed(2)}%${overThreshold ? " · 预警" : ""}`,
                  tone: percentClass(premium),
                  alert: overThreshold,
                });
              }
            }

            return (
              <div className="quote-stats" aria-label="行情数据">
                {stats.map((stat) => (
                  <div className="quote-stat" key={stat.label}>
                    <span className="quote-stat-label">{stat.label}</span>
                    <span
                      className={`quote-stat-value ${
                        stat.tone ? stat.tone : ""
                      }${stat.alert ? " premium-alert" : ""}`}
                    >
                      {stat.value}
                    </span>
                  </div>
                ))}
              </div>
            );
          })()}

          {selectedItem && (
            <div className="alert-bar">
              <form className="alert-form" onSubmit={handleAddAlert}>
                <span className="alert-label">{isFundSelected ? "净值提醒" : "价格提醒"}</span>
                <select
                  value={alertDirection}
                  onChange={(event) =>
                    setAlertDirection(event.target.value as AlertDirection)
                  }
                  aria-label="提醒方向"
                >
                  <option value="above">涨到（高于等于）</option>
                  <option value="below">跌到（低于等于）</option>
                </select>
                <input
                  className="alert-input"
                  value={alertThreshold}
                  onChange={(event) => {
                    setAlertThreshold(event.target.value);
                    if (alertError) {
                      setAlertError(null);
                    }
                  }}
                  placeholder={isFundSelected ? "提醒净值" : "提醒价格"}
                  inputMode="decimal"
                  aria-label="提醒价格"
                />
                <button
                  type="submit"
                  className="btn small primary"
                  disabled={alertSaving}
                >
                  {alertSaving ? "添加中" : "添加提醒"}
                </button>
                {!mailConfigured && (
                  <button
                    type="button"
                    className="text-btn warn"
                    onClick={() => setView("settings")}
                  >
                    邮箱未配置，点击去设置
                  </button>
                )}
                {alertError && <span className="alert-error">{alertError}</span>}
              </form>

              {selectedAlerts.length > 0 && (
                <div className="alert-rules">
                  {selectedAlerts.map((rule) => (
                    <span
                      key={rule.id}
                      className={`alert-rule${rule.enabled ? "" : " off"}`}
                    >
                      <span>
                        {rule.direction === "above" ? "高于等于" : "低于等于"}{" "}
                        {formatPrice(rule.threshold)}
                      </span>
                      <span className="rule-state">
                        {rule.enabled
                          ? "启用中"
                          : rule.lastTriggeredAt
                            ? "已触发"
                            : "已停用"}
                      </span>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => void handleToggleAlert(rule)}
                      >
                        {rule.enabled ? "停用" : "启用"}
                      </button>
                      <button
                        type="button"
                        className="text-btn danger"
                        onClick={() => void handleRemoveAlert(rule)}
                      >
                        删除
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div
            className="chart-body"
            onContextMenu={(event) => {
              if (!selectedItem) {
                return;
              }

              event.preventDefault();
              setChartMenu({
                x: Math.max(
                  8,
                  Math.min(event.clientX, window.innerWidth - 300)
                ),
                y: Math.max(
                  8,
                  Math.min(event.clientY, window.innerHeight - 200)
                ),
              });
            }}
          >
            <div className="chart-main">
              {selectedItem ? (
                isOffExchangeView ? (
                  <FundChart
                    code={fundChartCode}
                    from={rangeStart}
                    to={rangeEnd}
                    theme={theme}
                    curve={fundCurve}
                    showStats={showFundStats}
                    tradeMarkers={chartMarkers}
                  />
                ) : isKlinePeriod(period) && !isIntradayRange(rangeKey) ? (
                  <CandleChart
                    data={klines}
                    loading={klinesLoading}
                    error={klinesError}
                    periodLabel={periodLabel}
                    theme={theme}
                    viewKey={viewKey}
                    liveQuote={klineCode === selectedCode ? liveQuote : null}
                    rangeStart={rangeStart}
                    rangeEnd={rangeEnd}
                    realtime={false}
                    enabledMaPeriods={enabledMaPeriods}
                    showVolume={showVolume}
                    tradeMarkers={chartMarkers}
                  />
                ) : (
                  <IntradayChart
                    code={selectedItem.code}
                    mode={
                      isIntradayRange(rangeKey)
                        ? rangeKey
                        : period === "five_day"
                          ? "five_day"
                          : "minute"
                    }
                    theme={theme}
                    liveQuote={liveQuote}
                    sessionSplit={sessionSplit}
                    showBreakData={showBreakData}
                    tradeMarkers={chartMarkers}
                  />
                )
              ) : (
                <div className="empty chart-empty">
                  点击左侧自选股票或基金查看行情图表
                </div>
              )}
            </div>

            {selectedItem && orderBookEnabled && !isOffExchangeView && (
              <OrderBook
                code={selectedItem.code}
                quote={selectedItem.quote}
                mode={orderBookMode}
              />
            )}
          </div>
        </section>

        {tradeOpen && !tradeCollapsed && (
          <aside className="trade-sidebar" aria-label="交易侧边栏">
            <div
              className="right-edge-resize-handle"
              role="separator"
              aria-orientation="vertical"
              title="拖动调整交易侧边栏宽度"
              onMouseDown={(event) =>
                handleRightPanelResizeStart(event, "trade")
              }
            />
            <TradingPanel
              tradeMode={tradeMode}
              selectedItem={selectedItem}
              market={tradeMarket}
              onCollapse={() => setTradeCollapsed(true)}
              onClose={() => {
                setTradeOpen(false);
                setTradeCollapsed(false);
              }}
              onOrderChanged={() => {
                setTradeRevision((value) => value + 1);
                void loadWatchlist(true);
              }}
            />
          </aside>
        )}

        {chatOpen && selectedItem && (
          <aside
            className={`chat-host${chatCollapsed ? " right-rail-hidden" : ""}`}
          >
            {tradeOpen && !tradeCollapsed && !chatCollapsed ? (
              <div
                className="right-split-resize-handle"
                role="separator"
                aria-orientation="vertical"
                title="拖动调整交易与 AI 分析宽度"
                onMouseDown={handleRightSplitResizeStart}
              />
            ) : (
              !chatCollapsed && (
                <div
                  className="right-edge-resize-handle"
                  role="separator"
                  aria-orientation="vertical"
                  title="拖动调整 AI 分析侧边栏宽度"
                  onMouseDown={(event) =>
                    handleRightPanelResizeStart(event, "chat")
                  }
                />
              )
            )}
            <ChartChat
              context={{
                code: selectedItem.code,
                name: selectedItem.name || selectedItem.code,
                period: isKlinePeriod(period) ? period : "day",
                from: rangeKey === "ALL" ? "" : currentRange.from,
                to: rangeKey === "ALL" ? "" : currentRange.to,
                isFund: isOffExchangeView,
                adjust: isOffExchangeView ? "none" : priceAdjust,
              }}
              collapsed={chatCollapsed}
              hideCollapsedRail={chatCollapsed}
              onClose={() => {
                setChatOpen(false);
                setChatCollapsed(false);
              }}
              onCollapsedChange={setChatCollapsed}
            />
          </aside>
        )}

        {(tradeRailCollapsed || chatRailCollapsed) && (
          <aside className="right-rail" aria-label="右侧收起的侧边栏">
            {tradeRailCollapsed && (
              <button
                type="button"
                className="trade-expand-vertical"
                title="展开交易"
                onClick={() => setTradeCollapsed(false)}
              >
                交易
              </button>
            )}
            {chatRailCollapsed && (
              <button
                type="button"
                className="chat-expand-vertical"
                title="展开 AI 分析"
                onClick={() => setChatCollapsed(false)}
              >
                AI 分析
              </button>
            )}
          </aside>
        )}
      </main>

      {chartMenu && selectedItem && (
        <div
          className="chart-menu"
          style={{
            left: chartMenu.x,
            top: chartMenu.y,
            maxHeight: Math.max(180, window.innerHeight - chartMenu.y - 8),
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="chart-menu-entry">
            <button
              type="button"
              className="chart-menu-entry-btn"
              aria-haspopup="true"
            >
              <span>视图设置</span>
              <span className="chart-menu-entry-meta">
                {selectedAssetScopeLabel} ▸
              </span>
            </button>
            <div className="chart-menu-view">
              {renderViewSettings(selectedAssetScope, "ctx")}
            </div>
          </div>
          <button
            type="button"
            className="chart-menu-item"
            onClick={() => {
              setChartMenu(null);
              setTradeCollapsed(false);
              setTradeOpen(true);
            }}
          >
            <span>交易</span>
            <span className="chart-menu-entry-meta">
              {tradeMode === "sim" ? "模拟交易" : "真实交易"}
            </span>
          </button>
          {(isOffExchangeView || isKlinePeriod(period)) && (
            <>
              <div className="chart-menu-divider" role="separator" />
              <button
                type="button"
                className="chart-menu-item"
                onClick={() => {
                  setChartMenu(null);
                  setChatCollapsed(false);
                  setChatOpen(true);
                }}
              >
                <span>询问 AI 分析</span>
              </button>
            </>
          )}
        </div>
      )}

    </div>
  );
}
