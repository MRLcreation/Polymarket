/**
 * 100% schema apply for new Supabase project.
 * Usage: $env:DB_PASSWORD='...'; node scripts/full-db-setup.mjs
 */
import { readFileSync, existsSync, writeFileSync, readdirSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "scripts"), { recursive: true });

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
const ref = env.SUPABASE_PROJECT_ID || "alzgcwmsjgkzxnpwudvd";
const pw = env.DB_PASSWORD || env.SUPABASE_DB_PASSWORD || process.argv[2] || "";
if (!pw) {
  console.error("Set DB_PASSWORD");
  process.exit(2);
}

const urls = [
  env.DATABASE_URL,
  `postgresql://postgres:${encodeURIComponent(pw)}@db.${ref}.supabase.co:5432/postgres`,
  `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres`,
  `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-1-ap-southeast-1.pooler.supabase.com:6543/postgres`,
  `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-0-us-east-1.pooler.supabase.com:6543/postgres`,
  `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-0-eu-central-1.pooler.supabase.com:6543/postgres`,
  `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`,
].filter(Boolean);

async function connect() {
  for (const connectionString of urls) {
    const client = new pg.Client({
      connectionString,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 25000,
    });
    try {
      await client.connect();
      console.log("connected", connectionString.replace(/:([^:@/]+)@/, ":***@"));
      return client;
    } catch (e) {
      console.warn("fail", e.message.slice(0, 120));
      try {
        await client.end();
      } catch {
        /* */
      }
    }
  }
  return null;
}

// Rebuild bundle from migrations
const migDir = join(root, "supabase", "migrations");
const files = readdirSync(migDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const parts = [`-- FULL BUNDLE ${new Date().toISOString()} files=${files.length}`, ""];
for (const f of files) {
  parts.push(`-- ========== ${f} ==========`, "", readFileSync(join(migDir, f), "utf8").trimEnd(), "");
}
const sql = parts.join("\n");
const bundlePath = join(root, "scripts", "POLYBOOT_FULL_MIGRATION_BUNDLE.sql");
writeFileSync(bundlePath, sql);
console.log("bundle", files.length, "files", sql.length, "bytes");

const client = await connect();
if (!client) {
  console.error("NO DB CONNECTION");
  process.exit(2);
}

// Apply each migration file as its own transaction when possible
let ok = 0;
let fail = 0;
const fails = [];
for (const f of files) {
  const body = readFileSync(join(migDir, f), "utf8");
  try {
    await client.query("BEGIN");
    await client.query(body);
    await client.query("COMMIT");
    ok++;
    process.stdout.write(".");
  } catch (e) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* */
    }
    // Retry without transaction (some DO blocks / concurrent DDL)
    try {
      await client.query(body);
      ok++;
      process.stdout.write("r");
    } catch (e2) {
      fail++;
      fails.push({ file: f, error: e2.message.slice(0, 220) });
      process.stdout.write("x");
    }
  }
}
console.log("\nmigrations ok=", ok, "fail=", fail);

// Extra critical RPCs / grants if missing (idempotent safety net)
const safety = `
-- Ensure core grants for service_role / authenticated
DO $$ BEGIN
  GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
EXCEPTION WHEN OTHERS THEN NULL; END $$;

GRANT ALL ON ALL TABLES IN SCHEMA public TO postgres, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role, authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO postgres, anon, authenticated, service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO postgres, anon, authenticated, service_role;
`;
try {
  await client.query(safety);
  console.log("safety grants ok");
} catch (e) {
  console.warn("safety grants:", e.message.slice(0, 150));
}

// Inventory
const { rows: tables } = await client.query(`
  SELECT table_name FROM information_schema.tables
  WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`);
const { rows: views } = await client.query(`
  SELECT table_name FROM information_schema.views
  WHERE table_schema='public' ORDER BY 1`);
const { rows: funcs } = await client.query(`
  SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
  ORDER BY 1, 2`);
const { rows: triggers } = await client.query(`
  SELECT trigger_name, event_object_table
  FROM information_schema.triggers
  WHERE trigger_schema='public' OR event_object_schema='auth'
  ORDER BY 1`);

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
];
const needFuncs = [
  "handle_new_user",
  "seed_paper_wallets",
  "ensure_my_paper_wallets",
  "fill_trade_and_settle",
  "cancel_pending_order",
];
const haveT = new Set(tables.map((r) => r.table_name));
const haveF = new Set(funcs.map((r) => r.name));
const missingTables = needTables.filter((t) => !haveT.has(t));
const missingFuncs = needFuncs.filter((f) => !haveF.has(f));

console.log(
  JSON.stringify(
    {
      tables: tables.map((r) => r.table_name),
      tableCount: tables.length,
      views: views.map((r) => r.table_name),
      functionCount: funcs.length,
      functions: funcs.map((r) => `${r.name}(${r.args})`),
      triggers: triggers.map((r) => `${r.trigger_name}@${r.event_object_table}`),
      missingTables,
      missingFuncs,
      migrationFails: fails.slice(0, 30),
    },
    null,
    2,
  ),
);

// If critical missing, try to re-run earliest migration only
if (missingTables.length || missingFuncs.length) {
  console.log("CRITICAL MISSING — attempting recovery of base migration...");
  const base = readFileSync(
    join(migDir, "20260615015306_4b0baa5b-cb56-4e1a-8612-cea0f2a3e781.sql"),
    "utf8",
  );
  try {
    await client.query(base);
  } catch (e) {
    console.warn("base re-run:", e.message.slice(0, 200));
  }
  const seed = readFileSync(
    join(migDir, "20260615020344_91be8b5e-7c7b-4725-90a1-c0af6b3fdcb7.sql"),
    "utf8",
  );
  try {
    await client.query(seed);
  } catch (e) {
    console.warn("seed re-run:", e.message.slice(0, 200));
  }
}

await client.end();

// API verification + create/login user
const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const checks = {};
for (const t of needTables) {
  const { error } = await admin.from(t).select("*").limit(1);
  checks[t] = error ? error.message : "OK";
}
console.log("REST checks", checks);

const email = env.BOOTSTRAP_EMAIL || "chainforge.app@gmail.com";
const password = env.BOOTSTRAP_PASSWORD || "chainforge.app@gmail.com";

// Ensure user exists
let userId = null;
for (let page = 1; page <= 5; page++) {
  const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
  const u = (data?.users || []).find((x) => x.email?.toLowerCase() === email.toLowerCase());
  if (u) {
    userId = u.id;
    break;
  }
  if ((data?.users || []).length < 200) break;
}
if (!userId) {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: "Admin" },
  });
  if (error) console.error("createUser", error.message);
  else userId = data.user.id;
} else {
  await admin.auth.admin.updateUserById(userId, { password, email_confirm: true });
}

if (userId) {
  await admin.from("profiles").upsert({
    id: userId,
    email,
    display_name: "Admin",
  });
  // Bootstrap user is the operator — grant the admin role (checked via has_role RPC).
  const { error: roleErr } = await admin
    .from("user_roles")
    .upsert({ user_id: userId, role: "admin" }, { onConflict: "user_id,role" });
  if (roleErr) console.warn("admin role upsert:", roleErr.message);
  try {
    await admin.rpc("seed_paper_wallets", { _user_id: userId });
  } catch (e) {
    console.warn("seed rpc", e.message);
  }
  const { data: wallets } = await admin
    .from("wallets")
    .select("id,label,balance_usdc,paper_mode")
    .eq("user_id", userId);
  console.log("wallets", wallets);
  for (const w of wallets || []) {
    await admin.from("strategy_settings").upsert(
      {
        wallet_id: w.id,
        mode: "delta_neutral",
        engine_running: false,
        extreme_odds_override: true,
        exposure_limit: 5000,
        daily_loss_limit: 500,
        order_cap: 200,
      },
      { onConflict: "wallet_id" },
    );
  }
}

const anon = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: sess, error: loginErr } = await anon.auth.signInWithPassword({ email, password });

const report = {
  ok: missingTables.length === 0 && !loginErr,
  tableCount: tables.length,
  functionCount: funcs.length,
  missingTables,
  missingFuncs,
  failCount: fail,
  login: loginErr?.message || "ok",
  email,
  password,
};
writeFileSync(join(root, "scripts", "full-db-setup-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
