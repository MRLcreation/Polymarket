import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { installNetCompat } from "./lib/net-compat.server";
import { ensureBackgroundWorker } from "./lib/background-worker.server";

// Kick off immediately; awaited in fetch() so no request races the install.
const netCompatReady = installNetCompat();

// Always-on trading: paper + live ticks without a browser tab.
// Starts once per process (dev + Railway node-server). Disable with
// ENABLE_BACKGROUND_WORKER=false, or use `npm run worker` instead.
try {
  ensureBackgroundWorker();
} catch (e) {
  console.error("[bg-worker] failed to start:", e);
}

// --- Startup env validation (presence only — never log secret values) ---
const REQUIRED_SERVER_ENV = [
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "WALLET_ENCRYPTION_KEY",
  "HOUSE_WALLET_PRIVATE_KEY",
  "POLYGON_RPC_URL",
  "POLYMARKET_WORKER_SECRET",
  "CRON_SECRET",
  "APP_HOST",
] as const;

const OPTIONAL_SERVER_ENV = [
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "DATABASE_URL",
  "SIM_EASY_FILLS",
] as const;

// Vite inlines these at build time; a missing one becomes `undefined` in the
// bundle. Check the inlined literals, not `process.env`.
const REQUIRED_CLIENT_ENV: Record<string, string | undefined> = {
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
};

let envValidated = false;
function validateEnvOnce() {
  if (envValidated) return;
  envValidated = true;

  const missingServer = REQUIRED_SERVER_ENV.filter((k) => !process.env[k]);
  const missingClient = Object.entries(REQUIRED_CLIENT_ENV)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  const missingOptional = OPTIONAL_SERVER_ENV.filter((k) => !process.env[k]);

  if (missingServer.length) {
    console.error(
      `[startup] ❌ Missing REQUIRED server env vars: ${missingServer.join(", ")}\n` +
        `           Set these in Railway → Variables (server-only, never VITE_).`,
    );
  }
  if (missingClient.length) {
    console.error(
      `[startup] ❌ Missing REQUIRED build-time VITE_ env vars: ${missingClient.join(", ")}\n` +
        `           These must be present at BUILD time (Railway build step), not just runtime.`,
    );
  }
  // Optional variables are intentionally omitted here to prevent unnecessary warnings in the deployment logs.
  if (!missingServer.length && !missingClient.length) {
    console.log(
      `[startup] ✅ All ${REQUIRED_SERVER_ENV.length} required server + ${Object.keys(REQUIRED_CLIENT_ENV).length} client env vars present.`,
    );
  }
  if ((missingServer.length || missingClient.length) && process.env.NODE_ENV === "production") {
    console.error(
      `🚨 Proceeding without required environment variables. The application may crash or behave unexpectedly.`,
    );
  }
}

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!body.includes('"unhandled":true') || !body.includes('"message":"HTTPError"')) {
    return response;
  }

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      await netCompatReady;
      validateEnvOnce();
      // Re-ensure on first traffic (covers edge cases where module order differed).
      try {
        ensureBackgroundWorker();
      } catch {
        /* already logged */
      }
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
