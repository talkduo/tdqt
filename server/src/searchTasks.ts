import { randomUUID } from "node:crypto";
import { StockInputError } from "./stocks";
import { precheckSearchQuery } from "./searchGuard";

import {
  runAiSearch,
  type AiSearchItem,
  type AiSearchStep,
} from "./ai";
import { query } from "./db";

export type SearchTaskStatus = "running" | "done" | "error";

export type SearchTask = {
  id: string;
  query: string;
  status: SearchTaskStatus;
  stage: string | null;
  answer: string;
  steps: AiSearchStep[];
  items: AiSearchItem[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SearchTaskSummary = Omit<
  SearchTask,
  "answer" | "steps" | "items"
> & {
  itemCount: number;
};

export type SearchTaskEvent =
  | { type: "snapshot"; task: SearchTask }
  | { type: "stage"; stage: string | null }
  | { type: "items"; mode: "replace" | "append"; items: AiSearchItem[] }
  | { type: "steps"; steps: AiSearchStep[] }
  | { type: "done"; task: SearchTask }
  | { type: "error"; error: string };

type TaskRow = {
  id: string;
  query: string;
  status: string;
  stage: string | null;
  answer: string;
  steps: string;
  items: string;
  error: string | null;
  created_at: string;
  updated_at: string;
};

type ActiveEntry = {
  controller: AbortController;
  listeners: Set<(event: SearchTaskEvent) => void>;
  task: SearchTask;
  persistChain: Promise<void>;
};

const active = new Map<string, ActiveEntry>();
const taskIdPattern = /^[A-Za-z0-9_-]{1,80}$/;

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToTask(row: TaskRow): SearchTask {
  return {
    id: row.id,
    query: row.query,
    status:
      row.status === "done" || row.status === "error" ? row.status : "running",
    stage: row.stage,
    answer: row.answer,
    steps: parseJson<AiSearchStep[]>(row.steps, []),
    items: parseJson<AiSearchItem[]>(row.items, []),
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function saveTaskRow(task: SearchTask): Promise<void> {
  await query(
    `INSERT INTO ai_search_tasks (
       id, query, status, stage, answer, steps, items, error, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT(id) DO UPDATE SET
       query = excluded.query,
       status = excluded.status,
       stage = excluded.stage,
       answer = excluded.answer,
       steps = excluded.steps,
       items = excluded.items,
       error = excluded.error,
       updated_at = excluded.updated_at`,
    [
      task.id,
      task.query,
      task.status,
      task.stage,
      task.answer,
      JSON.stringify(task.steps),
      JSON.stringify(task.items),
      task.error,
      task.createdAt,
      task.updatedAt,
    ]
  );
}

async function markInterrupted(task: SearchTask): Promise<SearchTask> {
  const updated: SearchTask = {
    ...task,
    status: "error",
    stage: null,
    error: "任务已中断（服务重启或已取消），请重新执行",
    updatedAt: new Date().toISOString(),
  };
  await saveTaskRow(updated);
  return updated;
}

function emit(entry: ActiveEntry, event: SearchTaskEvent): void {
  for (const listener of [...entry.listeners]) {
    try {
      listener(event);
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

function queuePersist(entry: ActiveEntry): void {
  entry.persistChain = entry.persistChain
    .then(() => saveTaskRow(entry.task))
    .catch(() => {
      // 持久化失败时仍保留内存状态
    });
}

export async function listSearchTasks(): Promise<SearchTaskSummary[]> {
  const { rows } = await query<TaskRow>(
    `SELECT id, query, status, stage, answer, steps, items, error, created_at, updated_at
     FROM ai_search_tasks
     ORDER BY updated_at DESC
     LIMIT 50`
  );
  const result: SearchTaskSummary[] = [];

  for (const row of rows) {
    let task = rowToTask(row);

    if (task.status === "running" && !active.has(task.id)) {
      task = await markInterrupted(task);
    }

    result.push({
      id: task.id,
      query: task.query,
      status: task.status,
      stage: task.stage,
      error: task.error,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      itemCount: task.items.length,
    });
  }

  return result;
}

export async function getSearchTask(id: string): Promise<SearchTask | null> {
  const { rows } = await query<TaskRow>(
    `SELECT id, query, status, stage, answer, steps, items, error, created_at, updated_at
     FROM ai_search_tasks
     WHERE id = $1`,
    [id]
  );

  if (rows.length === 0) {
    return null;
  }

  let task = rowToTask(rows[0]);

  if (task.status === "running" && !active.has(task.id)) {
    task = await markInterrupted(task);
  }

  return task;
}

export async function startSearchTask(
  queryText: string,
  existingId?: string
): Promise<SearchTask> {
  const precheck = precheckSearchQuery(queryText);
  if (!precheck.allowed) {
    throw new StockInputError(precheck.reason ?? "检索条件不符合要求");
  }
  const normalizedQuery = precheck.normalizedQuery;
  const id =
    existingId && taskIdPattern.test(existingId) ? existingId : randomUUID();
  const previous = active.get(id);

  if (previous) {
    active.delete(id);
    previous.controller.abort();
    previous.listeners.clear();
  }

  const now = new Date().toISOString();
  const task: SearchTask = {
    id,
    query: normalizedQuery,
    status: "running",
    stage: "任务已创建，准备开始...",
    answer: "",
    steps: [],
    items: [],
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  const entry: ActiveEntry = {
    controller: new AbortController(),
    listeners: new Set(),
    task,
    persistChain: Promise.resolve(),
  };
  active.set(id, entry);
  await saveTaskRow(task);

  void runAiSearch(normalizedQuery, {
    signal: entry.controller.signal,
    onStage: (stage) => {
      if (active.get(id) !== entry) {
        return;
      }

      entry.task.stage = stage;
      entry.task.updatedAt = new Date().toISOString();
      queuePersist(entry);
      emit(entry, { type: "stage", stage });
    },
    onItems: (items, mode) => {
      if (active.get(id) !== entry) {
        return;
      }

      if (mode === "replace") {
        entry.task.items = items.slice(0, 5000);
      } else {
        const merged = new Map<string, AiSearchItem>();

        for (const item of entry.task.items) {
          merged.set(item.code, item);
        }

        for (const item of items) {
          merged.set(item.code, item);
        }

        entry.task.items = [...merged.values()].slice(0, 5000);
      }

      entry.task.updatedAt = new Date().toISOString();
      queuePersist(entry);
      emit(entry, { type: "items", mode, items: items.slice(0, 5000) });
    },
    onSteps: (steps) => {
      if (active.get(id) !== entry) {
        return;
      }

      entry.task.steps = steps;
      entry.task.updatedAt = new Date().toISOString();
      queuePersist(entry);
      emit(entry, { type: "steps", steps });
    },
  })
    .then(async (result) => {
      if (active.get(id) !== entry) {
        return;
      }

      entry.task.status = "done";
      entry.task.stage = null;
      entry.task.answer = result.answer;
      entry.task.items = result.items.slice(0, 5000);
      entry.task.steps = result.steps;
      entry.task.error = null;
      entry.task.updatedAt = new Date().toISOString();
      await entry.persistChain.catch(() => undefined);
      await saveTaskRow(entry.task);
      const finalTask = { ...entry.task };
      emit(entry, { type: "done", task: finalTask });
      active.delete(id);
      entry.listeners.clear();
    })
    .catch(async (error: unknown) => {
      if (active.get(id) !== entry) {
        return;
      }

      const message =
        error instanceof Error ? error.message : "AI 检索执行失败";

      if (entry.controller.signal.aborted) {
        active.delete(id);
        entry.listeners.clear();
        return;
      }

      entry.task.status = "error";
      entry.task.stage = null;
      entry.task.error = message;
      entry.task.updatedAt = new Date().toISOString();
      await entry.persistChain.catch(() => undefined);
      await saveTaskRow(entry.task);
      emit(entry, { type: "error", error: message });
      active.delete(id);
      entry.listeners.clear();
    });

  return task;
}

export async function deleteSearchTask(id: string): Promise<void> {
  const entry = active.get(id);

  if (entry) {
    active.delete(id);
    entry.controller.abort();
    emit(entry, { type: "error", error: "任务已删除" });
    entry.listeners.clear();
  }

  await query("DELETE FROM ai_search_tasks WHERE id = $1", [id]);
}

export async function subscribeSearchTask(
  id: string,
  listener: (event: SearchTaskEvent) => void
): Promise<{ unsubscribe: () => void; terminal: boolean }> {
  const task = await getSearchTask(id);

  if (!task) {
    listener({ type: "error", error: "检索任务不存在" });
    return { unsubscribe: () => undefined, terminal: true };
  }

  listener({ type: "snapshot", task });
  const entry = active.get(id);

  if (task.status !== "running" || !entry) {
    return { unsubscribe: () => undefined, terminal: true };
  }

  entry.listeners.add(listener);
  return {
    unsubscribe: () => {
      entry.listeners.delete(listener);
    },
    terminal: false,
  };
}
