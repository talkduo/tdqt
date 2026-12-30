import path from "node:path";
import { existsSync } from "node:fs";

import fastifyStatic from "@fastify/static";
import Fastify from "fastify";

import { config } from "./config";
import { closeDatabase, openDatabase, query } from "./db";
import { runMigrations } from "./migrate";
import { realtimeHub } from "./realtime";
import { ensureFundDirectory } from "./funds";
import { aiRoutes } from "./routes/ai";
import { quoteSourceSettingsRoutes } from "./routes/quoteSources";
import { tradingRoutes } from "./routes/trading";
import { realtimeRoutes } from "./routes/realtime";
import { alertsRoutes } from "./routes/alerts";
import { stocksRoutes, warmStockSearchCache } from "./routes/stocks";
import { fundsRoutes } from "./routes/funds";
import { watchlistRoutes } from "./routes/watchlist";
import { StockInputError, StockUpstreamError } from "./stocks";

async function main(): Promise<void> {
  openDatabase();
  await runMigrations();

  const app = Fastify({
    logger: { level: config.logLevel },
  });

  app.setErrorHandler((error, request, reply) => {
    const candidate = error as { statusCode?: number };
    const statusCode =
      typeof candidate.statusCode === "number" && candidate.statusCode >= 400
        ? candidate.statusCode
        : 500;
    const isKnown =
      error instanceof StockInputError || error instanceof StockUpstreamError;

    if (statusCode >= 500) {
      request.log.error(error);
    }

    reply.code(statusCode).send({
      error: isKnown
        ? (error as Error).message
        : "服务器内部错误，请稍后重试",
    });
  });

  app.get("/api/health", async () => {
    await query("SELECT 1");
    return { status: "ok", name: "TDQT" };
  });

  await app.register(watchlistRoutes);
  await app.register(stocksRoutes);
  await app.register(fundsRoutes);
  await app.register(realtimeRoutes);
  await app.register(alertsRoutes);
  await app.register(aiRoutes);
  await app.register(quoteSourceSettingsRoutes);
  await app.register(tradingRoutes);

  void ensureFundDirectory().catch(() => {
    // 启动时基金目录拉取失败不阻塞行情服务，稍后检索时重试
  });

  // 启动时预热股票目录缓存，避免首次输入代码时股票联想明显晚于基金
  void warmStockSearchCache();

  realtimeHub.start();

  app.addHook("onClose", async () => {
    realtimeHub.stop();
    closeDatabase();
  });

  const webDist = path.resolve(__dirname, "../../web/dist");

  if (existsSync(path.join(webDist, "index.html"))) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      cacheControl: false,
      etag: false,
      lastModified: false,
      setHeaders(response, filePath) {
        if (path.basename(filePath) === "index.html") {
          // 入口 HTML 禁止缓存，避免升级后浏览器复用旧资源引用
          response.setHeader("Cache-Control", "no-store, max-age=0");
        } else {
          // 带哈希的静态资源可长期缓存
          response.setHeader(
            "Cache-Control",
            "public, max-age=31536000, immutable"
          );
        }
      },
    });

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) {
        reply.code(404).send({ error: "接口不存在" });
        return;
      }

      if (request.url.startsWith("/assets/")) {
        reply.code(404).type("text/plain; charset=utf-8").send("Not Found");
        return;
      }

      reply.header("Cache-Control", "no-store, max-age=0");
      return reply.type("text/html; charset=utf-8").sendFile("index.html");
    });
  } else {
    app.get("/", async () => ({
      name: "TDQT",
      message: "前端尚未构建，请先执行 npm run build",
    }));
  }

  await app.listen({ host: config.host, port: config.port });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
