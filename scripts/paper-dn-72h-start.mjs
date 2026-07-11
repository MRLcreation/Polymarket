/**
 * Client request: new 72h paper trade test in delta_neutral mode.
 *
 *   node scripts/paper-dn-72h-start.mjs
 *
 * - Forces all paper wallets → mode=delta_neutral, engine_running=true
 * - DN knobs for continuous paper MM-style fills during the campaign
 * - Writes scripts/out/paper-dn-72h-run.json
 * - Optional first paper-tick if APP_HOST + CRON_SECRET set
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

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

const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const service = env.SUPABASE_SERVICE_ROLE_KEY;
const email = env.TEST_EMAIL || "learner@polyboot.test";
const HOURS = Number(env.DN_TEST_HOURS || 72);

if (!url || !service) {
  console.error(JSON.stringify({ ok: false, error: "missing SUPABASE_URL or SERVICE_ROLE" }));
  process.exit(1);
}

const admin = createClient(url, service, {
  auth: { autoRefreshToken: false, persistSession: false },
});

let userId = null;
for (let page = 1; page <= 15; page++) {
  const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
  if (error) {
    console.error(JSON.stringify({ ok: false, step: "listUsers", error: error.message }));
    process.exit(1);
  }
  const found = (data.users || []).find((u) => (u.email || "").toLowerCase() === email.toLowerCase());
  if (found) {
    userId = found.id;
    break;
  }
  if ((data.users || []).length < 200) break;
}
if (!userId) {
  console.error(JSON.stringify({ ok: false, error: `user not found: ${email}` }));
  process.exit(1);
}

const { data: wallets, error: wErr } = await admin
  .from("wallets")
  .select("id,label,balance_usdc,paper_mode,status")
  .eq("user_id", userId)
  .eq("paper_mode", true)
  .eq("status", "active");
if (wErr) {
  console.error(JSON.stringify({ ok: false, step: "wallets", error: wErr.message }));
  process.exit(1);
}
if (!wallets?.length) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "No active paper wallets — open Dashboard in Paper mode once to seed",
    }),
  );
  process.exit(1);
}

const startedAt = new Date();
const endsAt = new Date(startedAt.getTime() + HOURS * 3600_000);

const dnPatch = {
  mode: "delta_neutral",
  engine_running: true,
  extreme_odds_override: true,
  lambda_dir: 1.5,
  daily_loss_limit: 500,
  exposure_limit: 5000,
  order_cap: 200,
  deploy_fraction: 0.65,
  markets_per_tick: 5,
  entry_fill_secs: 30,
  close_after_secs: 60,
  updated_at: startedAt.toISOString(),
};

const applied = [];
for (const w of wallets) {
  const { error } = await admin.from("strategy_settings").upsert(
    { wallet_id: w.id, ...dnPatch },
    { onConflict: "wallet_id" },
  );
  if (error) {
    console.error(JSON.stringify({ ok: false, wallet: w.label, error: error.message }));
    process.exit(1);
  }
  applied.push({
    id: w.id,
    label: w.label,
    cash: Number(w.balance_usdc ?? 0),
    mode: "delta_neutral",
    engine_running: true,
  });
}

const ids = wallets.map((w) => w.id);
const [{ count: openOrders }, { count: positions }, { data: settings }] = await Promise.all([
  admin
    .from("orders")
    .select("id", { count: "exact", head: true })
    .in("wallet_id", ids)
    .in("status", ["Pending", "Open", "PartiallyFilled"]),
  admin
    .from("positions")
    .select("id", { count: "exact", head: true })
    .in("wallet_id", ids)
    .gt("quantity", 0),
  admin
    .from("strategy_settings")
    .select("wallet_id,mode,engine_running,entry_fill_secs,close_after_secs")
    .in("wallet_id", ids),
]);

const cashTotal = applied.reduce((a, w) => a + w.cash, 0);
const report = {
  ok: true,
  test: "paper-delta-neutral-72h",
  email,
  userId,
  startedAt: startedAt.toISOString(),
  endsAt: endsAt.toISOString(),
  durationHours: HOURS,
  notes: [
    "Campaign length = 72 hours (engine stays ON).",
    "Strategy mode = delta_neutral on all paper wallets.",
    "entry_fill_secs=30, close_after_secs=60 (cycle capital during the run).",
    "Keep worker-loop or dashboard paper autopilot running for ticks.",
    "Monitor: node scripts/paper-dn-72h-status.mjs",
  ],
  wallets: applied,
  cashTotal,
  baseline: {
    openOrders: openOrders ?? 0,
    openPositions: positions ?? 0,
  },
  settings: settings ?? [],
};

const APP = (env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
const CRON = env.CRON_SECRET;
let tick = null;
if (CRON) {
  try {
    const res = await fetch(`${APP}/api/public/paper-tick`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-cron-secret": CRON },
      body: "{}",
      signal: AbortSignal.timeout(55_000),
    });
    const text = await res.text();
    try {
      tick = { http: res.status, body: JSON.parse(text) };
    } catch {
      tick = { http: res.status, body: text.slice(0, 200) };
    }
  } catch (e) {
    tick = { error: e.message };
  }
}
report.firstPaperTick = tick;

mkdirSync(resolve(root, "scripts/out"), { recursive: true });
const outPath = resolve(root, "scripts/out/paper-dn-72h-run.json");
writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
console.log(`\nWrote ${outPath}`);
