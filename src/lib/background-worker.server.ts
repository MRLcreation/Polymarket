/**
 * Always-on backend trading scheduler.
 *
 * Problem: browser autopilot (usePaperAutopilot / useLiveAutopilot) only runs
 * while a tab is open. When the operator closes the frontend, trading stops.
 *
 * Solution: this module runs INSIDE the Node app process and periodically
 * executes the same paper/live tick logic as /api/public/paper-tick and
 * /api/public/live-tick — no browser required. Operators press Start on a
 * wallet (engine_running=true); this worker keeps ticking until they Stop
 * or Kill, even if they close the laptop for hours.
 *
 * Enable/disable:
 *   ENABLE_BACKGROUND_WORKER=true   force on
 *   ENABLE_BACKGROUND_WORKER=false  force off
 * Default: ON for Node/dev, OFF for Cloudflare worker presets.
 *
 * External alternative (same APIs): `npm run worker` → scripts/worker-loop.mjs
 */

export type TickSnapshot = {
  at: number;
  ok: boolean;
  summary: string;
  error?: string;
};

export type BackgroundWorkerStatus = {
  enabled: boolean;
  running: boolean;
  startedAt: number | null;
  host: string;
  mode: "embedded" | "external-only";
  paper: TickSnapshot | null;
  live: TickSnapshot | null;
  nextPaperInSec: number | null;
  nextLiveInSec: number | null;
  intervals: { paperSec: number; liveSec: number };
  note: string;
};

// Client V2: paper phase requested ~5s ticks (was 45s / earlier 12s).
// Derived from the engine's shared constant so reward accrual (which pro-rates
// the daily rate over exactly one tick interval) can never drift from the
// actual cadence again.
import { PAPER_TICK_INTERVAL_SEC } from "./paper-tick-simple.server";

const PAPER_EVERY_MS = PAPER_TICK_INTERVAL_SEC * 1000;
const LIVE_EVERY_MS = 15_000;

let bootstrapped = false;
let running = false;
let startedAt: number | null = null;
let paperTimer: ReturnType<typeof setInterval> | null = null;
let liveTimer: ReturnType<typeof setInterval> | null = null;
let paperInFlight = false;
let liveInFlight = false;
let lastPaper: TickSnapshot | null = null;
let lastLive: TickSnapshot | null = null;
let lastPaperRunAt = 0;
let lastLiveRunAt = 0;

function shouldEnable(): boolean {
  const flag = (process.env.ENABLE_BACKGROUND_WORKER ?? "").trim().toLowerCase();
  if (flag === "false" || flag === "0" || flag === "off" || flag === "no") return false;
  if (flag === "true" || flag === "1" || flag === "on" || flag === "yes") return true;

  const preset = (process.env.NITRO_PRESET ?? "").toLowerCase();
  if (preset.includes("cloudflare") || preset.includes("worker") || preset.includes("vercel")) {
    return false;
  }
  // Vite dev + Railway node-server: default ON so one process is enough.
  return true;
}

function hostLabel() {
  return (
    process.env.RAILWAY_PUBLIC_DOMAIN ||
    process.env.APP_HOST ||
    process.env.HOSTNAME ||
    "app-server"
  ).replace(/^https?:\/\//, "");
}

async function runPaperTick(): Promise<TickSnapshot> {
  const at = Date.now();
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { runSimplePaperTick } = await import("@/lib/paper-tick-simple.server");

    const { data: active, error } = await supabaseAdmin
      .from("strategy_settings")
      .select("wallet_id, wallets!inner(user_id, paper_mode, status)")
      .eq("engine_running", true)
      .eq("wallets.paper_mode", true)
      .eq("wallets.status", "active");

    if (error) throw new Error(error.message);
    if (!active?.length) {
      return { at, ok: true, summary: "no paper engines running" };
    }

    const seen = new Set<string>();
    const userIds: string[] = [];
    for (const row of active) {
      const uid = (row.wallets as { user_id?: string } | null)?.user_id;
      if (uid && !seen.has(uid)) {
        seen.add(uid);
        userIds.push(uid);
      }
    }

    const results = await Promise.allSettled(
      userIds.map((uid) => runSimplePaperTick(supabaseAdmin, uid)),
    );
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const totals = results
      .filter(
        (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof runSimplePaperTick>>> =>
          r.status === "fulfilled",
      )
      .reduce(
        (a, r) => ({
          fills: a.fills + (r.value.fills ?? 0),
          placed: a.placed + (r.value.placed ?? 0),
        }),
        { fills: 0, placed: 0 },
      );
    const fail = results.filter((r) => r.status === "rejected").length;
    return {
      at,
      ok: fail === 0,
      summary: `users=${ok}/${userIds.length} fills=${totals.fills} placed=${totals.placed}${fail ? ` fail=${fail}` : ""}`,
      error: fail
        ? String(
            (results.find((r) => r.status === "rejected") as PromiseRejectedResult)?.reason
              ?.message ?? "tick failed",
          )
        : undefined,
    };
  } catch (e) {
    return {
      at,
      ok: false,
      summary: "paper-tick error",
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

async function runLiveTick(): Promise<TickSnapshot> {
  const at = Date.now();
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let active: any[] | null = null;
    let error: { message: string } | null = null;
    {
      const res = await supabaseAdmin
        .from("strategy_settings")
        .select(
          "wallet_id, engine_running, wallets!inner(id,user_id,paper_mode,status,balance_usdc,encrypted_private_key,label,funder_address,signature_type)",
        )
        .eq("engine_running", true)
        .eq("wallets.paper_mode", false)
        .eq("wallets.status", "active")
        .not("wallets.encrypted_private_key", "is", null);
      if (res.error && /funder_address|signature_type|column/i.test(res.error.message)) {
        const res2 = await supabaseAdmin
          .from("strategy_settings")
          .select(
            "wallet_id, engine_running, wallets!inner(id,user_id,paper_mode,status,balance_usdc,encrypted_private_key,label)",
          )
          .eq("engine_running", true)
          .eq("wallets.paper_mode", false)
          .eq("wallets.status", "active")
          .not("wallets.encrypted_private_key", "is", null);
        active = res2.data;
        error = res2.error;
      } else {
        active = res.data;
        error = res.error;
      }
    }
    if (error) throw new Error(error.message);

    const wallets = (active ?? [])
      .map((row: any) => {
        const w = Array.isArray(row.wallets) ? row.wallets[0] : row.wallets;
        if (!w?.encrypted_private_key) return null;
        return {
          id: w.id as string,
          label: String(w.label ?? "wallet"),
          balance_usdc: w.balance_usdc as number | null,
          encrypted_private_key: w.encrypted_private_key as string,
          funder_address: (w.funder_address as string | null | undefined) ?? null,
          signature_type:
            w.signature_type != null && Number.isFinite(Number(w.signature_type))
              ? Number(w.signature_type)
              : null,
          strategy_settings: { engine_running: true as const },
        };
      })
      .filter((w): w is NonNullable<typeof w> => w != null);

    if (wallets.length === 0) {
      return { at, ok: true, summary: "no live engines running" };
    }

    const { runLiveTickForWallets } = await import("@/lib/live-trading.functions");
    const result = await runLiveTickForWallets(wallets, supabaseAdmin);
    return {
      at,
      ok: true,
      summary: `wallets=${wallets.length} placed=${result.placed ?? 0} cancelled=${result.cancelled ?? 0} halted=${result.halted ?? 0}`,
      error: result.errors?.[0],
    };
  } catch (e) {
    return {
      at,
      ok: false,
      summary: "live-tick error",
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

async function paperOnce() {
  if (paperInFlight) return;
  paperInFlight = true;
  try {
    lastPaper = await runPaperTick();
    lastPaperRunAt = lastPaper.at;
    if (lastPaper.ok) {
      console.log(`[bg-worker] paper-tick ${lastPaper.summary}`);
    } else {
      console.warn(`[bg-worker] paper-tick FAIL: ${lastPaper.error ?? lastPaper.summary}`);
    }
  } finally {
    paperInFlight = false;
  }
}

async function liveOnce() {
  if (liveInFlight) return;
  liveInFlight = true;
  try {
    lastLive = await runLiveTick();
    lastLiveRunAt = lastLive.at;
    if (lastLive.ok) {
      console.log(`[bg-worker] live-tick ${lastLive.summary}`);
    } else {
      console.warn(`[bg-worker] live-tick FAIL: ${lastLive.error ?? lastLive.summary}`);
    }
  } finally {
    liveInFlight = false;
  }
}

/** Start once per process. Safe to call on every request. */
export function ensureBackgroundWorker(): void {
  if (bootstrapped) return;
  bootstrapped = true;

  if (!shouldEnable()) {
    console.log(
      "[bg-worker] disabled (set ENABLE_BACKGROUND_WORKER=true to force, or use npm run worker)",
    );
    return;
  }

  running = true;
  startedAt = Date.now();
  console.log(
    `[bg-worker] ✅ Always-on trading started (paper@${PAPER_EVERY_MS / 1000}s · live@${LIVE_EVERY_MS / 1000}s) · host=${hostLabel()}`,
  );
  console.log(
    "[bg-worker] Close the browser freely — bots keep running while engine_running=true and this process is up.",
  );

  // Stagger first ticks so boot is not hammered.
  setTimeout(() => void paperOnce(), 4_000);
  setTimeout(() => void liveOnce(), 8_000);

  paperTimer = setInterval(() => void paperOnce(), PAPER_EVERY_MS);
  liveTimer = setInterval(() => void liveOnce(), LIVE_EVERY_MS);
  // Keep timers referenced so the process never "forgets" to tick while the
  // HTTP server is the only other active handle (Node + Railway node-server).
}

export function getBackgroundWorkerStatus(): BackgroundWorkerStatus {
  const enabled = shouldEnable();
  const now = Date.now();
  return {
    enabled,
    running,
    startedAt,
    host: hostLabel(),
    mode: running ? "embedded" : "external-only",
    paper: lastPaper,
    live: lastLive,
    nextPaperInSec: running && lastPaperRunAt
      ? Math.max(0, Math.round((lastPaperRunAt + PAPER_EVERY_MS - now) / 1000))
      : running
        ? Math.round(PAPER_EVERY_MS / 1000)
        : null,
    nextLiveInSec: running && lastLiveRunAt
      ? Math.max(0, Math.round((lastLiveRunAt + LIVE_EVERY_MS - now) / 1000))
      : running
        ? Math.round(LIVE_EVERY_MS / 1000)
        : null,
    intervals: { paperSec: PAPER_EVERY_MS / 1000, liveSec: LIVE_EVERY_MS / 1000 },
    note: running
      ? "Backend worker is ticking paper + live engines without a browser. Start bot on a wallet; leave; come back to results."
      : "Embedded worker is off. Run `npm run worker` against this app, or set ENABLE_BACKGROUND_WORKER=true and restart.",
  };
}
