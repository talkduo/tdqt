import path from "node:path";
import { existsSync } from "node:fs";

import fastifyStatic from "@fastify/static";
import Fastify from "fastify";

import { config } from "./config";
import { closeDatabase, openDatabase, query } from "./db";
import { runMigrations } from "./migrate";
import { realtimeHub } from "./realtime";
import { aiRoutes } from "./routes/ai";
import { realtimeRoutes } from "./routes/realtime";
import { alertsRoutes } from "./routes/alerts";
import { stocksRoutes } from "./routes/stocks";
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
  await app.register(realtimeRoutes);
  await app.register(alertsRoutes);
  await app.register(aiRoutes);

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
    });

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) {
        reply.code(404).send({ error: "接口不存在" });
        return;
      }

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
