import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";

import {
  api,
  type AiSearchStep,
  type ChatSessionMessage,
  type KlineAdjust,
} from "./api";

export type ChartChatContext = {
  code: string;
  name: string;
  period: "day" | "week" | "month";
  from: string;
  to: string;
  isFund?: boolean;
  adjust?: KlineAdjust;
};

type Message = ChatSessionMessage & {
  role: "user" | "assistant";
  content: string;
  steps?: AiSearchStep[];
};

type ChartChatProps = {
  context: ChartChatContext;
  onClose: () => void;
  collapsed?: boolean;
  hideCollapsedRail?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
};

const periodLabels: Record<"day" | "week" | "month", string> = {
  day: "日K",
  week: "周K",
  month: "月K",
};

const stockSuggestions = [
  "分析当前图表的趋势、均线和成交量变化",
  "当前图表的关键支撑位和压力位在哪里？",
  "对比当前股票和自选列表中其他股票近20日表现",
];

const fundSuggestions = [
  "分析当前基金净值走势、均线和回撤风险",
  "当前区间基金的关键支撑位和压力位在哪里？",
  "对比当前基金和自选列表中其他基金近20日表现",
];

function renderMarkdown(content: string): string {
  const rendered = marked.parse(content, {
    async: false,
    breaks: true,
    gfm: true,
  });

  return DOMPurify.sanitize(String(rendered));
}

function MarkdownContent({ content }: { content: string }) {
  const html = useMemo(() => renderMarkdown(content), [content]);

  return (
    <div
      className="chat-content markdown-body"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function ChartChat({
  context,
  onClose,
  collapsed = false,
  hideCollapsedRail = false,
  onCollapsedChange,
}: ChartChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [localLoading, setLocalLoading] = useState(false);
  const [serverPending, setServerPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  // 同一股票/基金的任意周期、任意时间范围共用同一会话
  const assetCode = context.code.trim().toUpperCase();
  const contextKey = `asset:${assetCode}`;
  const contextKeyRef = useRef(contextKey);
  const requestVersionRef = useRef(0);

  contextKeyRef.current = contextKey;

  const loading = localLoading || serverPending;
  const suggestions = context.isFund ? fundSuggestions : stockSuggestions;

  useEffect(() => {
    let cancelled = false;
    requestVersionRef.current += 1;
    const version = requestVersionRef.current;
    setMessages([]);
    setServerPending(false);
    setLocalLoading(false);
    setInput("");
    setError(null);

    api
      .getChartSession(contextKey)
      .then((response) => {
        if (cancelled || requestVersionRef.current !== version) {
          return;
        }

        if (contextKeyRef.current !== contextKey) {
          return;
        }

        setMessages(response.session.messages);
        setServerPending(response.session.pending);
      })
      .catch(() => {
        // 读取会话失败时从空对话开始
      });

    return () => {
      cancelled = true;
    };
  }, [contextKey]);


  useEffect(() => {
    if (!serverPending || localLoading) {
      return;
    }

    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled) {
        return;
      }

      api
        .getChartSession(contextKey)
        .then((response) => {
          if (cancelled || contextKeyRef.current !== contextKey) {
            return;
          }

          setMessages(response.session.messages);
          setServerPending(response.session.pending);
        })
        .catch(() => {
          // 轮询失败时继续等待
        });
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [serverPending, localLoading, contextKey]);

  useEffect(() => {
    const body = bodyRef.current;

    if (body) {
      body.scrollTop = body.scrollHeight;
    }
  }, [messages, loading]);

  async function send(text: string) {
    const question = text.trim();

    if (!question || loading) {
      return;
    }

    const requestKey = contextKey;
    const requestContext = context;
    const versionBefore = requestVersionRef.current;
    const nextMessages: Message[] = [
      ...messages,
      { role: "user", content: question },
    ];
    setMessages(nextMessages);
    setInput("");
    setError(null);
    setLocalLoading(true);

    try {
      const result = await api.chartChat({
        code: requestContext.code,
        name: requestContext.name,
        period: requestContext.period,
        adjust: context.adjust ?? "none",
        from: requestContext.from,
        to: requestContext.to,
        messages: nextMessages.map(({ role, content }) => ({ role, content })),
        sessionKey: requestKey,
        assetType: requestContext.isFund ? "fund" : "stock",
      });

      if (
        contextKeyRef.current === requestKey &&
        requestVersionRef.current === versionBefore
      ) {
        setMessages((previous) => [
          ...previous,
          { role: "assistant", content: result.answer, steps: result.steps },
        ]);
        setServerPending(false);
      }
    } catch (requestError) {
      if (
        contextKeyRef.current === requestKey &&
        requestVersionRef.current === versionBefore
      ) {
        setError(
          requestError instanceof Error ? requestError.message : "AI 分析失败"
        );

        api
          .getChartSession(requestKey)
          .then((response) => {
            if (
              contextKeyRef.current === requestKey &&
              requestVersionRef.current === versionBefore
            ) {
              setMessages(response.session.messages);
              setServerPending(false);
            }
          })
          .catch(() => undefined);
      }
    } finally {
      if (contextKeyRef.current === requestKey) {
        setLocalLoading(false);
      }
    }
  }

  async function handleClear(closeAfter = false) {
    requestVersionRef.current += 1;
    const key = contextKey;
    setMessages([]);
    setInput("");
    setError(null);
    setLocalLoading(false);
    setServerPending(false);

    try {
      await api.deleteChartSession(key);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "清空对话失败"
      );
    }

    if (closeAfter) {
      onClose();
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(input);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void send(input);
    }
  }

  const updateCollapsed = (next: boolean) => {
    onCollapsedChange?.(next);
  };

  if (collapsed) {
    if (hideCollapsedRail) {
      return null;
    }
    return (
      <aside className="chart-chat collapsed">
        <button
          type="button"
          className="chat-expand-vertical"
          title="展开 AI 分析"
          onClick={() => updateCollapsed(false)}
        >
          AI 分析
        </button>
      </aside>
    );
  }

  return (
    <aside className="chart-chat">
      <div className="chat-head">
        <div>
          <h3>AI 图表分析</h3>
          <div className="chat-context">
            {context.name} {context.code} ·{" "}
            {context.isFund ? "净值走势" : periodLabels[context.period]} ·{" "}
            {context.from || "最早"} 至 {context.to || "最新"}
          </div>
        </div>
        <div className="chat-head-actions">
          <button
            type="button"
            className="text-btn"
            title="清空当前对话并覆盖已保存记录"
            onClick={() => void handleClear()}
          >
            新对话
          </button>
          <button
            type="button"
            className="text-btn"
            title="删除当前对话记录并关闭面板"
            onClick={() => void handleClear(true)}
          >
            删除
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={() => updateCollapsed(true)}
          >
            收起
          </button>
          <button type="button" className="text-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>

      <div className="chat-body" ref={bodyRef}>
        {messages.length === 0 && !loading && (
          <div className="chat-empty">
            <div>
              {context.isFund
                ? "已加载当前基金净值数据，可直接提问；对话会自动保存。"
                : "已加载当前蜡烛图数据，可直接提问；对话会自动保存。"}
            </div>
            <div className="chat-tips">
              <div>例如：</div>
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="text-btn chat-suggestion"
                  onClick={() => void send(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message, index) => (
          <div
            key={`${index}-${message.role}`}
            className={`chat-msg ${message.role}`}
          >
            <div className="chat-role">
              {message.role === "user" ? "你" : "AI"}
            </div>
            {message.role === "assistant" ? (
              <MarkdownContent content={message.content} />
            ) : (
              <div className="chat-content">{message.content}</div>
            )}
            {message.steps && message.steps.length > 0 && (
              <div className="chat-steps">
                调用接口：
                {message.steps
                  .map((step) => `${step.tool}（${step.summary}）`)
                  .join("；")}
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="chat-loading">AI 正在读取图表数据并思考...</div>
        )}
        {error && <div className="form-message error">{error}</div>}
      </div>

      <form className="chat-input-area" onSubmit={handleSubmit}>
        <textarea
          className="chat-input"
          rows={2}
          value={input}
          onChange={(event) => {
            setInput(event.target.value);

            if (error) {
              setError(null);
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            context.isFund
              ? "询问当前基金，例如：分析净值趋势和回撤风险"
              : "询问当前图表，例如：分析当前趋势和支撑位"
          }
          disabled={loading}
          spellCheck={false}
        />
        <div className="chat-actions">
          <button
            type="submit"
            className="btn primary"
            disabled={loading || !input.trim()}
          >
            {loading ? "分析中..." : "发送"}
          </button>
          <span className="form-status">Enter 发送，Shift+Enter 换行</span>
        </div>
      </form>
    </aside>
  );
}
