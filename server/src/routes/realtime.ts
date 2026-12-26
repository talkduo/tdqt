import type { FastifyInstance } from "fastify";

import { realtimeHub } from "../realtime";

export async function realtimeRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/quotes/stream", (request, reply) => {
    reply.hijack();

    const response = reply.raw;

    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.write("retry: 2000\n\n");

    let closed = false;

    const send = (payload: unknown) => {
      if (closed) {
        return;
      }

      response.write(`event: quotes\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const unsubscribe = realtimeHub.subscribe(send);
    const unsubscribeChanges = realtimeHub.subscribeChanges(() => {
      if (!closed) {
        response.write("event: watchlist\ndata: {}\n\n");
      }
    });
    const heartbeat = setInterval(() => {
      if (!closed) {
        response.write(": ping\n\n");
      }
    }, 15000);

    const cleanup = () => {
      if (closed) {
        return;
      }

      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      unsubscribeChanges();
    };

    request.raw.on("close", cleanup);
    response.on("close", cleanup);
  });
}
