import { useState, type FormEvent } from "react";

import { api, type AiSearchItem, type AiSearchResult } from "./api";

type SearchPageProps = {
  existingCodes: string[];
  onWatchAdded: () => void;
  onOpenSettings: () => void;
};

const examples = [
  "2个月涨跌幅在 2% 到 3% 之间，且近 2 个月日K线价格中存在 9.143 和 9.168 的股票",
  "今日涨幅在 3% 到 7% 之间且换手率大于 5% 的股票，排除 ST",
  "市盈率 10 到 20、总市值大于 500 亿的股票",
];

function formatPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "--";
  }

  return value.toFixed(value < 10 ? 3 : 2);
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
  onWatchAdded,
  onOpenSettings,
}: SearchPageProps) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiSearchResult | null>(null);
  const [addedCodes, setAddedCodes] = useState<Set<string>>(new Set());
  const [addingCode, setAddingCode] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);

  const watchSet = new Set<string>([...existingCodes, ...addedCodes]);
  const hasNotes = Boolean(
    result?.items.some((item) => Boolean(item.note && item.note.trim()))
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (loading) {
      return;
    }

    const text = query.trim();

    if (!text) {
      setError("请输入检索需求");
      return;
    }

    setLoading(true);
    setError(null);
    setAddError(null);
    setResult(null);

    try {
      const data = await api.aiSearch(text);
      setResult(data);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "AI 检索失败"
      );
    } finally {
      setLoading(false);
    }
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
    <div className="search-page">
      <section className="settings-section">
        <div className="section-head">
          <h2>AI 检索</h2>
          <span className="section-hint">
            用自然语言描述需求，AI 会调用内置行情、K线与筛选接口检索股票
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
            placeholder="例如：2个月涨跌幅在 2% 到 3% 之间，且近 2 个月 K 线价格中存在 9.143 和 9.168 的股票"
            spellCheck={false}
            disabled={loading}
          />

          <div className="ai-form-actions">
            <button type="submit" className="btn primary" disabled={loading}>
              {loading ? "检索中..." : "开始检索"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setQuery("");
                setResult(null);
                setError(null);
                setAddError(null);
              }}
              disabled={loading}
            >
              清空
            </button>
            {loading && (
              <span className="form-status">
                AI 正在分析需求并调用内置接口，可能需要十余秒
              </span>
            )}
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
                disabled={loading}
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

      {result && (
        <section className="settings-section search-results-section">
          <div className="section-head">
            <h2>匹配股票</h2>
            <span className="section-hint">共 {result.items.length} 只</span>
            {addError && (
              <span className="form-message error">{addError}</span>
            )}
          </div>

          {result.items.length === 0 ? (
            <div className="settings-empty">未找到匹配的股票</div>
          ) : (
            <div className="search-list">
              <div
                className={`search-row search-head-row${
                  hasNotes ? "" : " no-note"
                }`}
              >
                <span>股票</span>
                <span className="search-col-num">最新价</span>
                <span className="search-col-num">涨跌幅</span>
                <span className="search-col-num">近60日</span>
                {hasNotes && <span>匹配说明</span>}
                <span className="search-col-action">操作</span>
              </div>

              {result.items.map((item) => {
                const inWatch = watchSet.has(item.code);

                return (
                  <div
                    className={`search-row${hasNotes ? "" : " no-note"}`}
                    key={item.code}
                  >
                    <div className="search-stock-cell">
                      <div className="search-stock-name">
                        {item.name || item.code}
                      </div>
                      <div className="search-stock-code">{item.code}</div>
                    </div>
                    <span className="search-col-num">
                      {formatPrice(item.price)}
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
                          inWatch ? `${item.code} 已在自选` : `添加 ${item.code} 到自选`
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
  );
}
