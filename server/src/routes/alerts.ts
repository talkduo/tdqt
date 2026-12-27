import type { FastifyInstance } from "fastify";

import {
  getMailSettings,
  isMailConfigured,
  saveMailSettings,
  sendTestMail,
  type AlertDirection,
} from "../alerts";
import { query } from "../db";
import { realtimeHub } from "../realtime";
import { normalizeStockCode, StockInputError } from "../stocks";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type MailSettingsBody = {
  smtpHost?: unknown;
  smtpPort?: unknown;
  smtpSecure?: unknown;
  smtpUser?: unknown;
  smtpPassword?: unknown;
  fromName?: unknown;
  fromEmail?: unknown;
  recipients?: unknown;
};

type AlertRuleRow = {
  id: number;
  code: string;
  name: string | null;
  direction: AlertDirection;
  threshold: number;
  enabled: number;
  last_triggered_at: string | null;
  created_at: string;
};

type AlertEventRow = {
  id: number;
  rule_id: number | null;
  code: string;
  name: string;
  direction: AlertDirection;
  threshold: number;
  price: number;
  email_status: string;
  email_error: string | null;
  triggered_at: string;
};

function serializeRule(row: AlertRuleRow) {
  return {
    id: Number(row.id),
    code: row.code,
    name: row.name || row.code,
    direction: row.direction,
    threshold: row.threshold,
    enabled: Boolean(row.enabled),
    lastTriggeredAt: row.last_triggered_at,
    createdAt: row.created_at,
  };
}

function parseDirection(value: unknown): AlertDirection {
  if (value === "above" || value === "below") {
    return value;
  }

  throw new StockInputError("提醒方向仅支持高于或低于");
}

function parseThreshold(value: unknown): number {
  const threshold = Number(value);

  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new StockInputError("提醒价格必须是大于 0 的数字");
  }

  return threshold;
}

export async function alertsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/settings/mail", async () => {
    const settings = await getMailSettings();

    return {
      smtpHost: settings.smtpHost,
      smtpPort: settings.smtpPort,
      smtpSecure: settings.smtpSecure,
      smtpUser: settings.smtpUser,
      hasPassword: Boolean(settings.smtpPassword),
      fromName: settings.fromName,
      fromEmail: settings.fromEmail,
      recipients: settings.recipients,
      configured: isMailConfigured(settings),
    };
  });

  app.put<{ Body: MailSettingsBody }>(
    "/api/settings/mail",
    async (request) => {
      const existing = await getMailSettings();
      const body = request.body ?? {};

      const smtpHost =
        typeof body.smtpHost === "string" ? body.smtpHost.trim() : "";

      if (!smtpHost) {
        throw new StockInputError("请填写 SMTP 服务器地址");
      }

      const smtpPort = Number(body.smtpPort);

      if (
        !Number.isInteger(smtpPort) ||
        smtpPort <= 0 ||
        smtpPort > 65535
      ) {
        throw new StockInputError("SMTP 端口应为 1 到 65535 的整数");
      }

      const fromEmail =
        typeof body.fromEmail === "string" ? body.fromEmail.trim() : "";

      if (!emailPattern.test(fromEmail)) {
        throw new StockInputError("发件邮箱格式不正确");
      }

      const recipientsRaw = Array.isArray(body.recipients)
        ? body.recipients
        : [];
      const recipients = recipientsRaw
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean);

      for (const recipient of recipients) {
        if (!emailPattern.test(recipient)) {
          throw new StockInputError(`接收邮箱格式不正确：${recipient}`);
        }
      }

      const smtpPassword =
        typeof body.smtpPassword === "string" && body.smtpPassword.length > 0
          ? body.smtpPassword
          : existing.smtpPassword;

      const settings = {
        smtpHost,
        smtpPort,
        smtpSecure: body.smtpSecure !== false,
        smtpUser: typeof body.smtpUser === "string" ? body.smtpUser.trim() : "",
        smtpPassword,
        fromName:
          typeof body.fromName === "string" && body.fromName.trim()
            ? body.fromName.trim()
            : "TDQT",
        fromEmail,
        recipients,
      };

      await saveMailSettings(settings);

      return {
        smtpHost: settings.smtpHost,
        smtpPort: settings.smtpPort,
        smtpSecure: settings.smtpSecure,
        smtpUser: settings.smtpUser,
        hasPassword: Boolean(settings.smtpPassword),
        fromName: settings.fromName,
        fromEmail: settings.fromEmail,
        recipients: settings.recipients,
        configured: isMailConfigured(settings),
        message: "邮箱配置已保存",
      };
    }
  );

  app.post("/api/settings/mail/test", async () => {
    const settings = await getMailSettings();
    await sendTestMail(settings);
    return { ok: true, message: "测试邮件已发送，请查收" };
  });

  app.get("/api/alerts", async () => {
    const { rows } = await query<AlertRuleRow>(
      `SELECT r.id, r.code, w.name, r.direction, r.threshold, r.enabled,
              r.last_triggered_at, r.created_at
       FROM alert_rules r
       LEFT JOIN watchlist_items w ON w.code = r.code
       ORDER BY r.id DESC`
    );

    return { items: rows.map(serializeRule) };
  });

  app.post<{ Body: { code?: unknown; direction?: unknown; threshold?: unknown } }>(
    "/api/alerts",
    async (request, reply) => {
      const body = request.body ?? {};
      const code = normalizeStockCode(
        typeof body.code === "string" ? body.code : ""
      );
      const direction = parseDirection(body.direction);
      const threshold = parseThreshold(body.threshold);

      const watch = await query<{ code: string }>(
        "SELECT code FROM watchlist_items WHERE code = $1",
        [code]
      );

      if (!watch.rows[0]) {
        throw new StockInputError("请先将该股票或基金加入自选列表");
      }

      const inserted = await query<{ id: number }>(
        `INSERT INTO alert_rules (code, direction, threshold)
         VALUES ($1, $2, $3) RETURNING id`,
        [code, direction, threshold]
      );

      const id = Number(inserted.rows[0].id);
      const created = await query<AlertRuleRow>(
        `SELECT r.id, r.code, w.name, r.direction, r.threshold, r.enabled,
                r.last_triggered_at, r.created_at
         FROM alert_rules r
         LEFT JOIN watchlist_items w ON w.code = r.code
         WHERE r.id = $1`,
        [id]
      );

      realtimeHub.kick();
      reply.code(201);
      return { item: serializeRule(created.rows[0]) };
    }
  );

  app.patch<{
    Params: { id: string };
    Body: { enabled?: unknown; threshold?: unknown; direction?: unknown };
  }>("/api/alerts/:id", async (request) => {
    const id = Number(request.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      throw new StockInputError("无效的提醒规则编号");
    }

    const existing = await query<{ id: number }>(
      "SELECT id FROM alert_rules WHERE id = $1",
      [id]
    );

    if (!existing.rows[0]) {
      throw new StockInputError("提醒规则不存在");
    }

    const body = request.body ?? {};
    const updates: string[] = [];
    const params: Array<string | number> = [];

    if (typeof body.enabled === "boolean") {
      updates.push("enabled = ?");
      params.push(body.enabled ? 1 : 0);
    }

    if (body.threshold !== undefined) {
      updates.push("threshold = ?");
      params.push(parseThreshold(body.threshold));
    }

    if (body.direction !== undefined) {
      updates.push("direction = ?");
      params.push(parseDirection(body.direction));
    }

    if (updates.length > 0) {
      await query(
        `UPDATE alert_rules SET ${updates.join(", ")} WHERE id = ?`,
        [...params, id]
      );
    }

    const updated = await query<AlertRuleRow>(
      `SELECT r.id, r.code, w.name, r.direction, r.threshold, r.enabled,
              r.last_triggered_at, r.created_at
       FROM alert_rules r
       LEFT JOIN watchlist_items w ON w.code = r.code
       WHERE r.id = $1`,
      [id]
    );

    realtimeHub.kick();
    return { item: serializeRule(updated.rows[0]) };
  });

  app.delete<{ Params: { id: string } }>(
    "/api/alerts/:id",
    async (request, reply) => {
      const id = Number(request.params.id);

      if (!Number.isInteger(id) || id <= 0) {
        throw new StockInputError("无效的提醒规则编号");
      }

      const result = await query("DELETE FROM alert_rules WHERE id = $1", [id]);

      if (!result.rowCount) {
        reply.code(404);
        return { error: "提醒规则不存在" };
      }

      return { ok: true };
    }
  );

  app.get("/api/alerts/events", async () => {
    const { rows } = await query<AlertEventRow>(
      `SELECT id, rule_id, code, name, direction, threshold, price,
              email_status, email_error, triggered_at
       FROM alert_events ORDER BY id DESC LIMIT 50`
    );

    return {
      items: rows.map((row) => ({
        id: Number(row.id),
        ruleId: row.rule_id === null ? null : Number(row.rule_id),
        code: row.code,
        name: row.name,
        direction: row.direction,
        threshold: row.threshold,
        price: row.price,
        emailStatus: row.email_status,
        emailError: row.email_error,
        triggeredAt: row.triggered_at,
      })),
    };
  });
}
