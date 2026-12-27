import { StockInputError } from "../stocks";
import { runCodeTemplate } from "./codeSandbox";
import type {
  WorkflowExecutionHooks,
  WorkflowExecutionResult,
  WorkflowPlan,
  WorkflowRow,
  WorkflowStep,
  WorkflowStepSummary,
} from "./types";

export const workflowBuiltinOps = [
  "filter",
  "sort",
  "limit",
  "select",
  "code",
  "code_template",
] as const;

export const maxWorkflowRows = 5000;

type FilterCondition = {
  field: string;
  op?: string;
  value?: unknown;
};

function resolveTemplateString(
  text: string,
  variables: Record<string, unknown>
): unknown {
  const exact = text.match(/^\$\{([A-Za-z0-9_.-]+)\}$/);

  if (exact) {
    const key = exact[1];
    return Object.prototype.hasOwnProperty.call(variables, key)
      ? variables[key]
      : text;
  }

  return text.replace(/\$\{([A-Za-z0-9_.-]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(variables, key)
      ? String(variables[key])
      : match
  );
}

export function resolveWorkflowVariables(
  value: unknown,
  variables: Record<string, unknown>
): unknown {
  if (typeof value === "string") {
    return resolveTemplateString(value, variables);
  }

  if (Array.isArray(value)) {
    return value.map((item) => resolveWorkflowVariables(item, variables));
  }

  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};

    for (const [key, item] of Object.entries(
      value as Record<string, unknown>
    )) {
      output[key] = resolveWorkflowVariables(item, variables);
    }

    return output;
  }

  return value;
}

export function validateWorkflowPlan(
  plan: unknown,
  allowedToolOps: string[]
): WorkflowPlan {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    throw new StockInputError("工作流必须是 JSON 对象");
  }

  const record = plan as Record<string, unknown>;
  const version = Number(record.version ?? 1);

  if (version !== 1) {
    throw new StockInputError("工作流 version 目前只支持 1");
  }

  const rawSteps = record.steps;

  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new StockInputError("工作流 steps 必须是非空数组");
  }

  if (rawSteps.length > 10) {
    throw new StockInputError("工作流步骤数量不能超过 10 步");
  }

  const allowed = new Set([...allowedToolOps, ...workflowBuiltinOps]);
  const stepIds = new Set<string>();
  const steps: WorkflowStep[] = [];
  let previousId = "";

  for (const rawStep of rawSteps) {
    if (!rawStep || typeof rawStep !== "object" || Array.isArray(rawStep)) {
      throw new StockInputError("工作流步骤必须是对象");
    }

    const stepRecord = rawStep as Record<string, unknown>;
    const id = String(stepRecord.id ?? "").trim();
    const op = String(stepRecord.op ?? "").trim();

    if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new StockInputError("工作流步骤 id 必须由字母/数字/下划线/短横线组成");
    }

    if (stepIds.has(id)) {
      throw new StockInputError(`工作流步骤 id 重复：${id}`);
    }

    if (!allowed.has(op)) {
      throw new StockInputError(`工作流不支持算子：${op}`);
    }

    if (op === "code" && typeof stepRecord.code !== "string") {
      throw new StockInputError(`步骤 ${id} 使用 code 算子时必须提供 code 字符串`);
    }

    const argsRaw = stepRecord.args;
    const args =
      argsRaw && typeof argsRaw === "object" && !Array.isArray(argsRaw)
        ? (argsRaw as Record<string, unknown>)
        : {};
    const fromRaw =
      typeof stepRecord.from === "string" ? stepRecord.from.trim() : "";

    if (fromRaw && !stepIds.has(fromRaw)) {
      throw new StockInputError(`步骤 ${id} 的 from 引用了不存在的步骤：${fromRaw}`);
    }

    if (
      ["filter", "sort", "limit", "select", "code"].includes(op) &&
      !fromRaw &&
      !previousId
    ) {
      throw new StockInputError(`步骤 ${id} 缺少输入数据来源 from`);
    }

    steps.push({
      id,
      op,
      ...(fromRaw ? { from: fromRaw } : {}),
      args,
      ...(typeof stepRecord.code === "string" ? { code: stepRecord.code } : {}),
      ...(typeof stepRecord.description === "string"
        ? { description: stepRecord.description }
        : {}),
      ...(typeof stepRecord.templateName === "string"
        ? { templateName: stepRecord.templateName }
        : {}),
      ...(typeof stepRecord.templateDescription === "string"
        ? { templateDescription: stepRecord.templateDescription }
        : {}),
    });
    stepIds.add(id);
    previousId = id;
  }

  const outputRaw = record.output;
  const output =
    outputRaw && typeof outputRaw === "object" && !Array.isArray(outputRaw)
      ? (outputRaw as Record<string, unknown>)
      : {};
  const outputFrom =
    typeof output.from === "string" ? output.from.trim() : "";

  if (outputFrom && !stepIds.has(outputFrom)) {
    throw new StockInputError(`工作流 output.from 引用了不存在的步骤：${outputFrom}`);
  }

  const variablesRaw = record.variables;
  const variables =
    variablesRaw && typeof variablesRaw === "object" && !Array.isArray(variablesRaw)
      ? (variablesRaw as Record<string, unknown>)
      : {};

  return {
    version: 1,
    ...(typeof record.template === "string" ? { template: record.template } : {}),
    variables,
    steps,
    output: {
      ...(outputFrom ? { from: outputFrom } : {}),
      ...(output.limit !== undefined
        ? {
            limit: Math.min(
              maxWorkflowRows,
              Math.max(1, Math.floor(Number(output.limit) || maxWorkflowRows))
            ),
          }
        : {}),
    },
  };
}

function toComparableNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function compareField(value: unknown, op: string, expected: unknown): boolean {
  if (op === "exists") {
    return expected === false ? value === null || value === undefined : value !== null && value !== undefined;
  }

  if (op === "truthy") {
    return Boolean(value);
  }

  if (op === "falsey") {
    return !value;
  }

  if (op === "eq") {
    const left = toComparableNumber(value);
    const right = toComparableNumber(expected);
    if (left !== null && right !== null) {
      return left === right;
    }
    return String(value ?? "") === String(expected ?? "");
  }

  if (op === "ne") {
    return !compareField(value, "eq", expected);
  }

  if (op === "contains") {
    if (Array.isArray(value)) {
      return value.some((item) => String(item) === String(expected));
    }
    return String(value ?? "").includes(String(expected ?? ""));
  }

  if (op === "in" || op === "notIn") {
    const list = Array.isArray(expected) ? expected : [expected];
    const hit = list.some((item) =>
      compareField(value, "eq", typeof item === "string" ? item : item)
    );
    return op === "in" ? hit : !hit;
  }

  const left = toComparableNumber(value);
  const right = toComparableNumber(expected);

  if (left === null || right === null) {
    return false;
  }

  if (op === "gt") return left > right;
  if (op === "gte") return left >= right;
  if (op === "lt") return left < right;
  if (op === "lte") return left <= right;
  if (op === "between") {
    return false;
  }

  throw new StockInputError(`filter 不支持比较操作：${op}`);
}

function applyFilter(rows: WorkflowRow[], args: Record<string, unknown>): WorkflowRow[] {
  const rawConditions = Array.isArray(args.conditions)
    ? args.conditions
    : Array.isArray(args.where)
      ? args.where
      : [];

  if (rawConditions.length === 0) {
    return rows;
  }

  const conditions: FilterCondition[] = rawConditions.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new StockInputError("filter 条件必须是对象");
    }

    const record = raw as Record<string, unknown>;
    return {
      field: String(record.field ?? ""),
      op: String(record.op ?? "eq"),
      value: record.value,
    };
  });

  for (const condition of conditions) {
    if (!condition.field) {
      throw new StockInputError("filter 条件缺少 field");
    }
  }

  return rows.filter((row) =>
    conditions.every((condition) =>
      compareField(row[condition.field], condition.op ?? "eq", condition.value)
    )
  );
}

function applySort(rows: WorkflowRow[], args: Record<string, unknown>): WorkflowRow[] {
  const rawBy = args.by ?? args.field;

  if (Array.isArray(rawBy)) {
    const specs = rawBy.map((item) => String(item));

    return [...rows].sort((left, right) => {
      for (const field of specs) {
        const a = toComparableNumber(left[field]);
        const b = toComparableNumber(right[field]);
        if (a !== null && b !== null && a !== b) {
          const order = args.order === "asc" ? a - b : b - a;
          return order;
        }
        const sa = String(left[field] ?? "");
        const sb = String(right[field] ?? "");
        if (sa !== sb) {
          return args.order === "asc"
            ? sa.localeCompare(sb)
            : sb.localeCompare(sa);
        }
      }
      return 0;
    });
  }

  const field = String(rawBy ?? "");

  if (!field) {
    return rows;
  }

  const direction = args.order === "asc" ? 1 : -1;

  return [...rows].sort((left, right) => {
    const a = toComparableNumber(left[field]);
    const b = toComparableNumber(right[field]);

    if (a === null && b === null) {
      return String(left.code ?? "").localeCompare(String(right.code ?? ""));
    }

    if (a === null) return 1;
    if (b === null) return -1;
    return (a - b) * direction;
  });
}

export async function executeWorkflowPlan(
  planInput: WorkflowPlan,
  hooks: WorkflowExecutionHooks
): Promise<WorkflowExecutionResult> {
  const allowedInclude = planInput.steps.map((step) => step.op);
  void allowedInclude;
  const variables = resolveWorkflowVariables(
    planInput.variables ?? {},
    {}
  ) as Record<string, unknown>;
  const resolvedVariables: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(variables)) {
    resolvedVariables[key] = resolveWorkflowVariables(value, resolvedVariables);
  }

  const datasets = new Map<string, WorkflowRow[]>();
  const summaries: WorkflowStepSummary[] = [];
  let previousRows: WorkflowRow[] = [];
  let lastStepId = "";

  const checkAborted = () => {
    if (hooks.signal?.aborted) {
      throw new StockInputError("检索任务已取消");
    }
  };

  for (let index = 0; index < planInput.steps.length; index += 1) {
    checkAborted();
    const step = planInput.steps[index];
    const label = step.description || step.op;
    hooks.onStage?.(`执行工作流步骤 ${index + 1}/${planInput.steps.length}：${label}`);

    const resolvedArgs = (resolveWorkflowVariables(
      step.args ?? {},
      resolvedVariables
    ) ?? {}) as Record<string, unknown>;
    const sourceId = step.from ?? lastStepId;
    const inputRows = sourceId ? datasets.get(sourceId) ?? [] : previousRows;
    let rows: WorkflowRow[] = [];
    let summary = "";

    if (step.op === "filter") {
      rows = applyFilter(inputRows, resolvedArgs);
      summary = `条件过滤 ${inputRows.length} -> ${rows.length} 条`;
    } else if (step.op === "sort") {
      rows = applySort(inputRows, resolvedArgs);
      summary = `排序 ${rows.length} 条（${String(resolvedArgs.by ?? resolvedArgs.field ?? "")} ${resolvedArgs.order === "asc" ? "升序" : "降序"}）`;
    } else if (step.op === "limit") {
      const limit = Math.max(
        1,
        Math.min(maxWorkflowRows, Math.floor(Number(resolvedArgs.limit ?? resolvedArgs.value ?? 100)))
      );
      rows = inputRows.slice(0, limit);
      summary = `截取前 ${rows.length} 条`;
    } else if (step.op === "select") {
      const fields = Array.isArray(resolvedArgs.fields)
        ? resolvedArgs.fields.map((item) => String(item))
        : [];
      rows = inputRows.map((row) => {
        const next: WorkflowRow = {};
        for (const field of fields) {
          next[field] = row[field];
        }
        return next;
      });
      summary = `选择字段 ${fields.join(",") || "-"}`;
    } else if (step.op === "code") {
      const code = step.code || String(resolvedArgs.code ?? "");
      rows = runCodeTemplate(code, inputRows, resolvedArgs);
      summary = `代码模板运算 ${inputRows.length} -> ${rows.length} 条`;
    } else {
      const result = await hooks.runOperation(
        step.op,
        resolvedArgs,
        inputRows,
        step
      );
      rows = result.rows ?? [];
      summary = result.summary;
    }

    datasets.set(step.id, rows);
    previousRows = rows;
    lastStepId = step.id;
    summaries.push({
      id: step.id,
      op: step.op,
      summary,
      rowCount: rows.length,
    });
    hooks.onStep?.([...summaries]);
  }

  const outputStepId = planInput.output?.from || lastStepId;
  let outputRows = datasets.get(outputStepId) ?? previousRows;
  const outputLimit = planInput.output?.limit ?? maxWorkflowRows;
  outputRows = outputRows.slice(0, Math.min(maxWorkflowRows, outputLimit));

  return {
    rows: outputRows,
    steps: summaries,
    plan: planInput,
  };
}
