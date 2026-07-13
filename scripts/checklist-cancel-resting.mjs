import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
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
  .select("id")
  .eq("user_id", auth.user.id)
  .eq("paper_mode", true);
const ids = (w || []).map((x) => x.id);
const { data, error } = await sb
  .from("orders")
  .update({ status: "Cancelled" })
  .in("wallet_id", ids)
  .in("status", ["Open", "Pending", "PartiallyFilled"])
  .select("id");
if (error) {
  console.error(error.message);
  process.exit(1);
}
console.log("cancelled", data?.length ?? 0);
// ensure engines off
await sb.from("strategy_settings").update({ engine_running: false }).in("wallet_id", ids);
console.log("engines off");
