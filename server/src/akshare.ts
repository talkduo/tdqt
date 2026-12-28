import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { StockUpstreamError } from "./stocks";

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

let worker: ChildProcessWithoutNullStreams | null = null;
let stdoutBuffer = "";
let nextRequestId = 1;
let unavailableUntil = 0;
const pending = new Map<number, PendingRequest>();

function resolveWorkerScript(): string {
  const candidates = [
    process.env.TDQT_FUND_WORKER_SCRIPT,
    path.resolve(__dirname, "..", "python", "fund_worker.py"),
    path.resolve(__dirname, "..", "..", "python", "fund_worker.py"),
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[1];
}

function resolvePythonLib(): string | null {
  const candidates = [
    process.env.TDQT_AKSHARE_LIB,
    path.resolve(__dirname, "..", "..", "pylib"),
    path.resolve(__dirname, "..", "..", "..", "pylib"),
    "/opt/tdqt/pylib",
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "akshare"))) {
      return candidate;
    }
  }

  return null;
}

function rejectAll(error: Error): void {
  for (const [id, request] of pending.entries()) {
    clearTimeout(request.timer);
    pending.delete(id);
    request.reject(error);
  }
}

function handleLine(line: string): void {
  const text = line.trim();

  if (!text) {
    return;
  }

  let response: {
    id?: number;
    ok?: boolean;
    result?: unknown;
    error?: string;
  };

  try {
    response = JSON.parse(text);
  } catch {
    return;
  }

  const id = Number(response.id);

  if (!Number.isInteger(id)) {
    return;
  }

  const request = pending.get(id);

  if (!request) {
    return;
  }

  pending.delete(id);
  clearTimeout(request.timer);

  if (response.ok) {
    request.resolve(response.result);
  } else {
    request.reject(
      new StockUpstreamError(response.error || "AkShare 基金数据获取失败")
    );
  }
}

function startWorker(): ChildProcessWithoutNullStreams | null {
  const script = resolveWorkerScript();
  const python =
    process.env.TDQT_PYTHON ||
    process.env.PYTHON ||
    (process.platform === "win32" ? "python" : "python3");
  const pythonLib = resolvePythonLib();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUNBUFFERED: "1",
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
  };

  if (pythonLib) {
    env.PYTHONPATH = process.env.PYTHONPATH
      ? `${pythonLib}${path.delimiter}${process.env.PYTHONPATH}`
      : pythonLib;
  }

  try {
    const child = spawn(python, ["-u", script], {
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      let newlineIndex = stdoutBuffer.indexOf("\n");

      while (newlineIndex >= 0) {
        const line = stdoutBuffer.slice(0, newlineIndex);
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        handleLine(line);
        newlineIndex = stdoutBuffer.indexOf("\n");
      }
    });
    child.stderr.on("data", () => {
      // AkShare/pandas 的告警输出不干扰 JSON 协议
    });
    child.on("error", (error) => {
      if (worker === child) {
        worker = null;
      }

      unavailableUntil = Date.now() + 30_000;
      rejectAll(
        new StockUpstreamError(`AkShare 基金数据进程启动失败：${error.message}`)
      );
    });
    child.on("exit", () => {
      if (worker === child) {
        worker = null;
      }

      rejectAll(new StockUpstreamError("AkShare 基金数据进程已退出"));
    });
    worker = child;
    stdoutBuffer = "";
    return child;
  } catch (error) {
    unavailableUntil = Date.now() + 30_000;
    return null;
  }
}

export function akshareAvailable(): boolean {
  return Date.now() >= unavailableUntil;
}

export function akshareCall<T>(
  action: string,
  params: Record<string, unknown> = {},
  timeoutMs = 45000
): Promise<T> {
  if (Date.now() < unavailableUntil) {
    return Promise.reject(new StockUpstreamError("AkShare 暂不可用，使用备用数据源"));
  }

  const child = worker ?? startWorker();

  if (!child) {
    return Promise.reject(new StockUpstreamError("无法启动 AkShare 基金数据进程"));
  }

  const id = nextRequestId;
  nextRequestId += 1;

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new StockUpstreamError(`AkShare 请求超时（${action}）`));
      // 超时后重建进程，避免阻塞后续请求
      try {
        child.kill();
      } catch {
        // ignore
      }
      if (worker === child) {
        worker = null;
      }
      unavailableUntil = Date.now() + 15_000;
      rejectAll(new StockUpstreamError("AkShare 进程已重置"));
    }, timeoutMs);

    pending.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
    });

    try {
      child.stdin.write(
        `${JSON.stringify({ id, action, params })}\n`,
        (error) => {
          if (error) {
            clearTimeout(timer);
            pending.delete(id);
            reject(new StockUpstreamError(`发送 AkShare 请求失败：${error.message}`));
          }
        }
      );
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(
        new StockUpstreamError(
          `发送 AkShare 请求失败：${error instanceof Error ? error.message : String(error)}`
        )
      );
    }
  });
}

export function shutdownAkshareWorker(): void {
  if (worker) {
    try {
      worker.kill();
    } catch {
      // ignore
    }
    worker = null;
  }
}

process.once("exit", () => {
  shutdownAkshareWorker();
});
