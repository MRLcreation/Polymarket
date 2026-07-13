/**
 * External worker loop — drives the trading engine when the app is deployed
 * without the embedded background worker (e.g. Cloudflare Workers preset).
 *
 * POSTs the public tick endpoints on an interval using the same secrets the
 * server validates (`CRON_SECRET` via x-cron-secret header).
 *
 * Usage:  node scripts/worker-loop.mjs
 * Env:    APP_HOST (default http://localhost:8080), CRON_SECRET,
 *         PAPER_TICK_MS (default 5000 — client V2), LIVE_TICK_MS (default 15000),
 *         MAINTENANCE_MS (default 300000 — sync-markets / poll-withdrawals / reconcile-orders)
 */
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
for (const f of [".env.local", ".env"]) {
  const p = join(root, f);
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[k] == null) process.env[k] = v;
  }
}

const HOST = (process.env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
const BASE = HOST.startsWith("http") ? HOST : `https://${HOST}`;
const SECRET = process.env.CRON_SECRET;
if (!SECRET) {
  console.error("CRON_SECRET is required");
  process.exit(2);
}

const PAPER_MS = Number(process.env.PAPER_TICK_MS || 5_000);
const LIVE_MS = Number(process.env.LIVE_TICK_MS || 15_000);
const MAINT_MS = Number(process.env.MAINTENANCE_MS || 300_000);

async function post(path) {
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { "x-cron-secret": SECRET, "content-type": "application/json" },
      body: "{}",
    });
    const text = await res.text();
    const ms = Date.now() - started;
    console.log(`[worker] ${path} → ${res.status} (${ms}ms) ${text.slice(0, 200)}`);
  } catch (e) {
    console.error(`[worker] ${path} FAILED: ${e.message}`);
  }
}

console.log(`[worker] loop started → ${BASE} · paper=${PAPER_MS}ms live=${LIVE_MS}ms maint=${MAINT_MS}ms`);
post("/api/public/paper-tick");
setInterval(() => post("/api/public/paper-tick"), PAPER_MS);
setInterval(() => post("/api/public/live-tick"), LIVE_MS);
setInterval(() => {
  post("/api/public/sync-markets");
  post("/api/public/reconcile-orders");
}, MAINT_MS);
