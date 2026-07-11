// PolyBoot always-on worker loop.
//
// The app server has NO internal scheduler: engines tick only when something
// POSTs the /api/public/* endpoints. The dashboard's browser autopilot stops
// the moment the tab is hidden or closed — resting live orders would sit on
// the CLOB unmanaged. THIS process is the machine-side driver that keeps
// live trading, paper trading, settlement and treasury polling running 24/7.
//
//   node scripts/worker-loop.mjs          (or: npm run worker)
//
// Reads .env for APP_HOST, CRON_SECRET, POLYMARKET_WORKER_SECRET.
// Safe to restart any time; every job is idempotent server-side.
import "./net-compat.mjs";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const APP = (env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
const CRON = env.CRON_SECRET;
const WORKER = env.POLYMARKET_WORKER_SECRET;
if (!CRON) {
  console.error("[worker] CRON_SECRET missing in .env — cannot authenticate ticks");
  process.exit(1);
}

const ts = () => new Date().toLocaleTimeString("en-GB");
const log = (job, msg) => console.log(`${ts()} [${job}] ${msg}`);

async function post(path, { hmac = false, body = "{}" } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (hmac) {
    if (!WORKER) throw new Error("POLYMARKET_WORKER_SECRET missing");
    headers["x-worker-signature"] = createHmac("sha256", WORKER).update(body).digest("hex");
  } else {
    headers["x-cron-secret"] = CRON;
  }
  const res = await fetch(`${APP}${path}`, {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(55_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 140)}`);
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 140) };
  }
}

async function get(path) {
  const res = await fetch(`${APP}${path}`, { signal: AbortSignal.timeout(55_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 140)}`);
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 140) };
  }
}

/** Job table — intervals chosen to match each endpoint's design cadence. */
const JOBS = [
  {
    name: "live-tick",
    everySec: 30,
    run: () => post("/api/public/live-tick"),
    summarize: (r) => `placed=${r.placed ?? 0} cancelled=${r.cancelled ?? 0} halted=${r.halted ?? 0}${r.errors?.length ? " err=" + r.errors[0] : ""}`,
  },
  {
    name: "paper-tick",
    everySec: 60,
    run: () => post("/api/public/paper-tick"),
    summarize: (r) => `orders=${r.placed ?? r.orders ?? 0} fills=${r.fills ?? 0}`,
  },
  {
    name: "reconcile-orders",
    everySec: 60,
    run: () => post("/api/public/reconcile-orders"),
    summarize: (r) => `settled=${r.settled ?? 0} checked=${r.checked ?? 0}`,
  },
  {
    name: "poll-deposits",
    everySec: 120,
    run: () => post("/api/public/poll-deposits"),
    summarize: (r) => `credited=${r.credited ?? 0}`,
  },
  {
    name: "poll-withdrawals",
    everySec: 120,
    run: () => post("/api/public/poll-withdrawals", { hmac: true }),
    summarize: (r) => `processed=${r.processed ?? 0}`,
  },
  {
    name: "sync-markets",
    everySec: 600,
    run: () => post("/api/public/sync-markets"),
    summarize: (r) => `upserted=${r.upserted ?? r.count ?? 0}`,
  },
  {
    name: "sync-rewards",
    everySec: 900,
    run: () => get("/api/public/sync-rewards"),
    summarize: (r) => `top=${r.top?.[0]?.rewards_daily_rate ?? "—"}`,
  },
];

let shuttingDown = false;
process.on("SIGINT", () => {
  shuttingDown = true;
  console.log("\n[worker] shutting down (open CLOB orders keep resting — use the app's Stop/Kill to cancel them)");
  process.exit(0);
});

for (const job of JOBS) {
  job.failStreak = 0;
  job.inFlight = false;
}

async function runJob(job) {
  if (job.inFlight || shuttingDown) return;
  job.inFlight = true;
  try {
    const r = await job.run();
    if (job.failStreak >= 3) log(job.name, "recovered");
    job.failStreak = 0;
    log(job.name, job.summarize(r));
  } catch (e) {
    job.failStreak++;
    log(job.name, `FAIL x${job.failStreak}: ${e.message}`);
    if (job.name === "live-tick" && job.failStreak === 5) {
      log(
        "worker",
        "⚠️  live-tick failing repeatedly — if the app server is down, resting CLOB orders are NOT being managed. Restart the app (npm run dev) ASAP.",
      );
    }
  } finally {
    job.inFlight = false;
  }
}

console.log(`[worker] PolyBoot EXTERNAL worker loop → ${APP}`);
console.log(`[worker] jobs: ${JOBS.map((j) => `${j.name}@${j.everySec}s`).join(" · ")}`);
console.log(
  "[worker] Purpose: keep paper + live trading alive when NO browser tab is open.",
);
console.log(
  "[worker] Tip: the app can also embed this via ENABLE_BACKGROUND_WORKER (default ON for Node).",
);
console.log(
  "[worker] Operators: Start bot in UI → close browser → this process keeps ticking → open UI later for results.",
);

// Stagger first runs so the app isn't hit with everything at once.
JOBS.forEach((job, i) => {
  setTimeout(() => {
    void runJob(job);
    setInterval(() => void runJob(job), job.everySec * 1000);
  }, i * 2000);
});
