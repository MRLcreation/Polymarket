/**
 * E2E cutover to nhmxkyucyaticfmqatnp
 */
import { readFileSync, existsSync, writeFileSync, readdirSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "scripts"), { recursive: true });

const ref = "nhmxkyucyaticfmqatnp";
const pw = process.env.DB_PASSWORD || "4p9L6xbYGGR9GpCv";
const apiUrl = "https://nhmxkyucyaticfmqatnp.supabase.co";
const serviceJwt =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5obXhreXVjeWF0aWNmbXFhdG5wIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc4MzkxODk5NSwiZXhwIjoyMDk5NDk0OTk1fQ.51ffCxbTSW4MTMHGsGln44MEk206CnMdE9Qc9XRNVMI";
const publishable = "sb_publishable_nRQzVe1r-qCwWTUih6Ljng_7iqh2SzY";
const email = process.env.BOOTSTRAP_EMAIL || "chainforge.app@gmail.com";
const password = process.env.BOOTSTRAP_PASSWORD || "chainforge.app@gmail.com";

const pgConfigs = [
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
  {
    host: "aws-1-ap-south-1.pooler.supabase.com",
    port: 5432,
    user: `postgres.${ref}`,
    password: pw,
    database: "postgres",
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 25000,
  },
  {
    host: `db.${ref}.supabase.co`,
    port: 5432,
    user: "postgres",
    password: pw,
    database: "postgres",
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 25000,
  },
];

async function connectPg() {
  for (const cfg of pgConfigs) {
    const c = new pg.Client(cfg);
    try {
      await c.connect();
      console.log("PG connected", cfg.host, cfg.port, cfg.user);
      return c;
    } catch (e) {
      console.warn("PG fail", cfg.host, cfg.port, e.message.slice(0, 120));
      try {
        await c.end();
      } catch {
        /* */
      }
    }
  }
  return null;
}

const migDir = join(root, "supabase", "migrations");
const files = readdirSync(migDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();
console.log("migrations", files.length);

const client = await connectPg();
if (!client) {
  console.error("FATAL: cannot connect to Postgres. Check password / project active.");
  process.exit(2);
}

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
    try {
      await client.query(body);
      ok++;
      process.stdout.write("r");
    } catch (e2) {
      fail++;
      fails.push({ file: f, error: e2.message.slice(0, 180) });
      process.stdout.write("x");
    }
  }
}
console.log("\nmigrate ok=", ok, "fail=", fail);

try {
  await client.query(`
    GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO postgres, service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role, authenticated;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO postgres, anon, authenticated, service_role;
  `);
  console.log("grants ok");
} catch (e) {
  console.warn("grants", e.message.slice(0, 150));
}

const tables = (
  await client.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`,
  )
).rows.map((r) => r.table_name);
const funcs = (
  await client.query(
    `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' ORDER BY 1`,
  )
).rows.map((r) => r.name);
console.log("tables", tables.length, tables.join(", "));
console.log("funcs", funcs.length, [...new Set(funcs)].join(", "));
await client.end();

// Auth + seed
const admin = createClient(apiUrl, serviceJwt, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const need = [
  "profiles",
  "wallets",
  "markets",
  "orders",
  "trades",
  "positions",
  "rewards",
  "strategy_settings",
];
const rest = {};
for (const t of need) {
  const { error } = await admin.from(t).select("*").limit(1);
  rest[t] = error ? error.message : "OK";
}
console.log("REST", rest);

// user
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
if (userId) {
  await admin.auth.admin.updateUserById(userId, { password, email_confirm: true });
  console.log("updated user", userId);
} else {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: "Admin" },
  });
  if (error) console.error("createUser", error.message);
  else {
    userId = data.user.id;
    console.log("created user", userId);
  }
}

if (userId) {
  await admin.from("profiles").upsert({ id: userId, email, display_name: "Admin" });
  try {
    await admin.rpc("seed_paper_wallets", { _user_id: userId });
  } catch (e) {
    console.warn("seed", e.message);
  }
  const { data: wallets } = await admin
    .from("wallets")
    .select("id,label,balance_usdc")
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

const anon = createClient(apiUrl, publishable, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { error: loginErr } = await anon.auth.signInWithPassword({ email, password });
console.log("login", loginErr?.message || "OK");

const report = {
  ok: !loginErr && tables.length >= 15 && rest.wallets === "OK",
  project: ref,
  tables: tables.length,
  functions: [...new Set(funcs)].length,
  migrateOk: ok,
  migrateFail: fail,
  fails: fails.slice(0, 15),
  rest,
  email,
  password,
  login: loginErr?.message || "ok",
};
writeFileSync(join(root, "scripts", "e2e-new-project-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
