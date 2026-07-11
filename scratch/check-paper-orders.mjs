import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const email = "learner@polyboot.test";
const { data: users } = await admin.auth.admin.listUsers({ perPage: 200 });
const u = users.users.find((x) => x.email === email);
if (!u) {
  console.log("no user");
  process.exit(1);
}

const { data: wallets } = await admin
  .from("wallets")
  .select("id,label,paper_mode,balance_usdc")
  .eq("user_id", u.id)
  .eq("paper_mode", true);

const ids = (wallets ?? []).map((w) => w.id);
const { data: orders } = await admin
  .from("orders")
  .select("id,side,status,filled,size,paper,price,created_at,markets(name)")
  .in("wallet_id", ids)
  .order("created_at", { ascending: false })
  .limit(8);

const { data: pos } = await admin
  .from("positions")
  .select("id,quantity,status,outcome,markets(name)")
  .in("wallet_id", ids)
  .eq("status", "open")
  .gt("quantity", 0)
  .limit(8);

console.log(
  JSON.stringify(
    {
      wallets,
      recentOrders: (orders ?? []).map((o) => ({
        id: o.id.slice(0, 8),
        side: o.side,
        status: o.status,
        filled: o.filled,
        size: o.size,
        paper: o.paper,
        market: o.markets?.name?.slice(0, 40),
      })),
      openPositions: pos,
    },
    null,
    2,
  ),
);
