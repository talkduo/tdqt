import vm from "node:vm";

import { StockInputError } from "../stocks";
import type { WorkflowRow } from "./types";

const maxCodeLength = 20000;
const maxRows = 10000;

function sanitizeResult(value: unknown): WorkflowRow[] {
  let result: unknown = value;

  if (result && typeof result === "object" && !Array.isArray(result)) {
    const record = result as { rows?: unknown };
    if (Array.isArray(record.rows)) {
      result = record.rows;
    }
  }

  if (!Array.isArray(result)) {
    throw new StockInputError("代码模板必须返回数组或 { rows: 数组 }");
  }

  if (result.length > maxRows) {
    throw new StockInputError(`代码模板返回条数超过上限 ${maxRows}`);
  }

  const normalized = result.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new StockInputError(`代码模板返回第 ${index + 1} 条不是对象`);
    }

    try {
      return JSON.parse(JSON.stringify(item)) as WorkflowRow;
    } catch {
      throw new StockInputError(`代码模板返回第 ${index + 1} 条包含不可序列化数据`);
    }
  });

  return normalized;
}

export function runCodeTemplate(
  code: string,
  inputRows: WorkflowRow[],
  params: Record<string, unknown>
): WorkflowRow[] {
  const source = code.trim();

  if (!source) {
    throw new StockInputError("代码模板内容不能为空");
  }

  if (source.length > maxCodeLength) {
    throw new StockInputError("代码模板长度不能超过 20000 字符");
  }

  if (/\b(?:process|require|module|exports|globalThis|global|Buffer|Function|eval|import|fetch|XMLHttpRequest|WebSocket|child_process|setTimeout|setInterval)\b|\.constructor\b|__proto__/.test(source)) {
    throw new StockInputError("代码模板包含不允许的标识符或访问方式");
  }

  let rowsCopy: WorkflowRow[];
  let paramsCopy: Record<string, unknown>;
  try {
    rowsCopy = JSON.parse(JSON.stringify(inputRows)) as WorkflowRow[];
    paramsCopy = JSON.parse(JSON.stringify(params ?? {})) as Record<string, unknown>;
  } catch {
    throw new StockInputError("代码模板输入数据无法序列化");
  }

  const context = vm.createContext(
    {
      console: { log: () => undefined, warn: () => undefined, error: () => undefined },
      __tdqt_rows__: rowsCopy,
      __tdqt_params__: paramsCopy,
    },
    { codeGeneration: { strings: false, wasm: false } }
  );

  const wrapped = `(function(rows, params) {\n"use strict";\n${source}\n})(__tdqt_rows__, __tdqt_params__)`;
  let script: vm.Script;

  try {
    script = new vm.Script(wrapped, { filename: "tdqt-code-template.js" });
  } catch (error) {
    throw new StockInputError(
      `代码模板语法错误：${error instanceof Error ? error.message : String(error)}`
    );
  }

  try {
    const output = script.runInContext(context, { timeout: 1000 });
    return sanitizeResult(output);
  } catch (error) {
    if (error instanceof StockInputError) {
      throw error;
    }

    throw new StockInputError(
      `代码模板执行失败：${error instanceof Error ? error.message : String(error)}`
    );
  }
}
