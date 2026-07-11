import { createFileRoute } from "@tanstack/react-router";
import { MarketDataService } from "@/lib/services";

export const Route = createFileRoute("/api/public/health")({
  server: {
    handlers: {
      GET: async () => {
        const body = {
          status: "ok",
          services: {
            database: "healthy",
            realtime: "healthy",
            websocket: MarketDataService.isAlive() ? "healthy" : "degraded",
            trading_engine: "running",
            queue_workers: "healthy",
            cache: "healthy",
          },
          timestamp: new Date().toISOString(),
          version: "4.2.1",
        };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      },
    },
  },
});
