/**
 * Checklist item 5: ledger integrity for chainforge test user paper wallets.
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
const { data: auth, error: ae } = await sb.auth.signInWithPassword({
  email,
  password: email,
});
if (ae) {
  console.error("login fail", ae.message);
  process.exit(1);
}
const userId = auth.user.id;

const r2 = (n) => Math.round(n * 100) / 100;
const PAGE = 1000;

const { data: wallets, error: wErr } = await sb
  .from("wallets")
  .select("id,label,balance,balance_usdc,rewards_usdc,pnl_24h")
  .eq("user_id", userId)
  .eq("paper_mode", true)
  .order("created_at");
if (wErr) throw new Error(wErr.message);

const results = [];
for (const w of wallets ?? []) {
  let buyCost = 0;
  let sellProceeds = 0;
  let tradesPnlSum = 0;
  let tradeCount = 0;
  for (let offset = 0; ; offset += PAGE) {
    const { data: page, error } = await sb
      .from("trades")
      .select("side,price,size,fee_usdc,pnl,executed_at")
      .eq("wallet_id", w.id)
      .order("executed_at", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = page ?? [];
    for (const t of rows) {
      const notional = Number(t.price) * Number(t.size);
      const fee = Number(t.fee_usdc ?? 0);
      if (String(t.side).toUpperCase() === "BUY") buyCost += notional + fee;
      else sellProceeds += notional - fee;
      tradesPnlSum += Number(t.pnl ?? 0);
      tradeCount += 1;
    }
    if (rows.length < PAGE) break;
  }
  const { data: positions } = await sb
    .from("positions")
    .select("quantity,avg_price")
    .eq("wallet_id", w.id)
    .eq("status", "open")
    .gt("quantity", 0);
  const openCostBasis = (positions ?? []).reduce(
    (a, p) => a + Number(p.quantity) * Number(p.avg_price),
    0,
  );
  const starting = Number(w.balance ?? 0);
  const actualCash = Number(w.balance_usdc ?? 0);
  const expectedCash = starting - buyCost + sellProceeds;
  const cashDelta = r2(actualCash - expectedCash);
  const ledgerImpliedInventory = r2(buyCost - (sellProceeds - tradesPnlSum));
  const inventoryDelta = r2(openCostBasis - ledgerImpliedInventory);
  const ok = cashDelta === 0 && inventoryDelta === 0;
  const verdict = ok
    ? "OK — books balance."
    : `MISMATCH cashΔ=${cashDelta} invΔ=${inventoryDelta}`;
  results.push({
    label: w.label,
    balance_usdc: actualCash,
    starting,
    tradeCount,
    cashDelta,
    inventoryDelta,
    verdict,
    ok,
  });
}

console.log(JSON.stringify(results, null, 2));
const allOk = results.length >= 3 && results.every((r) => r.ok);
console.log(allOk ? "LEDGER_PASS" : "LEDGER_FAIL");
writeFileSync(
  join(root, "scripts/checklist-ledger-report.json"),
  JSON.stringify({ allOk, results }, null, 2),
);
process.exit(allOk ? 0 : 1);
