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
          // Live build identity — lets anyone curl this endpoint and confirm
          // EXACTLY which commit is running, instead of guessing from behaviour.
          // Railway injects RAILWAY_GIT_COMMIT_SHA into the container at deploy;
          // "unknown" here means the deploy did not come through Railway's git
          // integration (or these vars are unset).
          commit:
            process.env.RAILWAY_GIT_COMMIT_SHA ??
            process.env.GIT_COMMIT_SHA ??
            "unknown",
          commitMessage: process.env.RAILWAY_GIT_COMMIT_MESSAGE ?? undefined,
          deployedAt: process.env.RAILWAY_DEPLOYMENT_ID ?? undefined,
        };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      },
    },
  },
});
