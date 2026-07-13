import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
function loadEnv() {
  const env = { ...process.env };
  for (const f of [".env.local", ".env"]) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
      if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
      const i = line.indexOf("=");
      const k = line.slice(0, i).trim();
      let v = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      if (env[k] == null) env[k] = v;
    }
  }
  return env;
}
const env = loadEnv();
const url = env.SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const pub = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY;
const db = env.DATABASE_URL;
const email = "chainforge.app@gmail.com";
const password = "chainforge.app@gmail.com";

const checks = [];
function pass(n, m = "") {
  checks.push({ n, ok: true, m });
  console.log("PASS", n, m);
}
function fail(n, m = "") {
  checks.push({ n, ok: false, m });
  console.log("FAIL", n, m);
}

const sb = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const client = new pg.Client({
  connectionString: db,
  ssl: { rejectUnauthorized: false },
});
await client.connect();

const project = url?.match(/https:\/\/([^.]+)/)?.[1];
if (project === "nhmxkyucyaticfmqatnp") pass("project id", project);
else fail("project id", project);

const needCols = {
  wallets: ["id", "user_id", "label", "balance_usdc", "paper_mode", "status"],
  orders: ["id", "wallet_id", "side", "status"],
  trades: ["id", "wallet_id"],
  positions: ["id", "wallet_id"],
  strategy_settings: ["wallet_id", "mode", "engine_running"],
  rewards: ["id", "wallet_id"],
};
for (const [t, cols] of Object.entries(needCols)) {
  const r = await client.query(
    `select column_name from information_schema.columns where table_schema='public' and table_name=$1`,
    [t],
  );
  const have = new Set(r.rows.map((x) => x.column_name));
  const miss = cols.filter((c) => !have.has(c));
  if (miss.length) fail("cols " + t, miss.join(","));
  else pass("cols " + t, have.size + " cols");
}

const rls = await client.query(`
  select c.relname, c.relrowsecurity
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and c.relname in ('wallets','orders','trades','positions','profiles','strategy_settings')
`);
for (const row of rls.rows) {
  if (row.relrowsecurity) pass("rls " + row.relname);
  else fail("rls " + row.relname, "disabled");
}

const fn = await client.query(`
  select p.proname, pg_get_function_identity_arguments(p.oid) as args
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in (
      'fill_trade_and_settle','seed_paper_wallets','ensure_my_paper_wallets',
      'handle_new_user','cancel_pending_order','mark_positions'
    )
`);
const found = new Set(fn.rows.map((r) => r.proname));
for (const name of [
  "fill_trade_and_settle",
  "seed_paper_wallets",
  "ensure_my_paper_wallets",
  "handle_new_user",
  "cancel_pending_order",
  "mark_positions",
]) {
  if (found.has(name)) {
    const row = fn.rows.find((r) => r.proname === name);
    pass("fn " + name, (row?.args || "").slice(0, 90));
  } else fail("fn " + name, "missing");
}

const { data: auth, error: ae } = await sb.auth.signInWithPassword({
  email,
  password,
});
if (ae || !auth?.user) fail("user login", ae?.message || "no user");
else pass("user login", auth.user.id);

if (auth?.session) {
  const userSb = createClient(url, pub, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: "Bearer " + auth.session.access_token } },
  });

  const { data: w, error: we } = await userSb
    .from("wallets")
    .select("id,label,balance_usdc,paper_mode,status")
    .eq("user_id", auth.user.id);
  if (we) fail("user read wallets", we.message);
  else if (!w || w.length < 3) fail("user read wallets", "count=" + (w?.length ?? 0));
  else pass("user read wallets", w.map((x) => x.label + ":" + x.balance_usdc).join("; "));

  const { data: ss, error: se } = await userSb
    .from("strategy_settings")
    .select("mode,engine_running,wallet_id");
  if (se) fail("user read strategy", se.message);
  else pass(
    "user read strategy",
    (ss || []).map((x) => `${x.mode}:running=${x.engine_running}`).join(", "),
  );
}

const { count, error: ce } = await sb
  .from("wallets")
  .select("*", { count: "exact", head: true });
if (ce) fail("admin count wallets", ce.message);
else pass("admin count wallets", String(count));

// policies exist for wallets
const pol = await client.query(`
  select count(*)::int as c from pg_policies where schemaname='public' and tablename='wallets'
`);
if (pol.rows[0].c > 0) pass("policies wallets", String(pol.rows[0].c));
else fail("policies wallets", "0");

await client.end();
const fails = checks.filter((c) => !c.ok);
console.log(
  JSON.stringify(
    {
      total: checks.length,
      pass: checks.length - fails.length,
      fail: fails.length,
      fails,
      project,
    },
    null,
    2,
  ),
);
process.exit(fails.length ? 1 : 0);
