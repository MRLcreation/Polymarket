/**
 * Clean paper soak kickoff (client V2):
 * - 3 paper wallets identical DN
 * - engines ON
 * - cancel any stale open orders first (optional clean book)
 * - write soak-state.json
 *
 * Does NOT start the worker process — run: npm run worker
 * Or rely on embedded background worker after dev server restart (5s ticks).
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
function loadEnv() {
  const env = { ...process.env };
  for (const f of [".env.local", ".env"]) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
      if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
      const i = line.indexOf("=");
      const k = line.slice(0, i).trim();
      let v = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      if (env[k] == null) env[k] = v;
    }
  }
  return env;
}
const env = loadEnv();
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const email = "chainforge.app@gmail.com";
const cleanOrders = process.argv.includes("--keep-orders") ? false : true;

const { data: auth, error } = await sb.auth.signInWithPassword({
  email,
  password: email,
});
if (error) {
  console.error("login fail", error.message);
  process.exit(1);
}
const userId = auth.user.id;

const { data: wallets, error: we } = await sb
  .from("wallets")
  .select("id,label,balance_usdc,paper_mode,status")
  .eq("user_id", userId)
  .eq("paper_mode", true)
  .order("created_at");
if (we || !wallets?.length) {
  console.error("wallets", we?.message || "none");
  process.exit(1);
}
const ids = wallets.map((w) => w.id);

if (cleanOrders) {
  const { data: cancelled } = await sb
    .from("orders")
    .update({ status: "Cancelled" })
    .in("wallet_id", ids)
    .in("status", ["Open", "Pending", "PartiallyFilled"])
    .select("id");
  console.log("cancelled resting orders", cancelled?.length ?? 0);
}

const { error: se } = await sb
  .from("strategy_settings")
  .update({
    mode: "delta_neutral",
    engine_running: true,
    extreme_odds_override: true,
    updated_at: new Date().toISOString(),
  })
  .in("wallet_id", ids);
if (se) {
  console.error("settings", se.message);
  process.exit(1);
}

const { data: ss } = await sb
  .from("strategy_settings")
  .select("wallet_id,mode,engine_running,daily_loss_limit,exposure_limit")
  .in("wallet_id", ids);

const state = {
  startedAt: new Date().toISOString(),
  project: env.SUPABASE_PROJECT_ID || env.SUPABASE_URL,
  userId,
  email,
  paperTickMs: Number(env.PAPER_TICK_MS || 5000),
  wallets: wallets.map((w) => ({
    id: w.id,
    label: w.label,
    balance_usdc: Number(w.balance_usdc),
  })),
  settings: ss,
  note: "72h soak — engines ON, DN only. Monitor: node scripts/soak-monitor.mjs",
};
writeFileSync(join(root, "scripts/soak-state.json"), JSON.stringify(state, null, 2));
console.log(JSON.stringify(state, null, 2));
console.log("\nSOAK STARTED — engines ON for", wallets.length, "wallets");
console.log("Next: restart dev server (5s bg worker) OR: npm run worker");
console.log("Monitor: node scripts/soak-monitor.mjs");
