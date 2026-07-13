import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };
for (const line of readFileSync(join(root, ".env"), "utf8").split(/\r?\n/)) {
  if (!line || line.startsWith("#") || !line.includes("=")) continue;
  const i = line.indexOf("=");
  const k = line.slice(0, i).trim();
  let v = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  if (env[k] == null) env[k] = v;
}
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: auth } = await sb.auth.signInWithPassword({
  email: "chainforge.app@gmail.com",
  password: "chainforge.app@gmail.com",
});
const { data: w } = await sb
  .from("wallets")
  .select("id,label")
  .eq("user_id", auth.user.id)
  .eq("paper_mode", true);
const ids = w.map((x) => x.id);
const { data: ss } = await sb
  .from("strategy_settings")
  .select("engine_running,mode,wallet_id")
  .in("wallet_id", ids);
const { count } = await sb
  .from("orders")
  .select("*", { count: "exact", head: true })
  .in("wallet_id", ids)
  .in("status", ["Open", "Pending"]);
console.log(JSON.stringify({ settings: ss, openOrders: count }, null, 2));
