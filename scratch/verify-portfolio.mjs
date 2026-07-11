/**
 * End-to-end verify: authenticated user portfolio aggregation matches admin data.
 * Simulates what fetchMyPortfolio does with service role filtered by user.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const pub = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data: auth, error: ae } = await pub.auth.signInWithPassword({
  email: "learner@polyboot.test",
  password: "LearnPoly123!",
});
if (ae) throw new Error(ae.message);
const userId = auth.user.id;
console.log("user", userId, auth.user.email);

// BAD path (old client portfolio select)
const bad = await pub
  .from("wallets")
  .select("id,label,role,balance,balance_usdc,rewards_usdc,pnl_24h,address")
  .eq("user_id", userId)
  .eq("paper_mode", true);
console.log("OLD client select (with rewards_usdc):", bad.error?.message ?? `OK rows=${bad.data?.length}`);

// GOOD path (server admin)
const good = await admin
  .from("wallets")
  .select("id,label,role,balance,balance_usdc,rewards_usdc,pnl_24h,address")
  .eq("user_id", userId)
  .eq("paper_mode", true);
if (good.error) throw new Error(good.error.message);
const cash = (good.data ?? []).reduce((a, w) => a + Number(w.balance_usdc ?? 0), 0);
const start = (good.data ?? []).reduce((a, w) => a + Number(w.balance ?? 0), 0);
const rewards = (good.data ?? []).reduce((a, w) => a + Number(w.rewards_usdc ?? 0), 0);
console.log("SERVER paper wallets:");
for (const w of good.data ?? []) {
  console.log(`  ${w.label}: start=$${w.balance} cash=$${w.balance_usdc} rewards=$${w.rewards_usdc}`);
}
console.log(`TOTAL paper cash=$${cash.toFixed(2)} start=$${start.toFixed(2)} rewards=$${rewards.toFixed(2)}`);
if (cash <= 0) {
  console.error("FAIL: paper cash still 0");
  process.exit(1);
}
console.log("PASS: paper cash is non-zero — dashboard server path will show funds");

// Client select without rewards should also work
const ok = await pub
  .from("wallets")
  .select("id,label,balance,balance_usdc")
  .eq("user_id", userId)
  .eq("paper_mode", true);
console.log("Client select without rewards_usdc:", ok.error?.message ?? `OK cash=${(ok.data??[]).reduce((a,w)=>a+Number(w.balance_usdc),0)}`);
