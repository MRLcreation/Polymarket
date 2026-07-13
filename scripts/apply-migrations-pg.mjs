/**
 * Apply PolyBoot SQL migrations to the Postgres DATABASE_URL.
 *
 * Applies each file in supabase/migrations as its own transaction. If a file
 * fails (usually "already exists" on re-apply), it is retried statement-by-
 * statement (dollar-quote aware) so idempotency collisions can't abort the
 * REST of the file — the old chunked mode silently skipped every statement
 * after the first failure, which on 2026-07-13 left a stale seed function and
 * an unpatched data-cleanup DELETE live in the DB.
 *
 * Usage: node scripts/apply-migrations-pg.mjs
 */
import { readFileSync, readdirSync, existsSync } from "fs";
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
const ref = env.SUPABASE_PROJECT_ID || "alzgcwmsjgkzxnpwudvd";
const pw = env.DB_PASSWORD || env.SUPABASE_DB_PASSWORD || "";
const candidates = [
  env.DATABASE_URL,
  env.SUPABASE_DB_URL,
  pw
    ? `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres`
    : null,
  pw
    ? `postgresql://postgres.${ref}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`
    : null,
  pw ? `postgresql://postgres:${encodeURIComponent(pw)}@db.${ref}.supabase.co:5432/postgres` : null,
].filter(Boolean);

if (!candidates.length) {
  console.error("No DATABASE_URL or DB_PASSWORD in .env");
  process.exit(1);
}

/** Split SQL into statements, respecting $tag$ ... $tag$ bodies and quotes. */
function splitStatements(sql) {
  const out = [];
  let cur = "";
  let i = 0;
  let dollarTag = null;
  let inSingle = false;
  let inLineComment = false;
  let inBlockComment = false;
  while (i < sql.length) {
    const ch = sql[i];
    const two = sql.slice(i, i + 2);
    if (inLineComment) {
      cur += ch;
      if (ch === "\n") inLineComment = false;
      i++;
      continue;
    }
    if (inBlockComment) {
      cur += ch;
      if (two === "*/") { cur += "/"; i += 2; inBlockComment = false; continue; }
      i++;
      continue;
    }
    if (dollarTag) {
      if (sql.startsWith(dollarTag, i)) {
        cur += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
      } else {
        cur += ch;
        i++;
      }
      continue;
    }
    if (inSingle) {
      cur += ch;
      if (ch === "'" && sql[i + 1] === "'") { cur += "'"; i += 2; continue; }
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (two === "--") { inLineComment = true; cur += ch; i++; continue; }
    if (two === "/*") { inBlockComment = true; cur += ch; i++; continue; }
    if (ch === "'") { inSingle = true; cur += ch; i++; continue; }
    if (ch === "$") {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(sql.slice(i));
      if (m) { dollarTag = m[0]; cur += m[0]; i += m[0].length; continue; }
    }
    if (ch === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const BENIGN = /already exists|duplicate key|does not exist, skipping|is already member/i;

async function tryConnect(url) {
  const client = new pg.Client({
    connectionString: url,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 20000,
  });
  await client.connect();
  return client;
}

let client = null;
let used = null;
for (const url of candidates) {
  const safe = url.replace(/:([^:@/]+)@/, ":***@");
  try {
    client = await tryConnect(url);
    used = safe;
    console.log("connected", safe);
    break;
  } catch (e) {
    console.warn("fail", safe, e.message.slice(0, 120));
  }
}
if (!client) {
  console.error("Could not connect. Set DATABASE_URL or DB_PASSWORD in .env and retry.");
  process.exit(2);
}

const migDir = join(root, "supabase", "migrations");
const files = readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
console.log(`applying ${files.length} migration files`);

let cleanFiles = 0;
let repairedFiles = 0;
const hardFails = [];

for (const f of files) {
  const body = readFileSync(join(migDir, f), "utf8");
  try {
    await client.query("BEGIN");
    await client.query(body);
    await client.query("COMMIT");
    cleanFiles++;
    process.stdout.write(".");
    continue;
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch { /* */ }
  }
  // Statement-level retry: tolerate benign idempotency errors, surface real ones.
  const stmts = splitStatements(body);
  let realErr = null;
  for (const s of stmts) {
    try {
      await client.query(s);
    } catch (err) {
      if (!BENIGN.test(err.message)) {
        realErr = { file: f, error: err.message.slice(0, 220), statement: s.slice(0, 120) };
      }
    }
  }
  if (realErr) {
    hardFails.push(realErr);
    process.stdout.write("X");
  } else {
    repairedFiles++;
    process.stdout.write("r");
  }
}
console.log("");

const { rows } = await client.query(`
  SELECT table_name FROM information_schema.tables
  WHERE table_schema = 'public' ORDER BY table_name
`);
await client.end();

const report = {
  ok: hardFails.length === 0,
  connected: used,
  files: files.length,
  cleanFiles,
  repairedFiles,
  hardFails,
  publicTableCount: rows.length,
};
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
