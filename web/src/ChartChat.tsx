import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";

import { api, type AiSearchStep, type ChartChatTurn } from "./api";

export type ChartChatContext = {
  code: string;
  name: string;
  period: "day" | "week" | "month";
  from: string;
  to: string;
};

type Message = ChartChatTurn & {
  steps?: AiSearchStep[];
};

type ChartChatProps = {
  context: ChartChatContext;
  onClose: () => void;
};

const periodLabels: Record<"day" | "week" | "month", string> = {
  day: "日K",
  week: "周K",
  month: "月K",
};

const suggestions = [
  "分析当前图表的趋势、均线和成交量变化",
  "当前图表的关键支撑位和压力位在哪里？",
  "对比当前股票和自选列表中其他股票近20日表现",
];

function getStoredWidth(): number {
  try {
    const saved = Number(window.localStorage.getItem("tdqt.chatWidth"));
    if (Number.isFinite(saved) && saved >= 320 && saved <= 760) {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }

  return 390;
}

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

export function ChartChat({ context, onClose }: ChartChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(getStoredWidth);
  const [collapsed, setCollapsed] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const contextKey = `${context.code}|${context.period}|${context.from}|${context.to}`;

  useEffect(() => {
    setMessages([]);
    setInput("");
    setError(null);
    setLoading(false);
  }, [contextKey]);

  useEffect(() => {
    try {
      window.localStorage.setItem("tdqt.chatWidth", String(width));
    } catch {
      // 忽略本地存储不可用的情况
    }
  }, [width]);

  useEffect(() => {
    const body = bodyRef.current;

    if (body) {
      body.scrollTop = body.scrollHeight;
    }
  }, [messages, loading]);

  function handleResizeStart(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;

    const handleMove = (moveEvent: MouseEvent) => {
      const next = Math.min(
        760,
        Math.max(320, startWidth + (startX - moveEvent.clientX))
      );
      setWidth(next);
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

  async function send(text: string) {
    const question = text.trim();

    if (!question || loading) {
      return;
    }

    const nextMessages: Message[] = [
      ...messages,
      { role: "user", content: question },
    ];
    setMessages(nextMessages);
    setInput("");
    setError(null);
    setLoading(true);

    try {
      const result = await api.chartChat({
        code: context.code,
        name: context.name,
        period: context.period,
        adjust: "none",
        from: context.from,
        to: context.to,
        messages: nextMessages.map(({ role, content }) => ({ role, content })),
      });

      setMessages((previous) => [
        ...previous,
        { role: "assistant", content: result.answer, steps: result.steps },
      ]);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "AI 分析失败"
      );
    } finally {
      setLoading(false);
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

  if (collapsed) {
    return (
      <aside className="chart-chat collapsed" style={{ width: 36 }}>
        <button
          type="button"
          className="chat-expand-vertical"
          title="展开 AI 分析"
          onClick={() => setCollapsed(false)}
        >
          AI 分析
        </button>
      </aside>
    );
  }

  return (
    <aside className="chart-chat" style={{ width }}>
      <div
        className="chat-resize-handle"
        role="separator"
        aria-orientation="vertical"
        title="拖动调整宽度"
        onMouseDown={handleResizeStart}
      />
      <div className="chat-head">
        <div>
          <h3>AI 图表分析</h3>
          <div className="chat-context">
            {context.name} {context.code} · {periodLabels[context.period]} ·{" "}
            {context.from} 至 {context.to}
          </div>
        </div>
        <div className="chat-head-actions">
          <button
            type="button"
            className="text-btn"
            onClick={() => setCollapsed(true)}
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
            <div>已加载当前蜡烛图数据，可直接提问。</div>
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

        {loading && <div className="chat-loading">AI 正在读取图表数据并思考...</div>}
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
          placeholder="询问当前图表，例如：分析当前趋势和支撑位"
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
