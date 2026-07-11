/**
 * Hit the running app's server function path isn't trivial without CSRF/session
 * cookies. Instead: replicate fetchMyPortfolio math with admin client for all users.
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

const { data: users } = await admin.auth.admin.listUsers({ perPage: 50 });
console.log("=== Paper portfolio cash per user (server path) ===");
for (const u of users?.users ?? []) {
  if (!u.email || u.email.includes("smoke")) continue;
  const { data: wallets } = await admin
    .from("wallets")
    .select("label,balance,balance_usdc,rewards_usdc,paper_mode")
    .eq("user_id", u.id)
    .eq("paper_mode", true);
  const cash = (wallets ?? []).reduce((a, w) => a + Number(w.balance_usdc ?? 0), 0);
  const start = (wallets ?? []).reduce((a, w) => a + Number(w.balance ?? 0), 0);
  console.log(
    `${u.email}: wallets=${wallets?.length ?? 0} cash=$${cash.toFixed(2)} seed=$${start.toFixed(2)}`,
  );
  for (const w of wallets ?? []) {
    console.log(`   - ${w.label}: cash=$${Number(w.balance_usdc).toFixed(2)} seed=$${Number(w.balance).toFixed(2)}`);
  }
  if ((wallets?.length ?? 0) > 0 && cash <= 0) {
    console.error("  !! ZERO CASH BUG for this user");
  }
}
console.log("done");
