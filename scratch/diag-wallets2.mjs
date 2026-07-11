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
const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

// Reset learner password so we can probe as user
const learnerId = "67eb99b8"; // prefix
const { data: users } = await admin.auth.admin.listUsers({ perPage: 50 });
const learner = (users?.users ?? []).find((u) => u.email === "learner@polyboot.test");
if (!learner) {
  console.log("no learner");
  process.exit(1);
}
const newPass = "LearnPoly123!";
const { error: upErr } = await admin.auth.admin.updateUserById(learner.id, { password: newPass });
console.log("password reset:", upErr?.message ?? "OK", learner.id);

const userClient = createClient(url, pub, { auth: { persistSession: false, autoRefreshToken: false } });
const { data: auth, error: ae } = await userClient.auth.signInWithPassword({
  email: "learner@polyboot.test",
  password: newPass,
});
console.log("sign-in:", ae?.message ?? "OK", auth?.user?.id);

const probes = [
  "id",
  "id,label",
  "id,label,balance_usdc",
  "id,label,balance,balance_usdc,rewards_usdc",
  "id,label,role,balance,balance_usdc,rewards_usdc,pnl_24h,address",
  "id,user_id,label,address,balance,pnl_24h,role,api_status,country,created_at,updated_at,paper_mode,network,status,balance_usdc,rewards_usdc,balance_yes,balance_no,source",
  "*",
];

for (const sel of probes) {
  const { data, error } = await userClient
    .from("wallets")
    .select(sel)
    .eq("user_id", learner.id)
    .eq("paper_mode", true)
    .limit(3);
  if (error) console.log(`FAIL [${sel.slice(0, 60)}]:`, error.message, error.code, error.details, error.hint);
  else console.log(`OK   [${sel.slice(0, 60)}]:`, data?.length, data?.[0] ? { label: data[0].label, cash: data[0].balance_usdc } : null);
}

// Check grants via information_schema if possible through rpc
const { data: rpcData, error: rpcErr } = await admin.rpc("ensure_my_paper_wallets"); // wrong - need user context
console.log("admin ensure rpc (no user):", rpcErr?.message ?? "ok", rpcData);

// Try raw REST to see error body
const token = (await userClient.auth.getSession()).data.session?.access_token;
const r = await fetch(`${url}/rest/v1/wallets?select=id,rewards_usdc&paper_mode=eq.true&limit=1`, {
  headers: {
    apikey: pub,
    Authorization: `Bearer ${token}`,
  },
});
console.log("REST rewards_usdc status", r.status, await r.text());

const r2 = await fetch(`${url}/rest/v1/wallets?select=id,balance_usdc&paper_mode=eq.true&limit=1`, {
  headers: {
    apikey: pub,
    Authorization: `Bearer ${token}`,
  },
});
console.log("REST balance_usdc status", r2.status, await r2.text());
