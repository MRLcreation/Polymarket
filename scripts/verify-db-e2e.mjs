/**
 * End-to-end proof that current .env database is fully migrated + working.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync, writeFileSync } from "fs";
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
const ref = env.SUPABASE_PROJECT_ID || "nhmxkyucyaticfmqatnp";
const pw = env.DB_PASSWORD || "4p9L6xbYGGR9GpCv";
const apiUrl = env.SUPABASE_URL;
const service = env.SUPABASE_SERVICE_ROLE_KEY;
const pub = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY;

const out = { ok: true, project: ref, apiUrl, steps: [] };
function step(name, pass, detail = {}) {
  out.steps.push({ name, pass: !!pass, ...detail });
  if (!pass) out.ok = false;
  console.log(`${pass ? "PASS" : "FAIL"} | ${name}`, detail.msg || detail.error || "");
}

console.log("=== 1) ENV ===");
step("env url", /nhmxkyucyaticfmqatnp/.test(apiUrl || ""), { msg: apiUrl });
step("env service role", !!service);
step("env publishable", !!pub);
step("env db password", !!pw);

console.log("=== 2) POSTGRES ===");
const pgCfgs = [
  {
    host: "aws-1-ap-south-1.pooler.supabase.com",
    port: 6543,
    user: `postgres.${ref}`,
    password: pw,
    database: "postgres",
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 25000,
  },
  {
    host: "aws-0-ap-south-1.pooler.supabase.com",
    port: 6543,
    user: `postgres.${ref}`,
    password: pw,
    database: "postgres",
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 25000,
  },
  env.DATABASE_URL
    ? {
        connectionString: env.DATABASE_URL,
        ssl: { rejectUnauthorized: false },
        connectionTimeoutMillis: 25000,
      }
    : null,
].filter(Boolean);

let client = null;
for (const cfg of pgCfgs) {
  const c = new pg.Client(cfg);
  try {
    await c.connect();
    client = c;
    step("pg connect", true, {
      msg: `${cfg.host || "DATABASE_URL"}:${cfg.port || ""}`,
    });
    break;
  } catch (e) {
    step("pg try", false, { error: e.message.slice(0, 100) });
    try {
      await c.end();
    } catch {
      /* */
    }
  }
}
if (!client) {
  step("pg connect", false, { error: "all hosts failed" });
  writeFileSync(join(root, "scripts", "verify-db-e2e-report.json"), JSON.stringify(out, null, 2));
  process.exit(1);
}

const needTables = [
  "profiles",
  "user_roles",
  "wallets",
  "markets",
  "positions",
  "orders",
  "trades",
  "rewards",
  "risk_events",
  "strategy_settings",
  "system_logs",
  "wallet_activity",
  "wallet_balances",
  "wallet_transactions",
  "wallet_chain_state",
  "external_fills",
  "copy_queue",
  "copy_targets",
  "siwe_nonces",
  "worker_heartbeats",
];
const needFuncs = [
  "handle_new_user",
  "seed_paper_wallets",
  "ensure_my_paper_wallets",
  "fill_trade_and_settle",
  "cancel_pending_order",
  "ensure_my_profile",
  "mark_positions",
  "credit_onchain_deposit",
];

const { rows: tables } = await client.query(`
  SELECT table_name FROM information_schema.tables
  WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`);
const { rows: views } = await client.query(`
  SELECT table_name FROM information_schema.views WHERE table_schema='public' ORDER BY 1`);
const { rows: funcs } = await client.query(`
  SELECT DISTINCT p.proname AS name
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' ORDER BY 1`);
const { rows: triggers } = await client.query(`
  SELECT tgname FROM pg_trigger WHERE tgname='on_auth_user_created'`);
const { rows: rowCounts } = await client.query(`
  SELECT relname AS table_name, n_live_tup::int AS approx_rows
  FROM pg_stat_user_tables
  WHERE schemaname='public'
  ORDER BY relname`);

const haveT = new Set(tables.map((r) => r.table_name));
const haveF = new Set(funcs.map((r) => r.name));
const missingT = needTables.filter((t) => !haveT.has(t));
const missingF = needFuncs.filter((f) => !haveF.has(f));

step("pg tables >= 18", tables.length >= 18, { msg: `count=${tables.length}` });
step("pg functions >= 15", funcs.length >= 15, { msg: `count=${funcs.length}` });
step("pg missing tables", missingT.length === 0, { msg: missingT.join(",") || "none" });
step("pg missing critical funcs", missingF.length === 0, { msg: missingF.join(",") || "none" });
step("pg auth trigger", triggers.length > 0, { msg: triggers.map((t) => t.tgname).join(",") });
step("pg view wallet_position_summary", haveT.has("wallet_position_summary") || views.some((v) => v.table_name === "wallet_position_summary"));

// counts
const exact = {};
for (const t of ["wallets", "profiles", "orders", "trades", "markets", "strategy_settings"]) {
  if (!haveT.has(t)) continue;
  const r = await client.query(`SELECT count(*)::int AS n FROM public.${t}`);
  exact[t] = r.rows[0].n;
}
step("pg has data wallets/profiles", exact.wallets > 0 && exact.profiles > 0, { msg: JSON.stringify(exact) });

await client.end();

console.log("=== 3) REST API ===");
const admin = createClient(apiUrl, service, {
  auth: { persistSession: false, autoRefreshToken: false },
});
for (const t of needTables) {
  const { data, error, count } = await admin.from(t).select("*", { count: "exact", head: true });
  step(`rest ${t}`, !error, { error: error?.message, count });
}

console.log("=== 4) AUTH LOGIN ===");
const email = "chainforge.app@gmail.com";
const pass = "chainforge.app@gmail.com";
const anon = createClient(apiUrl, pub, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: sess, error: loginErr } = await anon.auth.signInWithPassword({
  email,
  password: pass,
});
step("login", !loginErr && !!sess?.session, { error: loginErr?.message });

let wallets = [];
if (sess?.user) {
  const { data: w, error: wErr } = await admin
    .from("wallets")
    .select("id,label,balance_usdc,paper_mode,status")
    .eq("user_id", sess.user.id);
  wallets = w || [];
  step("user wallets >= 3", !wErr && wallets.length >= 3, {
    msg: wallets.map((x) => `${x.label}=${x.balance_usdc}`).join("; "),
    error: wErr?.message,
  });
  const ids = wallets.map((x) => x.id);
  if (ids.length) {
    const { data: ss } = await admin
      .from("strategy_settings")
      .select("mode,engine_running")
      .in("wallet_id", ids);
    step(
      "settings DN",
      (ss || []).length >= 3 && (ss || []).every((s) => s.mode === "delta_neutral"),
      { msg: (ss || []).map((s) => s.mode).join(",") },
    );
  }
}

console.log("=== 5) FUNCTION RPC smoke ===");
if (sess?.user) {
  const { error: e1 } = await admin.rpc("seed_paper_wallets", { _user_id: sess.user.id });
  step("rpc seed_paper_wallets", !e1, { error: e1?.message });
}

console.log("=== 6) LOCALHOST ===");
const app = (env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
try {
  const h = await fetch(app + "/", { signal: AbortSignal.timeout(12000) });
  step("localhost home", h.ok || h.status < 500, { msg: `http=${h.status}` });
  const a = await fetch(app + "/auth", { signal: AbortSignal.timeout(12000) });
  step("localhost auth", a.ok || a.status < 500, { msg: `http=${a.status}` });
} catch (e) {
  step("localhost", false, { error: e.message });
}

out.inventory = {
  tables: tables.map((r) => r.table_name),
  views: views.map((r) => r.table_name),
  functions: funcs.map((r) => r.name),
  exactCounts: exact,
  rowApprox: rowCounts,
  wallets,
};
out.summary = {
  pass: out.steps.filter((s) => s.pass).length,
  fail: out.steps.filter((s) => !s.pass).length,
  total: out.steps.length,
};

writeFileSync(join(root, "scripts", "verify-db-e2e-report.json"), JSON.stringify(out, null, 2));
console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(out.summary, null, 2));
console.log("project", out.project);
console.log("tables", out.inventory.tables.length, out.inventory.tables.join(", "));
console.log("functions", out.inventory.functions.length);
console.log("exactCounts", out.inventory.exactCounts);
console.log("login email", email);
process.exit(out.ok ? 0 : 1);
