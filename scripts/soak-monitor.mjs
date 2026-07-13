/**
 * Paper soak monitor — ledger + engine health snapshot.
 * Default: one shot. Loop: node scripts/soak-monitor.mjs --loop --every 300
 * Appends to scripts/soak-log.jsonl
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync, appendFileSync, writeFileSync } from "fs";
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

const args = process.argv.slice(2);
const loop = args.includes("--loop");
const everyIdx = args.indexOf("--every");
const everySec = everyIdx >= 0 ? Number(args[everyIdx + 1] || 300) : 300;
const env = loadEnv();
const app = (env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
const cron = env.CRON_SECRET;
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const email = "chainforge.app@gmail.com";
const r2 = (n) => Math.round(n * 100) / 100;

async function snapshot() {
  const { data: auth, error } = await sb.auth.signInWithPassword({
    email,
    password: email,
  });
  if (error) throw new Error(error.message);
  const userId = auth.user.id;

  const { data: wallets } = await sb
    .from("wallets")
    .select("id,label,balance,balance_usdc,rewards_usdc,pnl_24h")
    .eq("user_id", userId)
    .eq("paper_mode", true)
    .order("created_at");
  const ids = (wallets || []).map((w) => w.id);

  const { data: ss } = await sb
    .from("strategy_settings")
    .select("wallet_id,mode,engine_running")
    .in("wallet_id", ids);

  const { count: openOrders } = await sb
    .from("orders")
    .select("*", { count: "exact", head: true })
    .in("wallet_id", ids)
    .in("status", ["Open", "Pending", "PartiallyFilled"]);

  const { count: trades } = await sb
    .from("trades")
    .select("*", { count: "exact", head: true })
    .in("wallet_id", ids);

  const { count: rewardRows } = await sb
    .from("rewards")
    .select("*", { count: "exact", head: true })
    .in("wallet_id", ids);

  // open positions one-sided check
  const { data: pos } = await sb
    .from("positions")
    .select("wallet_id,market_id,outcome,quantity")
    .in("wallet_id", ids)
    .eq("status", "open")
    .gt("quantity", 0);
  const inv = new Map();
  for (const p of pos || []) {
    const k = `${p.wallet_id}|${p.market_id}`;
    if (!inv.has(k)) inv.set(k, { yes: 0, no: 0 });
    const o = String(p.outcome || "").toUpperCase();
    if (o === "YES") inv.get(k).yes += Number(p.quantity);
    else inv.get(k).no += Number(p.quantity);
  }
  let oneSided = 0;
  for (const [, v] of inv) {
    if ((v.yes > 0 && v.no === 0) || (v.no > 0 && v.yes === 0)) oneSided++;
  }

  // ledger
  const ledger = [];
  let ledgerOk = true;
  for (const w of wallets || []) {
    let buyCost = 0,
      sellProceeds = 0,
      tradesPnlSum = 0;
    const { data: trows } = await sb
      .from("trades")
      .select("side,price,size,fee_usdc,pnl")
      .eq("wallet_id", w.id);
    for (const t of trows || []) {
      const n = Number(t.price) * Number(t.size);
      const fee = Number(t.fee_usdc ?? 0);
      if (String(t.side).toUpperCase() === "BUY") buyCost += n + fee;
      else sellProceeds += n - fee;
      tradesPnlSum += Number(t.pnl ?? 0);
    }
    const { data: p2 } = await sb
      .from("positions")
      .select("quantity,avg_price")
      .eq("wallet_id", w.id)
      .eq("status", "open")
      .gt("quantity", 0);
    const openCost = (p2 || []).reduce(
      (a, p) => a + Number(p.quantity) * Number(p.avg_price),
      0,
    );
    const start = Number(w.balance ?? 10000);
    const actual = Number(w.balance_usdc);
    const cashDelta = r2(actual - (start - buyCost + sellProceeds));
    const invImplied = r2(buyCost - (sellProceeds - tradesPnlSum));
    const invDelta = r2(openCost - invImplied);
    if (cashDelta !== 0 || invDelta !== 0) ledgerOk = false;
    ledger.push({
      label: w.label,
      cash: actual,
      rewards: Number(w.rewards_usdc ?? 0),
      cashDelta,
      invDelta,
      tradeCount: (trows || []).length,
    });
  }

  // optional tick probe
  let tick = null;
  try {
    const res = await fetch(`${app}/api/public/paper-tick`, {
      method: "POST",
      headers: { "x-cron-secret": cron, "Content-Type": "application/json" },
      body: "{}",
    });
    tick = { status: res.status, body: await res.json().catch(() => null) };
  } catch (e) {
    tick = { error: e.message };
  }

  const row = {
    at: new Date().toISOString(),
    engines: (ss || []).map((s) => ({
      mode: s.mode,
      on: s.engine_running,
    })),
    openOrders: openOrders ?? 0,
    trades: trades ?? 0,
    rewardRows: rewardRows ?? 0,
    oneSidedMarkets: oneSided,
    openPosRows: (pos || []).length,
    ledgerOk,
    ledger,
    tick,
  };

  appendFileSync(join(root, "scripts/soak-log.jsonl"), JSON.stringify(row) + "\n");
  writeFileSync(join(root, "scripts/soak-latest.json"), JSON.stringify(row, null, 2));
  console.log(
    `[soak] ${row.at} ledgerOk=${ledgerOk} openOrders=${row.openOrders} trades=${row.trades} rewards=${row.rewardRows} oneSided=${oneSided} tick=${tick?.status ?? "err"} placed=${tick?.body?.placed ?? "-"}`,
  );
  for (const L of ledger) {
    console.log(
      `  ${L.label}: cash=${L.cash} rewards=${L.rewards} cashΔ=${L.cashDelta} invΔ=${L.invDelta} trades=${L.tradeCount}`,
    );
  }
  return row;
}

if (loop) {
  console.log(`[soak-monitor] loop every ${everySec}s → scripts/soak-log.jsonl`);
  await snapshot();
  setInterval(() => {
    snapshot().catch((e) => console.error("[soak] error", e.message));
  }, everySec * 1000);
} else {
  await snapshot();
}
