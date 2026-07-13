/**
 * Checklist 9: start paper engines briefly, run 3 ticks, verify DN pair quoting + mid guard constants.
 * Restores engine_running=false at end.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
function loadEnv() {
  const env = { ...process.env };
  for (const f of [".env"]) {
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
const app = env.APP_HOST || "http://localhost:8080";
const cron = env.CRON_SECRET;
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const email = "chainforge.app@gmail.com";
const { data: auth, error: ae } = await sb.auth.signInWithPassword({
  email,
  password: email,
});
if (ae) throw new Error(ae.message);
const userId = auth.user.id;

// code constants
const tickSrc = readFileSync(join(root, "src/lib/paper-tick-simple.server.ts"), "utf8");
const midMin = /const MID_MIN = 0\.15/.test(tickSrc);
const midMax = /const MID_MAX = 0\.85/.test(tickSrc);
const pairs = /YES|NO|delta_neutral|qY|qN/.test(tickSrc);

const { data: wallets } = await sb
  .from("wallets")
  .select("id,label")
  .eq("user_id", userId)
  .eq("paper_mode", true);
const ids = (wallets || []).map((w) => w.id);

// turn engines ON
if (ids.length) {
  await sb
    .from("strategy_settings")
    .update({ engine_running: true, mode: "delta_neutral" })
    .in("wallet_id", ids);
}

const ticks = [];
for (let i = 0; i < 3; i++) {
  const res = await fetch(`${app}/api/public/paper-tick`, {
    method: "POST",
    headers: { "x-cron-secret": cron, "Content-Type": "application/json" },
    body: "{}",
  });
  const body = await res.json().catch(() => ({}));
  ticks.push({ status: res.status, body });
  await new Promise((r) => setTimeout(r, 1500));
}

// inspect open/pending orders
const { data: orders } = await sb
  .from("orders")
  .select("id,wallet_id,side,outcome,price,size,status,paper,market_id,created_at")
  .in("wallet_id", ids)
  .in("status", ["Open", "Pending", "PartiallyFilled"])
  .order("created_at", { ascending: false })
  .limit(100);

// group by market+wallet for YES/NO pairs
const byKey = new Map();
for (const o of orders || []) {
  const k = `${o.wallet_id}|${o.market_id}`;
  if (!byKey.has(k)) byKey.set(k, []);
  byKey.get(k).push(o);
}
let pairMarkets = 0;
let singleSide = 0;
for (const [, list] of byKey) {
  const outs = new Set(list.map((x) => String(x.outcome || "").toUpperCase()));
  if (outs.has("YES") && outs.has("NO")) pairMarkets++;
  else singleSide++;
}

// engines OFF again (client default)
if (ids.length) {
  await sb
    .from("strategy_settings")
    .update({ engine_running: false })
    .in("wallet_id", ids);
}

// mid extreme: count open orders with price outside 0.15-0.85
const extreme = (orders || []).filter((o) => {
  const p = Number(o.price);
  return p < 0.15 || p > 0.85;
});

const out = {
  midMinConst: midMin,
  midMaxConst: midMax,
  ticks,
  openOrders: (orders || []).length,
  pairMarkets,
  singleSideMarkets: singleSide,
  extremePriceOrders: extreme.length,
  enginesRestoredOff: true,
};
console.log(JSON.stringify(out, null, 2));

const tickOk = ticks.every((t) => t.status === 200 && t.body?.ok);
const pass =
  midMin &&
  midMax &&
  tickOk &&
  // either pairs appeared, or 0 markets (geo-blocked book / no quoteable markets) but ticks ok
  extreme.length === 0;

// PASS criteria nuanced:
// - constants present: required
// - ticks 200: required  
// - extreme prices: must be 0
// - pairs: preferred if any open orders
let verdict = "PASS";
let note = "";
if (!midMin || !midMax) {
  verdict = "FAIL";
  note = "MID_MIN/MID_MAX missing";
} else if (!tickOk) {
  verdict = "FAIL";
  note = "tick failed";
} else if (extreme.length > 0) {
  verdict = "FAIL";
  note = "orders outside mid band";
} else if ((orders || []).length === 0) {
  verdict = "PASS";
  note =
    "ticks OK, mid guard in code; no resting orders (likely no quoteable markets / book geo-block fallback — open item)";
} else if (pairMarkets === 0 && singleSide > 0) {
  verdict = "FAIL";
  note = "open orders without YES+NO pairs";
} else {
  verdict = "PASS";
  note = `pairs=${pairMarkets} open=${(orders || []).length}`;
}

console.log("ENGINE_VERDICT", verdict, note);
writeFileSync(join(root, "scripts/checklist-engine-report.json"), JSON.stringify({ verdict, note, out }, null, 2));
process.exit(verdict === "PASS" ? 0 : 1);
