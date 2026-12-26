import { useCallback, useEffect, useState, type FormEvent } from "react";

import { api, type Kline, type WatchItem } from "./api";
import { CandleChart } from "./CandleChart";

type Period = "day" | "week" | "month";
type RangeKey = "1M" | "3M" | "6M" | "1Y" | "custom";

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

export default function App() {
  const [items, setItems] = useState<WatchItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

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

  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadWatchlist(true);
    }, 30000);

    return () => window.clearInterval(timer);
  }, [loadWatchlist]);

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

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 17l5-6 4 4 7-9" />
              <path d="M15 6h5v5" />
            </svg>
          </div>
          <div>
            <div className="brand-name">TDQT</div>
            <div className="brand-sub">TalkDuo Quantitative Trading</div>
          </div>
        </div>

        <div className="topbar-right">
          <span className="updated-at">
            更新于 {lastUpdated ? formatClock(lastUpdated) : "--:--:--"}
          </span>
          <button
            type="button"
            className="btn ghost"
            onClick={() => void loadWatchlist(true)}
            disabled={refreshing}
          >
            <svg
              className={refreshing ? "spin" : undefined}
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
            {refreshing ? "刷新中" : "刷新行情"}
          </button>
        </div>
      </header>

      <main className="layout">
        <aside className="panel watchlist-panel">
          <div className="panel-head">
            <h1>自选列表</h1>
            <span className="count-chip">{items.length} 只</span>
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
              placeholder="输入股票代码，如 SH510500"
              autoComplete="off"
              spellCheck={false}
              aria-label="股票代码"
            />
            <button type="submit" className="btn primary" disabled={adding}>
              {adding ? "添加中" : "添加自选"}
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
                      className="icon-btn"
                      title="移出自选"
                      aria-label={`将 ${item.code} 移出自选`}
                      disabled={removingCode === item.code}
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleRemove(item);
                      }}
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M3 6h18" />
                        <path d="M8 6V4h8v2" />
                        <path d="M6 6l1 14h10l1-14" />
                        <path d="M10 11v6" />
                        <path d="M14 11v6" />
                      </svg>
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

        <section className="panel chart-panel">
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
                      最高 {formatPrice(selectedItem.quote.high)}
                      <span className="meta-sep" />
                      最低 {formatPrice(selectedItem.quote.low)}
                      <span className="meta-sep" />
                      昨收 {formatPrice(selectedItem.quote.yesterday)}
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="chart-title">
                <h2 className="muted-title">请选择自选股票</h2>
                <div className="quote-meta">
                  添加并选中股票后，可查看实时行情与蜡烛图
                </div>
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
