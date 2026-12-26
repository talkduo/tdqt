import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { execSql, query } from "./db";

const migrationsDir = path.resolve(__dirname, "../migrations");

export async function runMigrations(): Promise<void> {
  execSql(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )
  `);

  const applied = new Set(
    (await query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(
      (row) => row.name
    )
  );

  const files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }

    const sql = readFileSync(path.join(migrationsDir, file), "utf8");

    execSql("BEGIN");
    try {
      execSql(sql);
      await query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      execSql("COMMIT");
    } catch (error) {
      execSql("ROLLBACK");
      throw error;
    }
  }
}
