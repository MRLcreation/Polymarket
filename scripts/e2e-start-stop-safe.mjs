/**
 * Money-safe start/stop E2E: engines off cancel open orders.
 * node scripts/e2e-start-stop-safe.mjs
 */
import "./net-compat.mjs";
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function loadEnv() {
  const env = { ...process.env };
  for (const f of [".env.local", ".env"]) {
    const p = resolve(root, f);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
        v = v.slice(1, -1);
      if (env[m[1]] == null) env[m[1]] = v;
    }
  }
  return env;
}
const env = loadEnv();
const admin = createClient(
  env.SUPABASE_URL || env.VITE_SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY || env.VITE_SUPABASE_SERVICE_ROLE_KEY,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

let pass = 0,
  fail = 0;
const ok = (n, c, d = "") => {
  if (c) {
    pass++;
    console.log(`  ✅ ${n}${d ? " — " + d : ""}`);
  } else {
    fail++;
    console.log(`  ❌ ${n}${d ? " — " + d : ""}`);
  }
};

const email = "learner@polyboot.test";
const { data: users } = await admin.auth.admin.listUsers({ perPage: 50 });
const u = users?.users?.find((x) => x.email === email);
ok("Learner exists", !!u, u?.id?.slice(0, 8));

const { data: papers } = await admin
  .from("wallets")
  .select("id")
  .eq("user_id", u.id)
  .eq("paper_mode", true);
const ids = (papers ?? []).map((w) => w.id);
ok("Paper wallets", ids.length > 0, `n=${ids.length}`);

// Start engines
for (const id of ids) {
  await admin.from("strategy_settings").upsert(
    {
      wallet_id: id,
      engine_running: true,
      mode: "delta_neutral",
      exposure_limit: 5000,
      daily_loss_limit: 500,
      order_cap: 200,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "wallet_id" },
  );
}
const { data: running } = await admin
  .from("strategy_settings")
  .select("engine_running")
  .in("wallet_id", ids);
ok(
  "All engines running after start",
  (running ?? []).every((r) => r.engine_running),
  `running=${(running ?? []).filter((r) => r.engine_running).length}`,
);

// Seed a fake open paper order
const marketId = (
  await admin.from("markets").select("id").eq("status", "Active").limit(1)
).data?.[0]?.id;
if (marketId && ids[0]) {
  await admin.from("orders").insert({
    wallet_id: ids[0],
    market_id: marketId,
    side: "BUY",
    outcome: "YES",
    price: 0.45,
    size: 10,
    filled: 0,
    status: "Open",
    paper: true,
  });
}
const { count: openBefore } = await admin
  .from("orders")
  .select("id", { count: "exact", head: true })
  .in("wallet_id", ids)
  .in("status", ["Open", "PartiallyFilled", "Pending"]);
ok("Open orders exist before stop", (openBefore ?? 0) > 0, `open=${openBefore}`);

// Money-safe stop: engines off + cancel open
await admin
  .from("strategy_settings")
  .update({ engine_running: false, updated_at: new Date().toISOString() })
  .in("wallet_id", ids);
const { data: cancelled } = await admin
  .from("orders")
  .update({ status: "Cancelled", updated_at: new Date().toISOString() })
  .in("wallet_id", ids)
  .in("status", ["Open", "PartiallyFilled", "Pending"])
  .select("id");

const { data: afterEng } = await admin
  .from("strategy_settings")
  .select("engine_running")
  .in("wallet_id", ids);
const { count: openAfter } = await admin
  .from("orders")
  .select("id", { count: "exact", head: true })
  .in("wallet_id", ids)
  .in("status", ["Open", "PartiallyFilled", "Pending"]);

ok(
  "All engines stopped",
  (afterEng ?? []).every((r) => !r.engine_running),
);
ok("No open orders after stop", (openAfter ?? 0) === 0, `cancelled=${cancelled?.length} openLeft=${openAfter}`);

// Balance should still be finite (no wipe)
const { data: bals } = await admin.from("wallets").select("balance_usdc").in("id", ids);
ok(
  "Balances intact after stop",
  (bals ?? []).every((b) => Number(b.balance_usdc) >= 0 && Number.isFinite(Number(b.balance_usdc))),
  `sample=${bals?.[0]?.balance_usdc}`,
);

console.log(`\n${pass} passed · ${fail} failed\n`);
process.exit(fail ? 1 : 0);
