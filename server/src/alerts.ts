import nodemailer from "nodemailer";

import { query } from "./db";
import { StockUpstreamError, type QuoteResult } from "./stocks";

export type AlertDirection = "above" | "below";

export type AlertRuleRow = {
  id: number;
  code: string;
  direction: AlertDirection;
  threshold: number;
  enabled: number;
  last_triggered_at: string | null;
  created_at: string;
};

export type MailSettings = {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  fromName: string;
  fromEmail: string;
  recipients: string[];
};

type MailSettingsRow = {
  smtp_host: string;
  smtp_port: number;
  smtp_secure: number;
  smtp_user: string;
  smtp_password: string;
  from_name: string;
  from_email: string;
  recipients: string;
};

const defaultMailSettings: MailSettings = {
  smtpHost: "",
  smtpPort: 465,
  smtpSecure: true,
  smtpUser: "",
  smtpPassword: "",
  fromName: "TDQT",
  fromEmail: "",
  recipients: [],
};

function parseRecipients(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // 忽略非法 JSON，按空数组处理
  }

  return [];
}

export async function getMailSettings(): Promise<MailSettings> {
  const { rows } = await query<MailSettingsRow>(
    `SELECT smtp_host, smtp_port, smtp_secure, smtp_user, smtp_password,
            from_name, from_email, recipients
     FROM mail_settings WHERE id = 1`
  );
  const row = rows[0];

  if (!row) {
    return { ...defaultMailSettings };
  }

  return {
    smtpHost: row.smtp_host,
    smtpPort: row.smtp_port,
    smtpSecure: Boolean(row.smtp_secure),
    smtpUser: row.smtp_user,
    smtpPassword: row.smtp_password,
    fromName: row.from_name,
    fromEmail: row.from_email,
    recipients: parseRecipients(row.recipients),
  };
}

export async function saveMailSettings(settings: MailSettings): Promise<void> {
  await query(
    `INSERT INTO mail_settings (
       id, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_password,
       from_name, from_email, recipients, updated_at
     ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT(id) DO UPDATE SET
       smtp_host = excluded.smtp_host,
       smtp_port = excluded.smtp_port,
       smtp_secure = excluded.smtp_secure,
       smtp_user = excluded.smtp_user,
       smtp_password = excluded.smtp_password,
       from_name = excluded.from_name,
       from_email = excluded.from_email,
       recipients = excluded.recipients,
       updated_at = excluded.updated_at`,
    [
      settings.smtpHost.trim(),
      settings.smtpPort,
      settings.smtpSecure ? 1 : 0,
      settings.smtpUser.trim(),
      settings.smtpPassword,
      settings.fromName.trim(),
      settings.fromEmail.trim(),
      JSON.stringify(settings.recipients),
      new Date().toISOString(),
    ]
  );
}

export function isMailConfigured(settings: MailSettings): boolean {
  return Boolean(
    settings.smtpHost.trim() &&
      settings.smtpPort > 0 &&
      settings.fromEmail.trim() &&
      settings.recipients.length > 0
  );
}

export async function sendMail(
  settings: MailSettings,
  subject: string,
  text: string
): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpSecure,
    auth: settings.smtpUser
      ? { user: settings.smtpUser, pass: settings.smtpPassword }
      : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

  const from = settings.fromName
    ? `"${settings.fromName.replace(/"/g, "")}" <${settings.fromEmail}>`
    : settings.fromEmail;

  try {
    await transporter.sendMail({
      from,
      to: settings.recipients.join(", "),
      subject,
      text,
    });
  } finally {
    transporter.close();
  }
}

export async function sendTestMail(settings: MailSettings): Promise<void> {
  if (!isMailConfigured(settings)) {
    throw new StockUpstreamError("请先完善并保存 SMTP 服务器、发件邮箱和接收邮箱");
  }

  try {
    await sendMail(
      settings,
      "[TDQT] SMTP 邮箱配置测试",
      [
        "这是一封来自 TDQT（TalkDuo Quantitative Trading）的测试邮件。",
        "",
        `发送时间：${formatShanghaiTime(new Date())}`,
        "如果能收到这封邮件，说明 SMTP 配置和接收邮箱设置可用。",
      ].join("\n")
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new StockUpstreamError(`测试邮件发送失败：${message}`);
  }
}

function formatShanghaiTime(date: Date): string {
  return date.toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
}

function formatPrice(value: number): string {
  return value.toFixed(value < 10 ? 3 : 2);
}

export async function evaluateAlerts(
  quoteMap: Record<string, QuoteResult>
): Promise<void> {
  const { rows: rules } = await query<AlertRuleRow>(
    `SELECT id, code, direction, threshold, enabled, last_triggered_at, created_at
     FROM alert_rules WHERE enabled = 1 ORDER BY id ASC`
  );

  if (rules.length === 0) {
    return;
  }

  const settings = await getMailSettings();

  if (!isMailConfigured(settings)) {
    return;
  }

  for (const rule of rules) {
    const quote = quoteMap[rule.code]?.quote;

    if (!quote || !Number.isFinite(quote.now)) {
      continue;
    }

    const matched =
      rule.direction === "above"
        ? quote.now >= rule.threshold
        : quote.now <= rule.threshold;

    if (!matched) {
      continue;
    }

    const triggeredAt = new Date().toISOString();

    await query(
      `UPDATE alert_rules SET enabled = 0, last_triggered_at = $1 WHERE id = $2`,
      [triggeredAt, rule.id]
    );

    void dispatchAlert(rule, quote, settings, triggeredAt);
  }
}

async function dispatchAlert(
  rule: AlertRuleRow,
  quote: { code: string; name: string; now: number },
  settings: MailSettings,
  triggeredAt: string
): Promise<void> {
  const directionText = rule.direction === "above" ? "涨到" : "跌到";
  const conditionText = rule.direction === "above" ? "高于等于" : "低于等于";
  const subject = `TDQT 价格提醒：${quote.name} ${quote.code} ${directionText} ${formatPrice(
    rule.threshold
  )}`;
  const text = [
    `股票：${quote.name}（${quote.code}）`,
    `条件：最新价${conditionText} ${formatPrice(rule.threshold)}`,
    `触发价：${formatPrice(quote.now)}`,
    `触发时间：${formatShanghaiTime(new Date(triggeredAt))}`,
    "",
    "该提醒已自动停用，如需再次提醒请重新启用或新建规则。",
  ].join("\n");

  let emailStatus = "sent";
  let emailError: string | null = null;

  try {
    await sendMail(settings, subject, text);
  } catch (error) {
    emailStatus = "failed";
    emailError = error instanceof Error ? error.message : String(error);
  }

  try {
    await query(
      `INSERT INTO alert_events (
         rule_id, code, name, direction, threshold, price,
         email_status, email_error, triggered_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        rule.id,
        rule.code,
        quote.name,
        rule.direction,
        rule.threshold,
        quote.now,
        emailStatus,
        emailError,
        triggeredAt,
      ]
    );
  } catch (error) {
    console.error(
      `[alerts] 记录触发事件失败: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}
