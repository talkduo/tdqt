import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import {
  api,
  type AiSearchItem,
  type SearchTask,
  type SearchTaskEvent,
  type SearchTaskSummary,
} from "./api";
import type { FundCurveMode, KlineAdjust } from "./api";
import type { MaPeriod } from "./CandleChart";
import { SearchKlinePanel } from "./SearchKlinePanel";

type Theme = "light" | "dark";

type SearchPageProps = {
  existingCodes: string[];
  theme: Theme;
  sessionSplit: boolean;
  showBreakData: boolean;
  enabledMaPeriods?: readonly MaPeriod[];
  priceAdjust?: KlineAdjust;
  fundCurve?: FundCurveMode;
  onFundCurveChange?: (curve: FundCurveMode) => void;
  showFundStats?: boolean;
  showVolume?: boolean;
  onWatchAdded: () => void;
  onOpenSettings: () => void;
};

const minLeftPaneWidth = 320;
const minRightPaneWidth = 340;
const splitDividerWidth = 8;

const examples = [
  "过去 2 周稳定盈利的基金",
  "2个月涨跌幅在 2% 到 3% 之间，且近 2 个月日K线价格中存在 9.143 和 9.168 的股票",
  "今日涨幅在 3% 到 7% 之间且换手率大于 5% 的股票，排除 ST",
  "市盈率 10 到 20、总市值大于 500 亿的股票",
];

function formatPrice(value: number | null, isFund = false): string {
  if (value === null || !Number.isFinite(value)) {
    return "--";
  }

  return isFund ? value.toFixed(4) : value.toFixed(value < 10 ? 3 : 2);
}

function isFundCode(code: string): boolean {
  return code.startsWith("OF");
}

function displaySearchCode(code: string): string {
  return code.startsWith("OF") ? `${code.slice(2)} · 基金` : code;
}

function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "--";
  }

  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function percentClass(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value === 0) {
    return "flat";
  }

  return value > 0 ? "up" : "down";
}

function formatTime(value: string): string {
  if (!value) {
    return "--";

  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes()
  ).padStart(2, "0")}`;
}

function getStoredQuery(): string {
  try {
    return window.localStorage.getItem("tdqt.search.query") ?? "";
  } catch {
    return "";
  }
}

function PlusIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13M10 11v6M14 11v6" />
    </svg>
  );
}

function ChartIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M7 4v3M7 17v3M7 7h0M7 7v10M7 7a1.5 1.5 0 0 1 3 0v10a1.5 1.5 0 0 1-3 0M17 2v4M17 16v4M17 6v10M17 6a1.5 1.5 0 0 1 3 0v10a1.5 1.5 0 0 1-3 0" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

export function SearchPage({
  existingCodes,
  theme,
  sessionSplit,
  showBreakData,
  enabledMaPeriods,
  priceAdjust,
  fundCurve,
  onFundCurveChange,
  showFundStats,
  showVolume,
  onWatchAdded,
  onOpenSettings,
}: SearchPageProps) {
  const [query, setQuery] = useState(getStoredQuery);
  const [task, setTask] = useState<SearchTask | null>(null);
  const [tasks, setTasks] = useState<SearchTaskSummary[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [addedCodes, setAddedCodes] = useState<Set<string>>(new Set());
  const [addingCode, setAddingCode] = useState<string | null>(null);
  const [freshCodes, setFreshCodes] = useState<Set<string>>(new Set());
  const [previewCode, setPreviewCode] = useState<string | null>(null);
  const [leftClosed, setLeftClosed] = useState(false);
  const [rightClosed, setRightClosed] = useState(false);
  const [rightWidth, setRightWidth] = useState(0);

  const taskRef = useRef<SearchTask | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const rightPaneRef = useRef<HTMLElement | null>(null);
  const activeTaskIdRef = useRef<string | null>(null);
  const streamRef = useRef<EventSource | null>(null);
  const retryTimerRef = useRef<number | null>(null);

  taskRef.current = task;

  const watchSet = new Set<string>([...existingCodes, ...addedCodes]);
  const hasNotes = Boolean(
    task?.items.some((item) => Boolean(item.note && item.note.trim()))
  );
  const previewItem =
    previewCode && task
      ? (task.items.find((item) => item.code === previewCode) ?? null)
      : null;
  const splitActive = Boolean(previewItem);
  const rightVisible = Boolean(previewItem && !rightClosed);
  const leftVisible = !leftClosed;

  useEffect(() => {
    if (!previewCode) {
      return;
    }

    if (!task || !task.items.some((item) => item.code === previewCode)) {
      setPreviewCode(null);
    }
  }, [previewCode, task]);

  useEffect(() => {
    if (!previewCode) {
      setLeftClosed(false);
      setRightClosed(false);
    }
  }, [previewCode]);

  useEffect(() => {
    if (!splitActive) {
      return;
    }

    const handleWindowResize = () => {
      const containerWidth =
        splitRef.current?.getBoundingClientRect().width ?? window.innerWidth;
      const maxRight = Math.max(
        minRightPaneWidth,
        containerWidth - minLeftPaneWidth - splitDividerWidth
      );
      setRightWidth((previous) =>
        previous > 0
          ? Math.min(maxRight, Math.max(minRightPaneWidth, previous))
          : previous
      );
    };

    window.addEventListener("resize", handleWindowResize);
    return () => window.removeEventListener("resize", handleWindowResize);
  }, [splitActive]);

  useEffect(() => {
    try {
      window.localStorage.setItem("tdqt.search.query", query);
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [query]);

  const closeStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.close();
      streamRef.current = null;
    }

    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const updateTask = useCallback((next: SearchTask | null) => {
    taskRef.current = next;
    setTask(next);
  }, []);

  const loadTasks = useCallback(async () => {
    try {
      const response = await api.listSearchTasks();
      setTasks(response.tasks);
    } catch {
      // 列表刷新失败时保留现有记录
    }
  }, []);

  const connectStream = useCallback(
    (id: string) => {
      closeStream();

      if (typeof EventSource === "undefined") {
        return;
      }

      const source = new EventSource(api.searchTaskStreamUrl(id));
      streamRef.current = source;

      const applyEvent = (event: SearchTaskEvent) => {
        if (activeTaskIdRef.current !== id) {
          return;
        }

        const current = taskRef.current;

        if (event.type === "snapshot") {
          if (!current || current.id !== id) {
            setFreshCodes(new Set());
          }

          updateTask(event.task);

          if (event.task.status !== "running") {
            closeStream();
            void loadTasks();
          }

          return;
        }

        if (!current || current.id !== id) {
          return;
        }

        if (event.type === "stage") {
          updateTask({
            ...current,
            status: "running",
            stage: event.stage,
          });
          return;
        }

        if (event.type === "items") {
          let nextItems: AiSearchItem[];

          if (event.mode === "replace") {
            nextItems = event.items;
          } else {
            const merged = new Map<string, AiSearchItem>();

            for (const item of current.items) {
              merged.set(item.code, item);
            }

            for (const item of event.items) {
              merged.set(item.code, item);
            }

            nextItems = [...merged.values()];
          }

          const existingCodes = new Set(
            current.items.map((item) => item.code)
          );
          const newCodes = nextItems
            .filter((item) => !existingCodes.has(item.code))
            .map((item) => item.code);

          if (newCodes.length > 0) {
            setFreshCodes((previous) => {
              const next = new Set(previous);

              for (const code of newCodes) {
                next.add(code);
              }

              return next;
            });
          }

          updateTask({
            ...current,
            items: nextItems.slice(0, 5000),
            updatedAt: new Date().toISOString(),
          });
          return;
        }

        if (event.type === "steps") {
          updateTask({ ...current, steps: event.steps });
          return;
        }

        if (event.type === "done") {
          updateTask(event.task);
          closeStream();
          void loadTasks();
          return;
        }

        if (event.type === "error") {
          updateTask({
            ...current,
            status: "error",
            stage: null,
            error: event.error,
          });
          closeStream();
          void loadTasks();
        }
      };

      source.onmessage = (messageEvent) => {
        try {
          const parsed = JSON.parse(messageEvent.data) as SearchTaskEvent;
          applyEvent(parsed);
        } catch {
          // 忽略无法解析的事件
        }
      };

      source.onerror = () => {
        if (activeTaskIdRef.current !== id || streamRef.current !== source) {
          return;
        }

        source.close();

        if (streamRef.current === source) {
          streamRef.current = null;
        }

        void api
          .getSearchTask(id)
          .then((response) => {
            if (activeTaskIdRef.current !== id) {
              return;
            }

            updateTask(response.task);

            if (response.task.status === "running") {
              retryTimerRef.current = window.setTimeout(() => {
                if (activeTaskIdRef.current === id) {
                  connectStream(id);
                }
              }, 1500);
            } else {
              void loadTasks();
            }
          })
          .catch(() => {
            retryTimerRef.current = window.setTimeout(() => {
              if (activeTaskIdRef.current === id) {
                connectStream(id);
              }
            }, 2500);
          });
      };
    },
    [closeStream, loadTasks, updateTask]
  );

  const openTask = useCallback(
    async (id: string) => {
      try {
        const response = await api.getSearchTask(id);
        activeTaskIdRef.current = id;
        setError(null);
        setAddError(null);
        setFreshCodes(new Set());
        setPreviewCode(null);
        setLeftClosed(false);
        setRightClosed(false);

        try {
          window.localStorage.setItem("tdqt.search.activeTaskId", id);
        } catch {
          // 忽略本地存储不可用的情况
        }

        updateTask(response.task);
        setQuery(response.task.query);

        if (response.task.status === "running") {
          connectStream(id);
        } else {
          closeStream();
        }
      } catch (requestError) {
        setError(
          requestError instanceof Error ? requestError.message : "打开检索记录失败"
        );
      }
    },
    [closeStream, connectStream, updateTask]
  );

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      try {
        const response = await api.listSearchTasks();

        if (cancelled) {
          return;
        }

        setTasks(response.tasks);
        let targetId: string | null = null;

        try {
          targetId = window.localStorage.getItem("tdqt.search.activeTaskId");
        } catch {
          targetId = null;
        }

        if (!targetId || !response.tasks.some((item) => item.id === targetId)) {
          targetId = response.tasks[0]?.id ?? null;
        }

        if (targetId) {
          await openTask(targetId);
        }
      } catch {
        if (!cancelled) {
          setError("加载检索记录失败，请稍后重试");
        }
      }
    };

    void init();

    return () => {
      cancelled = true;
      closeStream();
    };
  }, [closeStream, openTask]);

  useEffect(() => {
    if (!tasks.some((item) => item.status === "running")) {
      return;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") {
        void loadTasks();
      }
    }, 4000);

    return () => {
      window.clearInterval(timer);
    };
  }, [tasks, loadTasks]);

  async function startTask(queryText: string, taskId?: string) {
    setSubmitting(true);
    setError(null);
    setAddError(null);

    try {
      const response = await api.createSearchTask(queryText, taskId);
      activeTaskIdRef.current = response.task.id;
      setFreshCodes(new Set());
      setPreviewCode(null);
      setLeftClosed(false);
      setRightClosed(false);
      setQuery(queryText);
      updateTask(response.task);

      try {
        window.localStorage.setItem("tdqt.search.activeTaskId", response.task.id);
      } catch {
        // 忽略本地存储不可用的情况
      }

      connectStream(response.task.id);
      void loadTasks();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "创建检索任务失败"
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = query.trim();

    if (!text) {
      setError("请输入检索需求");
      return;
    }

    if (submitting) {
      return;
    }

    void startTask(text);
  }

  async function handleDeleteTask(id: string) {
    if (activeTaskIdRef.current === id) {
      closeStream();
      activeTaskIdRef.current = null;
      updateTask(null);
      setFreshCodes(new Set());
      setPreviewCode(null);

      try {
        window.localStorage.removeItem("tdqt.search.activeTaskId");
      } catch {
        // 忽略本地存储不可用的情况
      }
    }

    try {
      await api.deleteSearchTask(id);
      await loadTasks();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "删除检索记录失败"
      );
    }
  }

  function openPreview(code: string) {
    setPreviewCode(code);
    setRightClosed(false);

    if (rightWidth <= 0) {
      const containerWidth =
        splitRef.current?.getBoundingClientRect().width ?? window.innerWidth;
      const maxRight = Math.max(
        minRightPaneWidth,
        containerWidth - minLeftPaneWidth - splitDividerWidth
      );
      const preferred = Math.max(
        minRightPaneWidth,
        Math.min(maxRight, Math.round(window.innerWidth * 0.5))
      );
      setRightWidth(preferred);
    }
  }

  function handleDividerMouseDown(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    const container = splitRef.current;

    if (!container) {
      return;
    }

    const startX = event.clientX;
    const startWidth =
      rightPaneRef.current?.getBoundingClientRect().width ||
      rightWidth ||
      Math.round(window.innerWidth * 0.5);
    const containerWidth = container.getBoundingClientRect().width;
    const maxRight = Math.max(
      minRightPaneWidth,
      containerWidth - minLeftPaneWidth - splitDividerWidth
    );

    const handleMove = (moveEvent: MouseEvent) => {
      const delta = moveEvent.clientX - startX;
      const next = Math.min(
        maxRight,
        Math.max(minRightPaneWidth, startWidth - delta)
      );
      setRightWidth(next);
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

  async function handleAdd(item: AiSearchItem) {
    if (addingCode || watchSet.has(item.code)) {
      return;
    }

    setAddingCode(item.code);
    setAddError(null);

    try {
      await api.addWatch(item.code);
      setAddedCodes((previous) => new Set(previous).add(item.code));
      onWatchAdded();
    } catch (requestError) {
      setAddError(
        requestError instanceof Error ? requestError.message : "添加自选失败"
      );
    } finally {
      setAddingCode(null);
    }
  }

  return (
    <div className={`search-page${splitActive ? " split-active" : ""}`}>
      <div className="search-workspace" ref={splitRef}>
        {leftVisible && (
          <div className="search-left-pane">
            {splitActive && (
              <div className="search-pane-bar">
                <span className="search-pane-title">检索列表</span>
                <div className="search-pane-actions">
                  {rightClosed && previewItem && (
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => setRightClosed(false)}
                    >
                      展开右栏
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => setLeftClosed(true)}
                  >
                    关闭左栏
                  </button>
                </div>
              </div>
            )}
            <div className="search-left-scroll">

      <section className="settings-section">
        <div className="section-head">
          <h2>AI 检索</h2>
          <span className="section-hint">
            用自然语言描述股票/基金筛选条件，AI 仅用于检索；任务在后台并行运行并自动保存
          </span>
        </div>

        <form className="ai-form" onSubmit={handleSubmit}>
          <textarea
            className="ai-query"
            rows={3}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (error) {
                setError(null);
              }
            }}
            placeholder="仅支持筛选条件，例如：过去 2 周稳定盈利的基金；或 2个月涨跌幅在 2% 到 3% 且近2个月日K存在 9.143、9.168 的股票"
            spellCheck={false}
          />

          <div className="ai-form-actions">
            <button
              type="submit"
              className="btn primary"
              disabled={submitting}
            >
              {submitting ? "正在创建任务..." : "开始检索"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setQuery("");
                setError(null);
              }}
              disabled={submitting}
            >
              清空输入
            </button>
            <span className="form-status">
              支持多任务并行；切换页面或关闭窗口后任务仍会继续，可随时回来查看
            </span>
          </div>

          <div className="ai-examples">
            <span className="ai-examples-label">示例需求</span>
            {examples.map((example) => (
              <button
                key={example}
                type="button"
                className="text-btn ai-example"
                onClick={() => {
                  setQuery(example);
                  setError(null);
                }}
              >
                {example}
              </button>
            ))}
          </div>
        </form>

        {error && (
          <div className="form-message error">
            {error}
            {error.includes("配置") && (
              <button
                type="button"
                className="text-btn"
                onClick={onOpenSettings}
              >
                前往设置
              </button>
            )}
          </div>
        )}
      </section>

      {task && (
        <section className="settings-section search-results-section">
          <div className="section-head">
            <h2>匹配结果</h2>
            <span className="section-hint">
              {task.status === "running"
                ? `已生成 ${task.items.length} 只`
                : task.items.length === 0 &&
                    task.steps?.some((step) => step.tool === "search_glossary")
                  ? "术语解释"
                  : `共 ${task.items.length} 只`}
            </span>
            {task.status === "running" && (
              <span className="search-stage">
                {task.stage || "AI 正在检索..."}
              </span>
            )}
            {task.status === "done" && (
              <span className="search-task-meta">
                完成于 {formatTime(task.updatedAt)}
              </span>
            )}
            {task.status === "error" && (
              <span className="form-message error">{task.error}</span>
            )}
            {addError && <span className="form-message error">{addError}</span>}
            <button
              type="button"
              className="search-add-icon search-delete-current"
              title="删除当前检索记录"
              aria-label="删除当前检索记录"
              onClick={() => void handleDeleteTask(task.id)}
            >
              <TrashIcon />
            </button>
          </div>

          {task.items.length === 0 && task.status === "running" && (
            <div className="settings-empty">
              「{task.query}」正在检索，匹配结果会实时出现在这里
            </div>
          )}

          {task.items.length === 0 && task.status === "done" && (
            <div className="settings-empty search-empty-explain">
              {task.answer?.trim() || "未找到匹配结果"}
            </div>
          )}

          {task.items.length === 0 && task.status === "error" && (
            <div className="settings-empty">检索失败，可修正需求或配置后重试</div>
          )}

          {task.items.length > 0 && (
            <div className="search-list">
              <div
                className={`search-row search-head-row${
                  hasNotes ? "" : " no-note"
                }`}
              >
                <span>
                  {task.items.every((entry) => isFundCode(entry.code))
                    ? "基金"
                    : task.items.some((entry) => isFundCode(entry.code))
                      ? "标的"
                      : "股票"}
                </span>
                <span className="search-col-num">最新价</span>
                <span className="search-col-num">涨跌幅</span>
                <span className="search-col-num">
                  {task.items.some((entry) => isFundCode(entry.code))
                    ? "区间涨跌"
                    : "近60日"}
                </span>
                {hasNotes && <span>匹配说明</span>}
                <span className="search-col-action">操作</span>
              </div>

              {task.items.map((item) => {
                const inWatch = watchSet.has(item.code);
                const isFund = isFundCode(item.code);

                return (
                  <div
                    className={`search-row${hasNotes ? "" : " no-note"}${
                      freshCodes.has(item.code) ? " is-new" : ""
                    }`}
                    key={`${task.id}-${item.code}`}
                  >
                    <button
                      type="button"
                      className="search-stock-cell search-stock-button"
                      title={isFund ? "查看净值走势" : "查看K线"}
                      onClick={() => openPreview(item.code)}
                    >
                      <span className="search-stock-name">
                        {item.name || item.code}
                      </span>
                      <span className="search-stock-code">
                        {displaySearchCode(item.code)}
                      </span>
                    </button>
                    <span className="search-col-num">
                      {formatPrice(item.price, isFund)}
                    </span>
                    <span
                      className={`search-col-num ${percentClass(item.percent)}`}
                    >
                      {formatPercent(item.percent)}
                    </span>
                    <span
                      className={`search-col-num ${percentClass(
                        item.change60d
                      )}`}
                    >
                      {formatPercent(item.change60d)}
                    </span>
                    {hasNotes && (
                      <span className="match-note">{item.note}</span>
                    )}
                    <span className="search-col-action">
                      <button
                        type="button"
                        className="search-add-icon search-chart-icon"
                        title="查看K线"
                        aria-label={
                          isFund
                            ? `查看 ${item.code} 的净值走势`
                            : `查看 ${item.code} 的K线`
                        }
                        onClick={() => openPreview(item.code)}
                      >
                        <ChartIcon />
                      </button>
                      <button
                        type="button"
                        className={`search-add-icon${inWatch ? " added" : ""}`}
                        disabled={inWatch || addingCode === item.code}
                        title={
                          inWatch
                            ? "已在自选"
                            : addingCode === item.code
                              ? "添加中"
                              : "添加自选"
                        }
                        aria-label={
                          inWatch
                            ? `${item.code} 已在自选`
                            : `添加 ${item.code} 到自选`
                        }
                        onClick={() => void handleAdd(item)}
                      >
                        {inWatch ? <CheckIcon /> : <PlusIcon />}
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

            </div>
          </div>
        )}

        {leftVisible && rightVisible && (
          <div
            className="search-split-divider"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整左右栏宽度"
            onMouseDown={handleDividerMouseDown}
          />
        )}

        {rightVisible && previewItem && task && (
          <aside
            ref={rightPaneRef}
            className={`search-right-pane${leftVisible ? "" : " expanded"}`}
            style={
              leftVisible
                ? {
                    width:
                      rightWidth > 0
                        ? rightWidth
                        : Math.round(window.innerWidth * 0.5),
                  }
                : undefined
            }
          >
            <SearchKlinePanel
              item={previewItem}
              items={task.items}
              theme={theme}
              sessionSplit={sessionSplit}
              showBreakData={showBreakData}
              enabledMaPeriods={enabledMaPeriods}
              priceAdjust={priceAdjust}
              fundCurve={fundCurve}
              onFundCurveChange={onFundCurveChange}
              showFundStats={showFundStats}
              showVolume={showVolume}
              leftCollapsed={!leftVisible}
              onExpandLeft={() => setLeftClosed(false)}
              onSelect={(next) => openPreview(next.code)}
              onClose={() => setRightClosed(true)}
            />
          </aside>
        )}

        {!leftVisible && !rightVisible && (
          <div className="search-workspace-empty">
            <div>左右栏均已关闭</div>
            <div className="search-workspace-empty-actions">
              <button
                type="button"
                className="text-btn"
                onClick={() => setLeftClosed(false)}
              >
                展开左栏
              </button>
              {previewItem && task && (
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => setRightClosed(false)}
                >
                  展开右栏
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
