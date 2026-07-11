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

const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
const u = list.users.find((x) => x.email === "learner@polyboot.test");
const { data: wallets } = await admin
  .from("wallets")
  .select("id,label,paper_mode")
  .eq("user_id", u.id);
const ids = wallets.map((w) => w.id);
const { data: txs } = await admin
  .from("wallet_transactions")
  .select("id,type,status,amount,token,chain,tx_hash,created_at,wallet_id,to_address")
  .in("wallet_id", ids)
  .order("created_at", { ascending: false })
  .limit(20);

console.log(
  JSON.stringify(
    {
      wallets: wallets.map((w) => ({
        id: w.id.slice(0, 8),
        label: w.label,
        paper: w.paper_mode,
      })),
      txs: (txs ?? []).map((t) => ({
        type: t.type,
        status: t.status,
        amount: t.amount,
        token: t.token,
        chain: t.chain,
        tx_hash: t.tx_hash?.slice?.(0, 18) ?? t.tx_hash,
        paper_wallet: wallets.find((w) => w.id === t.wallet_id)?.paper_mode,
        wallet: wallets.find((w) => w.id === t.wallet_id)?.label,
        at: t.created_at,
      })),
    },
    null,
    2,
  ),
);
