import { query } from "../db";
import { StockInputError } from "../stocks";

export type SavedCodeTemplate = {
  name: string;
  description: string;
  code: string;
  params: Record<string, unknown>;
};

type TemplateRow = {
  name: string;
  description: string;
  code: string;
  params_json: string;
};

function parseParams(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function listCodeTemplates(
  limit = 20
): Promise<SavedCodeTemplate[]> {
  try {
    const { rows } = await query<TemplateRow>(
      `SELECT name, description, code, params_json
       FROM workflow_code_templates
       ORDER BY usage_count DESC, updated_at DESC
       LIMIT $1`,
      [limit]
    );
    return rows.map((row) => ({
      name: String(row.name),
      description: String(row.description),
      code: String(row.code),
      params: parseParams(String(row.params_json)),
    }));
  } catch {
    return [];
  }
}

export async function getCodeTemplate(
  name: string
): Promise<SavedCodeTemplate | null> {
  const normalized = name.trim();

  if (!normalized) {
    return null;
  }

  try {
    const { rows } = await query<TemplateRow>(
      `SELECT name, description, code, params_json
       FROM workflow_code_templates WHERE name = $1`,
      [normalized]
    );
    const row = rows[0];

    if (!row) {
      return null;
    }

    return {
      name: String(row.name),
      description: String(row.description),
      code: String(row.code),
      params: parseParams(String(row.params_json)),
    };
  } catch {
    return null;
  }
}

export async function saveCodeTemplate(
  template: SavedCodeTemplate
): Promise<void> {
  const name = template.name.trim().slice(0, 80);
  const description = template.description.trim().slice(0, 500);
  const code = template.code.trim();

  if (!name || !description || !code) {
    return;
  }

  if (code.length > 20000) {
    throw new StockInputError("代码模板长度不能超过 20000 字符");
  }

  await query(
    `INSERT INTO workflow_code_templates (name, description, code, params_json, usage_count, updated_at)
     VALUES ($1, $2, $3, $4, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(name) DO UPDATE SET
       description = excluded.description,
       code = excluded.code,
       params_json = excluded.params_json,
       usage_count = workflow_code_templates.usage_count + 1,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    [name, description, code, JSON.stringify(template.params ?? {})]
  );
}
