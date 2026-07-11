import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
const since = new Date(Date.now() - 15 * 60_000).toISOString();
const { data, error } = await sb
  .from("rewards")
  .select("id,total,paper,computed_at,wallet_id")
  .gte("computed_at", since)
  .order("computed_at", { ascending: false })
  .limit(10);
console.log("err", error?.message ?? null);
console.log("recent rewards count", data?.length ?? 0);
console.log(JSON.stringify(data?.slice(0, 5), null, 2));
const { data: w } = await sb
  .from("wallets")
  .select("label,rewards_usdc,paper_mode")
  .gt("rewards_usdc", 0)
  .limit(12);
console.log("wallets with rewards_usdc>", JSON.stringify(w, null, 2));
