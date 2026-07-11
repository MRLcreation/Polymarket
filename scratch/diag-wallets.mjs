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

const url = env.SUPABASE_URL;
const service = env.SUPABASE_SERVICE_ROLE_KEY;
const pub = env.SUPABASE_PUBLISHABLE_KEY;

const admin = createClient(url, service, {
  auth: { persistSession: false, autoRefreshToken: false },
});

console.log("=== ADMIN paper wallets ===");
const { data: papers, error: pe } = await admin
  .from("wallets")
  .select("id,user_id,label,role,balance,balance_usdc,rewards_usdc,paper_mode,status")
  .eq("paper_mode", true)
  .limit(30);
console.log("error:", pe?.message ?? null);
console.log("count:", papers?.length ?? 0);
for (const w of papers ?? []) {
  console.log(
    `  ${w.label} role=${w.role} bal=${w.balance} cash=${w.balance_usdc} status=${w.status} user=${String(w.user_id).slice(0, 8)}`,
  );
}

// Try sign-in as learner
const email = env.LEARNER_EMAIL || "learner@polyboot.test";
const password = env.LEARNER_PASSWORD || "LearnPoly123!";
console.log("\n=== AUTH probe as", email, "===");
const userClient = createClient(url, pub, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: auth, error: ae } = await userClient.auth.signInWithPassword({ email, password });
if (ae) {
  console.log("sign-in failed:", ae.message);
  // list users
  const { data: users } = await admin.auth.admin.listUsers({ perPage: 20 });
  console.log(
    "users:",
    (users?.users ?? []).map((u) => `${u.email} ${u.id.slice(0, 8)}`),
  );
  process.exit(0);
}
console.log("user:", auth.user.id, auth.user.email);

const { data: mine, error: me } = await userClient
  .from("wallets")
  .select("id,label,role,balance,balance_usdc,rewards_usdc,paper_mode")
  .eq("user_id", auth.user.id)
  .eq("paper_mode", true);
console.log("authenticated SELECT wallets error:", me?.message ?? null, me?.code ?? null);
console.log("rows:", mine?.length ?? 0, mine);

// Try without rewards_usdc
const { data: mine2, error: me2 } = await userClient
  .from("wallets")
  .select("id,label,role,balance,balance_usdc,paper_mode")
  .eq("user_id", auth.user.id)
  .eq("paper_mode", true);
console.log("SELECT without rewards_usdc error:", me2?.message ?? null);
console.log("rows:", mine2?.length ?? 0);

// positions / orders
for (const t of ["positions", "orders", "trades", "markets"]) {
  const { error } = await userClient.from(t).select("id").limit(1);
  console.log(`SELECT ${t}:`, error?.message ?? "OK");
}

// ensure_my_paper
const { error: re } = await userClient.rpc("ensure_my_paper_wallets");
console.log("ensure_my_paper_wallets:", re?.message ?? "OK");
