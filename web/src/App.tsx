import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import {
  api,
  type Kline,
  type Quote,
  type QuotesStreamPayload,
  type WatchItem,
} from "./api";
import { CandleChart } from "./CandleChart";

type Period = "day" | "week" | "month";
type RangeKey = "1M" | "3M" | "6M" | "1Y" | "custom";
type Theme = "light" | "dark";
type StreamState = "connecting" | "live" | "reconnecting";

const periodOptions: Array<{ value: Period; label: string }> = [
  { value: "day", label: "日K" },
  { value: "week", label: "周K" },
  { value: "month", label: "月K" },
];

const rangeOptions: Array<{ value: RangeKey; label: string }> = [
  { value: "1M", label: "近1月" },
  { value: "3M", label: "近3月" },
  { value: "6M", label: "近6月" },
  { value: "1Y", label: "近1年" },
  { value: "custom", label: "自定义" },
];

const rangeMonths: Record<Exclude<RangeKey, "custom">, number> = {
  "1M": 1,
  "3M": 3,
  "6M": 6,
  "1Y": 12,
};

function toDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function quickRange(key: Exclude<RangeKey, "custom">): {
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

function percentClass(value: number | null | undefined): string {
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

function getInitialSelected(): string {
  try {
    return window.localStorage.getItem("tdqt.selected") || "";
  } catch {
    return "";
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

export default function App() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [items, setItems] = useState<WatchItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [streamState, setStreamState] = useState<StreamState>("connecting");
  const [liveQuote, setLiveQuote] = useState<Quote | null>(null);
  const [klineCode, setKlineCode] = useState("");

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

  useEffect(() => {
    document.documentElement.dataset.theme = theme;

    try {
      window.localStorage.setItem("tdqt.theme", theme);
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [theme]);

  const loadWatchlist = useCallback(async (silent = false) => {
    if (silent) {
      setRefreshing(true);
    } else {
      setListLoading(true);
    }

    try {
      const response = await api.listWatchlist();
      setItems(response.items);
      setLastUpdated(new Date());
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
      if (silent) {
        setRefreshing(false);
      } else {
        setListLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadWatchlist();
  }, [loadWatchlist]);

  const selectedCodeRef = useRef(selectedCode);
  selectedCodeRef.current = selectedCode;

  const applyRealtimeQuotes = useCallback((payload: QuotesStreamPayload) => {
    const updateMap = new Map(payload.items.map((item) => [item.code, item]));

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
            error: null,
          };
        }

        return { ...item, quote: null, error: update.error ?? item.error };
      })
    );
    setLastUpdated(new Date());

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

      eventSource.addEventListener("quotes", (event) => {
        if (disposed) {
          return;
        }

        try {
          applyRealtimeQuotes(
            JSON.parse((event as MessageEvent<string>).data) as QuotesStreamPayload
          );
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
  }, [applyRealtimeQuotes]);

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

  useEffect(() => {
    if (!selectedCode) {
      setKlines([]);
      setKlinesLoading(false);
      setKlinesError(null);
      return;
    }

    const range = rangeKey === "custom" ? customApplied : quickRange(rangeKey);

    if (!range.from || !range.to) {
      setKlines([]);
      setKlinesError("请选择开始日期和结束日期");
      return;
    }

    if (range.from > range.to) {
      setKlines([]);
      setKlinesError("开始日期不能晚于结束日期");
      return;
    }

    let cancelled = false;
    setKlinesLoading(true);
    setKlinesError(null);

    api
      .klines(selectedCode, { period, from: range.from, to: range.to })
      .then((response) => {
        if (!cancelled) {
          setKlines(response.items);
          setKlineCode(selectedCode);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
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
  }, [selectedCode, period, rangeKey, customApplied]);

  useEffect(() => {
    if (!selectedCode) {
      return;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        return;
      }

      const range = rangeKey === "custom" ? customApplied : quickRange(rangeKey);

      if (!range.from || !range.to || range.from > range.to) {
        return;
      }

      api
        .klines(selectedCode, { period, from: range.from, to: range.to })
        .then((response) => {
          setKlines(response.items);
          setKlineCode(selectedCode);
        })
        .catch(() => {
          // 静默同步失败时保留当前图表数据
        });
    }, 15000);

    return () => window.clearInterval(timer);
  }, [selectedCode, period, rangeKey, customApplied]);

  async function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (adding) {
      return;
    }

    const code = addCode.trim();

    if (!code) {
      setAddError("请输入股票代码");
      return;
    }

    setAdding(true);
    setAddError(null);

    try {
      const response = await api.addWatch(code);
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
      setAddError(error instanceof Error ? error.message : "添加自选失败");
    } finally {
      setAdding(false);
    }
  }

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

  const selectedItem = items.find((item) => item.code === selectedCode) ?? null;
  const periodLabel =
    periodOptions.find((option) => option.value === period)?.label ?? "";
  const currentRange =
    rangeKey === "custom" ? customApplied : quickRange(rangeKey);
  const includeToday = currentRange.to >= toDateInput(new Date());
  const viewKey = `${selectedCode}|${period}|${currentRange.from}|${currentRange.to}`;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-name">TDQT</span>
          <span className="brand-sub">TalkDuo Quantitative Trading</span>
        </div>

        <div className="topbar-actions">
          <span className="updated-at">
            {streamState === "live"
              ? `实时行情 ${lastUpdated ? formatClock(lastUpdated) : "--:--:--"}`
              : streamState === "reconnecting"
                ? "实时连接重连中"
                : "正在连接实时行情"}
          </span>
          <button
            type="button"
            className="text-action"
            onClick={() => void loadWatchlist(true)}
            disabled={refreshing}
          >
            {refreshing ? "刷新中" : "刷新行情"}
          </button>
          <button
            type="button"
            className="text-action"
            onClick={() =>
              setTheme((previous) => (previous === "dark" ? "light" : "dark"))
            }
          >
            {theme === "dark" ? "白底" : "黑底"}
          </button>
        </div>
      </header>

      <main className="layout">
        <aside className="watchlist-panel">
          <div className="panel-head">
            <h1>自选列表</h1>
            <span className="count">{items.length} 只</span>
          </div>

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
              placeholder="输入代码，如 SH510500"
              autoComplete="off"
              spellCheck={false}
              aria-label="股票代码"
            />
            <button type="submit" className="btn primary" disabled={adding}>
              {adding ? "添加中" : "添加"}
            </button>
          </form>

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
                <div className="empty-title">尚未添加自选股票</div>
                <div className="empty-desc">
                  在上方输入股票代码即可添加到自选列表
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
                      <div className="watch-name">{item.name || item.code}</div>
                      <div className="watch-code">{item.code}</div>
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
        </aside>

        <section className="chart-panel">
          <div className="chart-head">
            {selectedItem ? (
              <div className="chart-title">
                <div className="chart-name-row">
                  <h2>{selectedItem.name}</h2>
                  <span className="code-tag">{selectedItem.code}</span>
                </div>

                <div className="chart-price-row">
                  <span
                    className={`big-price ${percentClass(
                      selectedItem.quote?.percent
                    )}`}
                  >
                    {formatPrice(selectedItem.quote?.now)}
                  </span>
                  <span
                    className={`big-percent ${percentClass(
                      selectedItem.quote?.percent
                    )}`}
                  >
                    {formatPercent(selectedItem.quote?.percent)}
                  </span>
                  {selectedItem.quote && (
                    <span className="quote-meta">
                      <span>最高 {formatPrice(selectedItem.quote.high)}</span>
                      <span className="meta-sep" />
                      <span>最低 {formatPrice(selectedItem.quote.low)}</span>
                      <span className="meta-sep" />
                      <span>昨收 {formatPrice(selectedItem.quote.yesterday)}</span>
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="chart-title">
                <h2 className="muted-title">请选择自选股票</h2>
              </div>
            )}

            <div className="chart-controls">
              <div className="segmented" role="group" aria-label="K线周期">
                {periodOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={period === option.value ? "active" : undefined}
                    onClick={() => setPeriod(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <div className="segmented" role="group" aria-label="时间范围">
                {rangeOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={rangeKey === option.value ? "active" : undefined}
                    onClick={() => setRangeKey(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {rangeKey === "custom" && (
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

          <div className="chart-body">
            {selectedItem ? (
              <CandleChart
                data={klines}
                loading={klinesLoading}
                error={klinesError}
                periodLabel={periodLabel}
                theme={theme}
                viewKey={viewKey}
                liveQuote={
                  includeToday && klineCode === selectedCode ? liveQuote : null
                }
              />
            ) : (
              <div className="empty chart-empty">
                点击左侧自选股票查看蜡烛图
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
