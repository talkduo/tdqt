import type { AiSearchStep } from "./ai";
import { query } from "./db";

export type StoredChatMessage = {
  role: "user" | "assistant";
  content: string;
  steps?: AiSearchStep[];
};

export type ChartSessionMeta = {
  code: string;
  name: string;
  period: string;
  from: string | null;
  to: string | null;
};

export type ChartChatSession = ChartSessionMeta & {
  key: string;
  messages: StoredChatMessage[];
  pending: boolean;
  updatedAt: string;
};

type SessionRow = {
  context_key: string;
  code: string;
  name: string;
  period: string;
  range_from: string | null;
  range_to: string | null;
  messages: string;
  pending: number;
  updated_at: string;
};

function parseMessages(raw: string): StoredChatMessage[] {
  try {
    const parsed = JSON.parse(raw) as unknown;

    if (!Array.isArray(parsed)) {
      return [];
    }

    const messages: StoredChatMessage[] = [];

    for (const item of parsed) {
      if (!item || typeof item !== "object") {
        continue;
      }

      const record = item as {
        role?: unknown;
        content?: unknown;
        steps?: unknown;
      };
      const role = record.role === "assistant" ? "assistant" : "user";
      const content =
        typeof record.content === "string" ? record.content : "";

      if (!content) {
        continue;
      }

      messages.push({
        role,
        content,
        ...(Array.isArray(record.steps) && record.steps.length > 0
          ? { steps: record.steps as AiSearchStep[] }
          : {}),
      });
    }

    return messages;
  } catch {
    return [];
  }
}

function rowToSession(row: SessionRow): ChartChatSession {
  return {
    key: row.context_key,
    code: row.code,
    name: row.name,
    period: row.period,
    from: row.range_from,
    to: row.range_to,
    messages: parseMessages(row.messages),
    pending: Number(row.pending) === 1,
    updatedAt: row.updated_at,
  };
}

function mergeTurnSteps(
  existing: StoredChatMessage[],
  turns: Array<{ role: "user" | "assistant"; content: string }>
): StoredChatMessage[] {
  return turns.map((turn, index) => {
    const previous = existing[index];

    if (
      previous &&
      previous.role === turn.role &&
      previous.content === turn.content &&
      previous.steps &&
      previous.steps.length > 0
    ) {
      return { ...turn, steps: previous.steps };
    }

    return { ...turn };
  });
}

export async function getChatSession(
  key: string
): Promise<ChartChatSession | null> {
  const { rows } = await query<SessionRow>(
    `SELECT context_key, code, name, period, range_from, range_to, messages, pending, updated_at
     FROM chart_chat_sessions
     WHERE context_key = $1`,
    [key]
  );

  return rows.length > 0 ? rowToSession(rows[0]) : null;
}

export async function beginChatSession(
  key: string,
  meta: ChartSessionMeta,
  turns: Array<{ role: "user" | "assistant"; content: string }>
): Promise<void> {
  const existing = await getChatSession(key);
  const messages = mergeTurnSteps(existing?.messages ?? [], turns);
  const now = new Date().toISOString();

  await query(
    `INSERT INTO chart_chat_sessions (
       context_key, code, name, period, range_from, range_to, messages, pending, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8)
     ON CONFLICT(context_key) DO UPDATE SET
       code = excluded.code,
       name = excluded.name,
       period = excluded.period,
       range_from = excluded.range_from,
       range_to = excluded.range_to,
       messages = excluded.messages,
       pending = 1,
       updated_at = excluded.updated_at`,
    [
      key,
      meta.code,
      meta.name,
      meta.period,
      meta.from,
      meta.to,
      JSON.stringify(messages),
      now,
    ]
  );
}

export async function completeChatSession(
  key: string,
  turns: Array<{ role: "user" | "assistant"; content: string }>,
  answer: string,
  steps: AiSearchStep[]
): Promise<void> {
  const existing = await getChatSession(key);

  if (!existing) {
    // 会话已被用户删除，不再回写
    return;
  }

  const messages: StoredChatMessage[] = [
    ...mergeTurnSteps(existing.messages, turns),
    {
      role: "assistant",
      content: answer,
      ...(steps.length > 0 ? { steps } : {}),
    },
  ];

  await query(
    `UPDATE chart_chat_sessions
     SET messages = $1, pending = 0, updated_at = $2
     WHERE context_key = $3`,
    [JSON.stringify(messages), new Date().toISOString(), key]
  );
}

export async function failChatSession(key: string): Promise<void> {
  await query(
    `UPDATE chart_chat_sessions
     SET pending = 0, updated_at = $1
     WHERE context_key = $2`,
    [new Date().toISOString(), key]
  );
}

export async function deleteChatSession(key: string): Promise<void> {
  await query("DELETE FROM chart_chat_sessions WHERE context_key = $1", [key]);
}
