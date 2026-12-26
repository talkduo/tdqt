import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { config } from "./config";

export type QueryParam = string | number | null;

type QueryResult<T> = {
  rows: T[];
  rowCount: number;
};

let database: DatabaseSync | null = null;

export function openDatabase(): void {
  if (database) {
    return;
  }

  mkdirSync(path.dirname(config.sqlitePath), { recursive: true });
  database = new DatabaseSync(config.sqlitePath);
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA synchronous = NORMAL");
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec("PRAGMA temp_store = MEMORY");
  database.exec("PRAGMA cache_size = -8000");
  database.exec("PRAGMA mmap_size = 134217728");
  database.exec("PRAGMA foreign_keys = ON");
}

export function closeDatabase(): void {
  if (database) {
    database.close();
    database = null;
  }
}

function getDatabase(): DatabaseSync {
  if (!database) {
    throw new Error("数据库尚未初始化");
  }

  return database;
}

export function getRawDatabase(): DatabaseSync {
  return getDatabase();
}

function convertPlaceholders(
  sql: string,
  params: QueryParam[]
): { sql: string; values: QueryParam[] } {
  if (params.length === 0) {
    return { sql, values: [] };
  }

  const values: QueryParam[] = [];
  const converted = sql.replace(/\$(\d+)/g, (_match, index: string) => {
    values.push(params[Number(index) - 1] ?? null);
    return "?";
  });

  return { sql: converted, values };
}

export function execSql(sql: string): void {
  getDatabase().exec(sql);
}

export async function query<T = Record<string, unknown>>(
  sql: string,
  params: QueryParam[] = []
): Promise<QueryResult<T>> {
  const db = getDatabase();
  const normalized = convertPlaceholders(sql, params);
  const trimmed = normalized.sql.trim().toUpperCase();

  if (
    trimmed.startsWith("SELECT") ||
    trimmed.startsWith("PRAGMA") ||
    trimmed.startsWith("WITH") ||
    trimmed.includes(" RETURNING ")
  ) {
    const rows = db
      .prepare(normalized.sql)
      .all(...normalized.values) as unknown as T[];
    return { rows, rowCount: rows.length };
  }

  const result = db.prepare(normalized.sql).run(...normalized.values);
  return { rows: [], rowCount: Number(result.changes) };
}
