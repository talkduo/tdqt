import { useCallback, useEffect, useState, type FormEvent } from "react";

import {
  api,
  type AlertDirection,
  type AlertEvent,
  type AlertRule,
  type MailSettings,
  type QuoteSourceItem,
} from "./api";

type FormMessage = { type: "ok" | "error"; text: string };

type SettingsSectionId =
  | "quoteSources"
  | "ai"
  | "mail"
  | "alerts"
  | "events";

type MailForm = {
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  fromName: string;
  fromEmail: string;
  recipientsText: string;
};

const QUOTE_REFRESH_OPTIONS = [
  { value: 500, label: "0.5 秒 / 次" },
  { value: 1000, label: "1 秒 / 次" },
  { value: 2000, label: "2 秒 / 次" },
  { value: 3000, label: "3 秒 / 次" },
  { value: 5000, label: "5 秒 / 次" },
];

const emptyForm: MailForm = {
  smtpHost: "",
  smtpPort: "465",
  smtpSecure: true,
  smtpUser: "",
  smtpPassword: "",
  fromName: "TDQT",
  fromEmail: "",
  recipientsText: "",
};

function formatPrice(value: number): string {
  return value.toFixed(value < 10 ? 3 : 2);
}

function formatTime(iso: string | null): string {
  if (!iso) {
    return "--";
  }

  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  return date.toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
}

function directionText(direction: AlertDirection): string {
  return direction === "above" ? "高于等于" : "低于等于";
}

function fillForm(settings: MailSettings): MailForm {
  return {
    smtpHost: settings.smtpHost,
    smtpPort: String(settings.smtpPort),
    smtpSecure: settings.smtpSecure,
    smtpUser: settings.smtpUser,
    smtpPassword: "",
    fromName: settings.fromName || "TDQT",
    fromEmail: settings.fromEmail,
    recipientsText: settings.recipients.join("\n"),
  };
}

export function SettingsPage() {
  const [activeSection, setActiveSection] =
    useState<SettingsSectionId>("quoteSources");
  const [mail, setMail] = useState<MailSettings | null>(null);
  const [form, setForm] = useState<MailForm>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState<FormMessage | null>(null);

  const [alerts, setAlerts] = useState<AlertRule[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [ruleMessage, setRuleMessage] = useState<FormMessage | null>(null);

  const [aiBaseUrl, setAiBaseUrl] = useState("");
  const [aiModel, setAiModel] = useState("");
  const [aiKey, setAiKey] = useState("");
  const [aiKeyMask, setAiKeyMask] = useState("");
  const [aiHasKey, setAiHasKey] = useState(false);
  const [aiConfigured, setAiConfigured] = useState(false);
  const [aiSaving, setAiSaving] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiMessage, setAiMessage] = useState<FormMessage | null>(null);

  const [quoteSources, setQuoteSources] = useState<QuoteSourceItem[]>([]);
  const [quoteRefreshIntervalMs, setQuoteRefreshIntervalMs] = useState(1000);
  const [defaultQuoteRefreshIntervalMs, setDefaultQuoteRefreshIntervalMs] =
    useState(1000);
  const [defaultSourceOrder, setDefaultSourceOrder] = useState<string[]>([]);
  const [quoteSourceLoading, setQuoteSourceLoading] = useState(true);
  const [quoteSourceSaving, setQuoteSourceSaving] = useState(false);
  const [quoteSourceMessage, setQuoteSourceMessage] =
    useState<FormMessage | null>(null);

  const loadQuoteSources = useCallback(async () => {
    try {
      const settings = await api.getQuoteSourceSettings();
      setQuoteSources(settings.items);
      setQuoteRefreshIntervalMs(settings.refreshIntervalMs);
      setDefaultQuoteRefreshIntervalMs(settings.defaultRefreshIntervalMs);
      setDefaultSourceOrder(settings.defaultOrder);
    } catch (error) {
      setQuoteSourceMessage({
        type: "error",
        text: error instanceof Error ? error.message : "加载行情数据源失败",
      });
    } finally {
      setQuoteSourceLoading(false);
    }
  }, []);

  const loadAi = useCallback(async () => {
    try {
      const settings = await api.getAiSettings();
      setAiBaseUrl(settings.baseUrl);
      setAiModel(settings.model);
      setAiHasKey(settings.hasApiKey);
      setAiKeyMask(settings.apiKeyMask || "");
      setAiKey(settings.apiKeyMask || "");
      setAiConfigured(settings.configured);
    } catch (error) {
      setAiMessage({
        type: "error",
        text: error instanceof Error ? error.message : "加载 AI 配置失败",
      });
    }
  }, []);

  const loadMail = useCallback(async () => {
    try {
      const settings = await api.getMailSettings();
      setMail(settings);
      setForm(fillForm(settings));
    } catch (error) {
      setMessage({
        type: "error",
        text: error instanceof Error ? error.message : "加载邮箱配置失败",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadRuleData = useCallback(async () => {
    try {
      const [alertResult, eventResult] = await Promise.all([
        api.listAlerts(),
        api.listAlertEvents(),
      ]);
      setAlerts(alertResult.items);
      setEvents(eventResult.items);
    } catch (error) {
      setRuleMessage({
        type: "error",
        text: error instanceof Error ? error.message : "加载提醒数据失败",
      });
    }
  }, []);

  useEffect(() => {
    void loadMail();
    void loadAi();
    void loadQuoteSources();
    void loadRuleData();
  }, [loadMail, loadAi, loadQuoteSources, loadRuleData]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") {
        void loadRuleData();
      }
    }, 10000);

    return () => window.clearInterval(timer);
  }, [loadRuleData]);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (saving) {
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      const port = Number(form.smtpPort);
      const recipients = form.recipientsText
        .split(/[\s,;，；]+/)
        .map((item) => item.trim())
        .filter(Boolean);

      const saved = await api.saveMailSettings({
        smtpHost: form.smtpHost,
        smtpPort: Number.isFinite(port) ? port : 0,
        smtpSecure: form.smtpSecure,
        smtpUser: form.smtpUser,
        smtpPassword: form.smtpPassword || undefined,
        fromName: form.fromName,
        fromEmail: form.fromEmail,
        recipients,
      });

      setMail(saved);
      setForm((previous) => ({ ...previous, smtpPassword: "" }));
      setMessage({ type: "ok", text: saved.message || "邮箱配置已保存" });
    } catch (error) {
      setMessage({
        type: "error",
        text: error instanceof Error ? error.message : "保存失败",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    if (testing) {
      return;
    }

    setTesting(true);
    setMessage(null);

    try {
      const result = await api.testMail();
      setMessage({ type: "ok", text: result.message });
    } catch (error) {
      setMessage({
        type: "error",
        text: error instanceof Error ? error.message : "测试邮件发送失败",
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleSaveAi(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (aiSaving) {
      return;
    }

    setAiSaving(true);
    setAiMessage(null);

    try {
      const keyInput = aiKey.trim();
      const saved = await api.saveAiSettings({
        baseUrl: aiBaseUrl,
        apiKey: keyInput && !/^\*+$/.test(keyInput) ? keyInput : undefined,
        model: aiModel,
      });

      setAiBaseUrl(saved.baseUrl);
      setAiModel(saved.model);
      setAiHasKey(saved.hasApiKey);
      setAiKeyMask(saved.apiKeyMask || "");
      setAiConfigured(saved.configured);
      setAiKey(saved.apiKeyMask || "");
      setAiMessage({ type: "ok", text: saved.message || "AI 接口配置已保存" });
    } catch (error) {
      setAiMessage({
        type: "error",
        text: error instanceof Error ? error.message : "保存 AI 配置失败",
      });
    } finally {
      setAiSaving(false);
    }
  }

  async function handleTestAi() {
    if (aiTesting) {
      return;
    }

    setAiTesting(true);
    setAiMessage(null);

    try {
      const result = await api.testAi();
      setAiMessage({ type: "ok", text: result.message });
    } catch (error) {
      setAiMessage({
        type: "error",
        text: error instanceof Error ? error.message : "AI 接口测试失败",
      });
    } finally {
      setAiTesting(false);
    }
  }

  function handleMoveQuoteSource(index: number, direction: -1 | 1) {
    setQuoteSourceMessage(null);
    setQuoteSources((previous) => {
      const target = index + direction;

      if (target < 0 || target >= previous.length) {
        return previous;
      }

      const next = [...previous];
      [next[index], next[target]] = [next[target], next[index]];
      return next.map((item, itemIndex) => ({
        ...item,
        order: itemIndex + 1,
      }));
    });
  }

  function handleToggleQuoteSource(id: string, enabled: boolean) {
    setQuoteSourceMessage(null);
    setQuoteSources((previous) =>
      previous.map((item) => (item.id === id ? { ...item, enabled } : item))
    );
  }

  function handleResetQuoteSources() {
    setQuoteSourceMessage(null);
    const order =
      defaultSourceOrder.length > 0
        ? defaultSourceOrder
        : quoteSources.map((item) => item.id);
    const lookup = new Map(quoteSources.map((item) => [item.id, item]));
    const next = order
      .map((id, index) => {
        const item = lookup.get(id);
        return item ? { ...item, enabled: true, order: index + 1 } : null;
      })
      .filter((item): item is QuoteSourceItem => Boolean(item));

    setQuoteSources(next);
    setQuoteRefreshIntervalMs(defaultQuoteRefreshIntervalMs);
    setQuoteSourceMessage({
      type: "ok",
      text: "已恢复默认数据源顺序、启用状态与请求频率，点击保存配置生效",
    });
  }

  async function handleSaveQuoteSources() {
    if (quoteSourceSaving) {
      return;
    }

    setQuoteSourceSaving(true);
    setQuoteSourceMessage(null);

    try {
      const order = quoteSources.map((item) => item.id);
      const disabled = quoteSources
        .filter((item) => !item.enabled)
        .map((item) => item.id);
      const saved = await api.saveQuoteSourceSettings({
        order,
        disabled,
        refreshIntervalMs: quoteRefreshIntervalMs,
      });
      setQuoteSources(saved.items);
      setQuoteRefreshIntervalMs(saved.refreshIntervalMs);
      setDefaultQuoteRefreshIntervalMs(saved.defaultRefreshIntervalMs);
      setDefaultSourceOrder(saved.defaultOrder);
      setQuoteSourceMessage({
        type: "ok",
        text: saved.message || "行情数据源与请求频率已保存",
      });
    } catch (error) {
      setQuoteSourceMessage({
        type: "error",
        text: error instanceof Error ? error.message : "保存行情数据源失败",
      });
    } finally {
      setQuoteSourceSaving(false);
    }
  }

  async function handleToggleRule(rule: AlertRule) {
    setRuleMessage(null);

    try {
      const result = await api.updateAlert(rule.id, { enabled: !rule.enabled });
      setAlerts((previous) =>
        previous.map((item) => (item.id === rule.id ? result.item : item))
      );
    } catch (error) {
      setRuleMessage({
        type: "error",
        text: error instanceof Error ? error.message : "更新提醒规则失败",
      });
    }
  }

  async function handleRemoveRule(rule: AlertRule) {
    const confirmed = window.confirm(
      `确认删除 ${rule.name}（${rule.code}）的提醒规则？`
    );

    if (!confirmed) {
      return;
    }

    setRuleMessage(null);

    try {
      await api.removeAlert(rule.id);
      setAlerts((previous) => previous.filter((item) => item.id !== rule.id));
    } catch (error) {
      setRuleMessage({
        type: "error",
        text: error instanceof Error ? error.message : "删除提醒规则失败",
      });
    }
  }

  if (loading) {
    return <div className="settings-loading">正在加载设置...</div>;
  }

  const enabledSourceCount = quoteSources.filter((item) => item.enabled).length;

  return (
    <div className="settings-page">
      <aside className="settings-sidebar">
        <div className="settings-dashboard-head">
          <div className="settings-dashboard-title">设置中心</div>
          <div className="settings-dashboard-sub">本地配置与运行状态</div>
        </div>

        <nav className="settings-nav" aria-label="设置板块">
          <div className="settings-nav-group">数据与行情</div>
          <button
            type="button"
            className={`settings-nav-item${
              activeSection === "quoteSources" ? " active" : ""
            }`}
            aria-current={activeSection === "quoteSources" ? "page" : undefined}
            onClick={() => setActiveSection("quoteSources")}
          >
            <span className="settings-nav-label">行情数据源</span>
            <span
              className={`settings-nav-badge ${
                quoteSourceLoading
                  ? ""
                  : enabledSourceCount > 0
                    ? "ok"
                    : "warn"
              }`}
            >
              {quoteSourceLoading
                ? "加载中"
                : `${enabledSourceCount}/${quoteSources.length} 启用`}
            </span>
          </button>

          <div className="settings-nav-group">AI 与通知</div>
          <button
            type="button"
            className={`settings-nav-item${
              activeSection === "ai" ? " active" : ""
            }`}
            aria-current={activeSection === "ai" ? "page" : undefined}
            onClick={() => setActiveSection("ai")}
          >
            <span className="settings-nav-label">AI 检索设置</span>
            <span
              className={`settings-nav-badge ${aiConfigured ? "ok" : "off"}`}
            >
              {aiConfigured ? "已配置" : "未配置"}
            </span>
          </button>
          <button
            type="button"
            className={`settings-nav-item${
              activeSection === "mail" ? " active" : ""
            }`}
            aria-current={activeSection === "mail" ? "page" : undefined}
            onClick={() => setActiveSection("mail")}
          >
            <span className="settings-nav-label">邮箱通知设置</span>
            <span
              className={`settings-nav-badge ${
                mail?.configured ? "ok" : "off"
              }`}
            >
              {mail?.configured ? "已配置" : "未配置"}
            </span>
          </button>

          <div className="settings-nav-group">提醒与记录</div>
          <button
            type="button"
            className={`settings-nav-item${
              activeSection === "alerts" ? " active" : ""
            }`}
            aria-current={activeSection === "alerts" ? "page" : undefined}
            onClick={() => setActiveSection("alerts")}
          >
            <span className="settings-nav-label">价格提醒规则</span>
            <span className="settings-nav-badge">{alerts.length} 条</span>
          </button>
          <button
            type="button"
            className={`settings-nav-item${
              activeSection === "events" ? " active" : ""
            }`}
            aria-current={activeSection === "events" ? "page" : undefined}
            onClick={() => setActiveSection("events")}
          >
            <span className="settings-nav-label">触发记录</span>
            <span className="settings-nav-badge">{events.length} 条</span>
          </button>
        </nav>
      </aside>

      <div className="settings-content">
      <section
        className="settings-section"
        hidden={activeSection !== "quoteSources"}
      >
        <div className="section-head">
          <h2>行情数据源设置</h2>
          <span className="section-hint">
            按优先级依次尝试，当前数据源不可用时自动切换下一个；失败的数据源冷却 30 秒后重试
          </span>
        </div>

        <div className="quote-refresh-setting">
          <div className="quote-refresh-copy">
            <div className="quote-refresh-title">请求频率</div>
            <div className="quote-refresh-desc">
              实时行情轮询间隔，保存后立即生效；无订阅且无启用提醒时固定每 10 秒轮询一次
            </div>
          </div>
          <label className="quote-refresh-control">
            <span>实时行情</span>
            <select
              value={quoteRefreshIntervalMs}
              disabled={quoteSourceSaving || quoteSourceLoading}
              onChange={(event) => {
                setQuoteSourceMessage(null);
                setQuoteRefreshIntervalMs(Number(event.target.value));
              }}
            >
              {QUOTE_REFRESH_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
              {!QUOTE_REFRESH_OPTIONS.some(
                (option) => option.value === quoteRefreshIntervalMs
              ) && (
                <option value={quoteRefreshIntervalMs}>
                  {quoteRefreshIntervalMs} 毫秒 / 次
                </option>
              )}
            </select>
          </label>
        </div>

        {quoteSourceLoading ? (
          <div className="settings-empty">正在加载行情数据源...</div>
        ) : (
          <div className="quote-source-list">
            <div className="quote-source-head">
              <span>优先级</span>
              <span>数据源</span>
              <span>启用</span>
              <span>状态</span>
              <span>最近成功</span>
            </div>
            {quoteSources.map((item, index) => (
              <div className="quote-source-item" key={item.id}>
                <div className="quote-source-order">
                  <span>{index + 1}</span>
                  <button
                    type="button"
                    className="text-btn"
                    title="上移"
                    disabled={index === 0 || quoteSourceSaving}
                    onClick={() => handleMoveQuoteSource(index, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="text-btn"
                    title="下移"
                    disabled={
                      index === quoteSources.length - 1 || quoteSourceSaving
                    }
                    onClick={() => handleMoveQuoteSource(index, 1)}
                  >
                    ↓
                  </button>
                </div>
                <div>
                  <div className="quote-source-name">{item.name}</div>
                  <div className="quote-source-desc">{item.description}</div>
                </div>
                <label className="quote-source-toggle">
                  <input
                    type="checkbox"
                    checked={item.enabled}
                    disabled={quoteSourceSaving}
                    onChange={(event) =>
                      handleToggleQuoteSource(item.id, event.target.checked)
                    }
                  />
                  <span>启用</span>
                </label>
                <div
                  className={`quote-source-status ${
                    !item.enabled
                      ? "off"
                      : item.cooldownRemainingMs > 0
                        ? "warn"
                        : "ok"
                  }`}
                  title={
                    item.lastError ||
                    (item.lastSuccessAt
                      ? `最近成功：${formatTime(item.lastSuccessAt)}`
                      : undefined)
                  }
                >
                  {!item.enabled
                    ? "已停用"
                    : item.cooldownRemainingMs > 0
                      ? `冷却中 ${Math.ceil(item.cooldownRemainingMs / 1000)}s`
                      : "可用"}
                </div>
                <div className="quote-source-last" title={item.lastError || undefined}>
                  {item.lastSuccessAt ? formatTime(item.lastSuccessAt) : "--"}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="form-actions">
          <button
            type="button"
            className="btn primary"
            onClick={() => void handleSaveQuoteSources()}
            disabled={quoteSourceSaving || quoteSourceLoading}
          >
            {quoteSourceSaving ? "保存中" : "保存配置"}
          </button>
          <button
            type="button"
            className="btn"
            onClick={handleResetQuoteSources}
            disabled={
              quoteSourceSaving ||
              quoteSourceLoading ||
              quoteSources.length === 0
            }
          >
            恢复默认
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void loadQuoteSources()}
            disabled={quoteSourceSaving || quoteSourceLoading}
          >
            刷新状态
          </button>
          {quoteSourceMessage && (
            <span className={`form-message ${quoteSourceMessage.type}`}>
              {quoteSourceMessage.text}
            </span>
          )}
        </div>
      </section>

      <section
        className="settings-section"
        hidden={activeSection !== "ai"}
      >
        <div className="section-head">
          <h2>AI 检索设置</h2>
          <span className="section-hint">
            兼容 OpenAI Chat Completions 接口，用于「检索」页的自然语言选股
          </span>
        </div>

        <form className="settings-form" onSubmit={handleSaveAi}>
          <div className="form-grid">
            <label className="field">
              <span>接口地址（Base URL）</span>
              <input
                value={aiBaseUrl}
                onChange={(event) => setAiBaseUrl(event.target.value)}
                placeholder="例如 https://api.openai.com/v1"
                autoComplete="off"
                spellCheck={false}
              />
            </label>

            <label className="field">
              <span>模型名称</span>
              <input
                value={aiModel}
                onChange={(event) => setAiModel(event.target.value)}
                placeholder="例如 gpt-4o-mini"
                autoComplete="off"
                spellCheck={false}
              />
            </label>

            <label className="field field-wide">
              <span>API Key</span>
              <input
                type="text"
                value={aiKey}
                onChange={(event) => setAiKey(event.target.value)}
                onFocus={(event) => {
                  if (aiHasKey && aiKey === aiKeyMask) {
                    event.currentTarget.select();
                  }
                }}
                placeholder={
                  aiHasKey ? "已保存，重新输入可修改" : "请输入 API Key"
                }
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>

          <div className="form-actions">
            <button type="submit" className="btn primary" disabled={aiSaving}>
              {aiSaving ? "保存中" : "保存配置"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleTestAi()}
              disabled={aiTesting}
            >
              {aiTesting ? "测试中" : "测试连接"}
            </button>
            <span className="form-status">
              {aiConfigured ? "AI 接口已配置" : "AI 接口尚未配置"}
            </span>
            {aiMessage && (
              <span className={`form-message ${aiMessage.type}`}>
                {aiMessage.text}
              </span>
            )}
          </div>
        </form>
      </section>

      <section
        className="settings-section"
        hidden={activeSection !== "mail"}
      >
        <div className="section-head">
          <h2>邮箱通知设置</h2>
          <span className="section-hint">
            价格提醒触发后向接收邮箱发送邮件；配置保存在本地 SQLite 数据库
          </span>
        </div>

        <form className="settings-form" onSubmit={handleSave}>
          <div className="form-grid">
            <label className="field">
              <span>SMTP 服务器</span>
              <input
                value={form.smtpHost}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    smtpHost: event.target.value,
                  }))
                }
                placeholder="例如 smtp.qq.com"
                autoComplete="off"
                spellCheck={false}
              />
            </label>

            <label className="field">
              <span>端口</span>
              <input
                value={form.smtpPort}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    smtpPort: event.target.value,
                  }))
                }
                inputMode="numeric"
                placeholder="465"
                autoComplete="off"
              />
            </label>

            <label className="field">
              <span>加密方式</span>
              <select
                value={form.smtpSecure ? "ssl" : "plain"}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    smtpSecure: event.target.value === "ssl",
                  }))
                }
              >
                <option value="ssl">SSL/TLS</option>
                <option value="plain">STARTTLS 或非加密</option>
              </select>
            </label>

            <label className="field">
              <span>SMTP 账号</span>
              <input
                value={form.smtpUser}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    smtpUser: event.target.value,
                  }))
                }
                placeholder="通常是完整邮箱地址"
                autoComplete="off"
                spellCheck={false}
              />
            </label>

            <label className="field">
              <span>密码或授权码</span>
              <input
                type="password"
                value={form.smtpPassword}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    smtpPassword: event.target.value,
                  }))
                }
                placeholder={
                  mail?.hasPassword ? "已保存，留空表示不修改" : "请输入密码或授权码"
                }
                autoComplete="new-password"
              />
            </label>

            <label className="field">
              <span>发件人名称</span>
              <input
                value={form.fromName}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    fromName: event.target.value,
                  }))
                }
                placeholder="TDQT"
              />
            </label>

            <label className="field">
              <span>发件邮箱</span>
              <input
                value={form.fromEmail}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    fromEmail: event.target.value,
                  }))
                }
                placeholder="例如 notice@example.com"
                autoComplete="off"
                spellCheck={false}
              />
            </label>

            <label className="field field-wide">
              <span>接收邮箱（多个邮箱使用换行或逗号分隔）</span>
              <textarea
                rows={3}
                value={form.recipientsText}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    recipientsText: event.target.value,
                  }))
                }
                placeholder={"one@example.com\ntwo@example.com"}
                spellCheck={false}
              />
            </label>
          </div>

          <div className="form-actions">
            <button type="submit" className="btn primary" disabled={saving}>
              {saving ? "保存中" : "保存配置"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleTest()}
              disabled={testing}
            >
              {testing ? "发送中" : "发送测试邮件"}
            </button>
            <span className="form-status">
              {mail?.configured ? "邮箱已配置" : "邮箱尚未配置完整"}
            </span>
            {message && (
              <span className={`form-message ${message.type}`}>
                {message.text}
              </span>
            )}
          </div>
        </form>
      </section>

      <section
        className="settings-section"
        hidden={activeSection !== "alerts"}
      >
        <div className="section-head">
          <h2>价格提醒规则</h2>
          <span className="section-hint">
            在「行情」页选中自选股票后添加规则；触发后默认自动停用
          </span>
        </div>

        {alerts.length === 0 ? (
          <div className="settings-empty">尚未设置提醒规则</div>
        ) : (
          <div className="flat-table">
            <div className="flat-row flat-head-row">
              <span>股票</span>
              <span>条件</span>
              <span>状态</span>
              <span>最近触发</span>
              <span>操作</span>
            </div>
            {alerts.map((rule) => (
              <div className="flat-row" key={rule.id}>
                <span>
                  {rule.name} {rule.code}
                </span>
                <span>
                  {directionText(rule.direction)} {formatPrice(rule.threshold)}
                </span>
                <span className={rule.enabled ? undefined : "muted"}>
                  {rule.enabled
                    ? "启用中"
                    : rule.lastTriggeredAt
                      ? "已触发"
                      : "已停用"}
                </span>
                <span>{formatTime(rule.lastTriggeredAt)}</span>
                <span className="row-actions">
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => void handleToggleRule(rule)}
                  >
                    {rule.enabled ? "停用" : "启用"}
                  </button>
                  <button
                    type="button"
                    className="text-btn danger"
                    onClick={() => void handleRemoveRule(rule)}
                  >
                    删除
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        {ruleMessage && (
          <div className={`form-message ${ruleMessage.type}`}>
            {ruleMessage.text}
          </div>
        )}
      </section>

      <section
        className="settings-section"
        hidden={activeSection !== "events"}
      >
        <div className="section-head">
          <h2>触发记录</h2>
          <span className="section-hint">
            最近 50 条提醒触发与邮件发送结果
          </span>
        </div>

        {events.length === 0 ? (
          <div className="settings-empty">暂无触发记录</div>
        ) : (
          <div className="flat-table events-table">
            <div className="flat-row flat-head-row">
              <span>触发时间</span>
              <span>股票</span>
              <span>条件</span>
              <span>触发价</span>
              <span>邮件状态</span>
              <span>失败原因</span>
            </div>
            {events.map((event) => (
              <div className="flat-row" key={event.id}>
                <span>{formatTime(event.triggeredAt)}</span>
                <span>
                  {event.name} {event.code}
                </span>
                <span>
                  {directionText(event.direction)} {formatPrice(event.threshold)}
                </span>
                <span>{formatPrice(event.price)}</span>
                <span
                  className={event.emailStatus === "sent" ? "up" : "down"}
                >
                  {event.emailStatus === "sent" ? "已发送" : "发送失败"}
                </span>
                <span>{event.emailError || "--"}</span>
              </div>
            ))}
          </div>
        )}
      </section>
      </div>
    </div>
  );
}
