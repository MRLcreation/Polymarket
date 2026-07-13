/**
 * Repair paper wallets after the 2026-07-13 bundle-reapply incident:
 * verifies the demo-address wallets are gone, re-seeds the standard
 * 3 × $10k delta-neutral wallets via the seed_paper_wallets RPC, and
 * confirms the fill_trade_and_settle function is the leak-fixed version.
 * Usage: node scripts/repair-paper-wallets.mjs [email]
 */
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };
for (const f of [".env.local", ".env"]) {
  const p = join(root, f);
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const k = line.slice(0, i).trim();
    if (env[k] == null) env[k] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
}

const email = process.argv[2] || "chainforge.app@gmail.com";
const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Resolve user id
let userId = null;
for (let page = 1; page <= 5 && !userId; page++) {
  const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
  userId = (data?.users || []).find((u) => u.email?.toLowerCase() === email.toLowerCase())?.id ?? null;
  if ((data?.users || []).length < 200) break;
}
if (!userId) { console.error("user not found:", email); process.exit(1); }

// Current wallets
const { data: before } = await admin
  .from("wallets")
  .select("id,label,address,balance,balance_usdc,paper_mode")
  .eq("user_id", userId);
console.log("wallets before:", (before ?? []).map((w) => `${w.label} $${w.balance_usdc ?? w.balance}`));

// Re-seed (RPC no-ops if user already has >= 3 paper wallets)
const { error: seedErr } = await admin.rpc("seed_paper_wallets", { _user_id: userId });
if (seedErr) console.error("seed rpc:", seedErr.message);

const { data: after } = await admin
  .from("wallets")
  .select("id,label,address,balance,balance_usdc,paper_mode")
  .eq("user_id", userId)
  .eq("paper_mode", true)
  .order("label");
console.log("paper wallets after:", (after ?? []).map((w) => `${w.label} $${w.balance_usdc} ${w.address.slice(0, 10)}…`));

// Verify the deployed fill_trade_and_settle contains the pnl fix
const client = new pg.Client({
  connectionString: env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 25000,
});
await client.connect();
const { rows } = await client.query(
  `SELECT pg_get_functiondef(p.oid) AS def
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'fill_trade_and_settle'`,
);
const def = rows[0]?.def ?? "";
const hasPnlFix = def.includes("_pnl") && def.includes("closed_at = NULL");
const hasOpenPref = def.includes("ORDER BY (COALESCE(status, 'open') = 'open') DESC");
console.log("fill_trade_and_settle: pnl fix =", hasPnlFix, "| open-row preference =", hasOpenPref);
await client.end();

const ok =
  (after ?? []).length === 3 &&
  (after ?? []).every((w) => Number(w.balance_usdc) === 10000) &&
  hasPnlFix && hasOpenPref;
console.log(JSON.stringify({ ok, wallets: (after ?? []).length }, null, 2));
process.exit(ok ? 0 : 1);
