/**
 * Full bootstrap for a NEW empty Supabase project:
 *  1) Apply all SQL migrations via Postgres (needs DB_PASSWORD)
 *  2) Create a confirmed test user
 *  3) Seed paper wallets
 *
 * Usage:
 *   $env:DB_PASSWORD="your-database-password"
 *   node scripts/bootstrap-new-db.mjs
 *
 * Get password: Supabase Dashboard → Project Settings → Database → Database password
 * (Reset password if you forgot it.)
 */
import { readFileSync, existsSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";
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
const ref = env.SUPABASE_PROJECT_ID || "alzgcwmsjgkzxnpwudvd";
const pw = env.DB_PASSWORD || env.SUPABASE_DB_PASSWORD || process.argv[2] || "";
const url = env.SUPABASE_URL;
const svc = env.SUPABASE_SERVICE_ROLE_KEY;
const pub = env.SUPABASE_PUBLISHABLE_KEY;

if (!pw) {
  console.error(`
MISSING DATABASE PASSWORD
=========================
Your new Supabase project has ZERO tables. That is why login fails
("Invalid login credentials" = user never created / DB empty).

1. Open: https://supabase.com/dashboard/project/${ref}/settings/database
2. Under "Database password" → Reset database password
3. Copy the password, then run:

   $env:DB_PASSWORD="paste_password_here"
   node scripts/bootstrap-new-db.mjs

OR paste scripts/POLYBOOT_FULL_MIGRATION_BUNDLE.sql into SQL Editor and Run.
`);
  process.exit(2);
}

const connCandidates = [
  env.DATABASE_URL,
  `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres`,
  `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-1-ap-southeast-1.pooler.supabase.com:6543/postgres`,
  `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`,
  `postgresql://postgres:${encodeURIComponent(pw)}@db.${ref}.supabase.co:5432/postgres`,
  `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-0-us-east-1.pooler.supabase.com:6543/postgres`,
].filter(Boolean);

// Ensure migration bundle exists
const bundlePath = join(root, "scripts", "POLYBOOT_FULL_MIGRATION_BUNDLE.sql");
if (!existsSync(bundlePath)) {
  console.error("Missing", bundlePath, "— run: node scripts/build-migration-bundle.mjs");
  process.exit(1);
}

async function connect() {
  for (const connectionString of connCandidates) {
    const safe = connectionString.replace(/:([^:@/]+)@/, ":***@");
    const client = new pg.Client({
      connectionString,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 20000,
    });
    try {
      await client.connect();
      console.log("connected", safe);
      return client;
    } catch (e) {
      console.warn("fail", safe, e.message.slice(0, 100));
      try {
        await client.end();
      } catch {
        /* */
      }
    }
  }
  return null;
}

const client = await connect();
if (!client) {
  console.error("Could not connect with provided password. Reset DB password and try again.");
  process.exit(2);
}

const sql = readFileSync(bundlePath, "utf8");
console.log("applying migrations…", sql.length, "bytes");

// Split by migration markers and apply each file independently
const chunks = sql.split(/-- ========== .+? ==========/);
let ok = 0;
let fail = 0;
const fails = [];
for (let i = 1; i < chunks.length; i++) {
  const chunk = chunks[i].trim();
  if (!chunk) continue;
  try {
    await client.query(chunk);
    ok++;
    process.stdout.write(".");
  } catch (e) {
    fail++;
    fails.push({ i, msg: e.message.slice(0, 200) });
    process.stdout.write("x");
  }
}
console.log("\nchunks ok=", ok, "fail=", fail);
if (fails.length) {
  console.log("sample fails:", JSON.stringify(fails.slice(0, 8), null, 2));
}

const { rows: tables } = await client.query(`
  SELECT table_name FROM information_schema.tables
  WHERE table_schema='public' ORDER BY 1
`);
console.log(
  "public tables:",
  tables.length,
  tables.map((r) => r.table_name).join(", "),
);

// Ensure DN seed defaults if function exists
try {
  await client.query(`
    ALTER TABLE public.strategy_settings
      ALTER COLUMN engine_running SET DEFAULT false;
  `);
} catch {
  /* */
}

await client.end();

// --- Create test account via Auth Admin API ---
if (!url || !svc) {
  console.error("Missing SUPABASE_URL / SERVICE_ROLE in .env");
  process.exit(1);
}

const admin = createClient(url, svc, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const testEmail = env.BOOTSTRAP_EMAIL || "admin@polyboot.app";
const testPass = env.BOOTSTRAP_PASSWORD || "PolyBoot123!";

// delete if exists then recreate clean
for (let page = 1; page <= 5; page++) {
  const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
  const hit = (data?.users || []).find((u) => u.email?.toLowerCase() === testEmail);
  if (hit) {
    await admin.auth.admin.deleteUser(hit.id);
    console.log("deleted existing", testEmail);
    break;
  }
  if ((data?.users || []).length < 200) break;
}

const { data: created, error: cErr } = await admin.auth.admin.createUser({
  email: testEmail,
  password: testPass,
  email_confirm: true,
  user_metadata: { display_name: "Admin" },
});
if (cErr) {
  console.error("createUser failed:", cErr.message);
} else {
  console.log("created user", created.user.id);
  // Ensure profile/wallets if trigger missed
  try {
    await admin.from("profiles").upsert({
      id: created.user.id,
      email: testEmail,
      display_name: "Admin",
    });
  } catch (e) {
    console.warn("profile upsert:", e.message);
  }
  try {
    await admin.rpc("seed_paper_wallets", { _user_id: created.user.id });
  } catch (e) {
    console.warn("seed_paper_wallets:", e.message);
  }
}

// Login test
const anon = createClient(url, pub, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: sess, error: lErr } = await anon.auth.signInWithPassword({
  email: testEmail,
  password: testPass,
});
console.log(
  "login test:",
  lErr ? `FAIL ${lErr.message}` : `OK session=${!!sess.session}`,
);

const report = {
  ok: !lErr && tables.length >= 5,
  tables: tables.length,
  testEmail,
  testPass,
  login: lErr ? lErr.message : "ok",
};
writeFileSync(join(root, "scripts", "out-bootstrap-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
