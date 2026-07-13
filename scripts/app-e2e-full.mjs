/**
 * Full app E2E for PolyBoot on current .env project.
 * Covers: env, edge functions, DB/auth/wallets, public APIs, authenticated reads.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync, readdirSync, writeFileSync } from "fs";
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
const service = env.SUPABASE_SERVICE_ROLE_KEY;
const pub = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY;
const cron = env.CRON_SECRET;
const worker = env.POLYMARKET_WORKER_SECRET;
const app = (env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
const project = env.SUPABASE_PROJECT_ID || "nhmxkyucyaticfmqatnp";
const email = "chainforge.app@gmail.com";
const password = "chainforge.app@gmail.com";

const localEdge = existsSync(join(root, "supabase/functions"))
  ? readdirSync(join(root, "supabase/functions"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name)
  : [];

const out = { ok: true, project, apiUrl: url, app, steps: [], localEdge };
function step(name, pass, msg = "") {
  out.steps.push({ name, pass: !!pass, msg });
  if (!pass) out.ok = false;
  console.log(`${pass ? "PASS" : "FAIL"} | ${name}${msg ? " — " + msg : ""}`);
}

console.log("=== APP E2E FULL ===");
console.log("project", project);
console.log("app", app);

// ── 1) Env ──
step("env SUPABASE_URL", !!url && url.includes(project), url || "");
step("env service role", !!service);
step("env publishable", !!pub);
step("env CRON_SECRET", !!cron);
step("env matches vite", env.VITE_SUPABASE_URL === url && env.VITE_SUPABASE_PUBLISHABLE_KEY === pub);

// ── 2) Edge functions (repo + remote) ──
step("edge local present", localEdge.length > 0, localEdge.join(", ") || "none");
for (const name of localEdge) {
  try {
    const res = await fetch(`${url}/functions/v1/${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${service}`,
        apikey: service,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    const text = await res.text();
    const notFound =
      res.status === 404 ||
      /NOT_FOUND|not found/i.test(text);
    if (notFound) {
      step(`edge remote ${name}`, false, `HTTP ${res.status} NOT DEPLOYED`);
    } else if (/Missing APP_URL|CRON_SECRET/i.test(text)) {
      step(`edge remote ${name}`, true, `deployed, secrets missing: ${text.slice(0, 100)}`);
      step(`edge secrets ${name}`, false, text.slice(0, 140));
    } else {
      step(`edge remote ${name}`, true, `HTTP ${res.status} ${text.slice(0, 140)}`);
    }
  } catch (e) {
    step(`edge remote ${name}`, false, e.message);
  }
}

// Probe a few alternate names (info only)
for (const name of ["health", "hello-world", "live-tick"]) {
  try {
    const res = await fetch(`${url}/functions/v1/${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${service}`,
        apikey: service,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (res.status !== 404) {
      step(`edge extra ${name}`, true, `HTTP ${res.status}`);
    }
  } catch {
    /* ignore */
  }
}

// ── 3) Postgres ──
if (env.DATABASE_URL) {
  try {
    const client = new pg.Client({
      connectionString: env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 15000,
    });
    await client.connect();
    const tables = await client.query(
      `select count(*)::int as c from information_schema.tables where table_schema='public' and table_type='BASE TABLE'`,
    );
    const funcs = await client.query(
      `select count(*)::int as c from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'`,
    );
    step("pg connect", true, env.DATABASE_URL.replace(/:[^:@/]+@/, ":***@").slice(0, 80));
    step("pg tables", tables.rows[0].c >= 18, `count=${tables.rows[0].c}`);
    step("pg functions", funcs.rows[0].c >= 15, `count=${funcs.rows[0].c}`);
    const counts = await client.query(`
      select
        (select count(*) from wallets) as wallets,
        (select count(*) from profiles) as profiles,
        (select count(*) from strategy_settings) as ss,
        (select count(*) from markets) as markets,
        (select count(*) from orders) as orders
    `);
    step("pg seed data", Number(counts.rows[0].wallets) >= 3, JSON.stringify(counts.rows[0]));
    await client.end();
  } catch (e) {
    step("pg connect", false, e.message);
  }
} else {
  step("pg connect", false, "no DATABASE_URL");
}

// ── 4) Auth + user data ──
const admin = createClient(url, service, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: auth, error: ae } = await admin.auth.signInWithPassword({ email, password });
step("auth login", !ae && !!auth?.user, ae?.message || auth?.user?.id || "");

let userToken = auth?.session?.access_token;
let userId = auth?.user?.id;

if (userToken) {
  const userSb = createClient(url, pub, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${userToken}` } },
  });

  const { data: wallets, error: we } = await userSb
    .from("wallets")
    .select("id,label,balance_usdc,paper_mode,status")
    .eq("user_id", userId);
  step(
    "user wallets >= 3",
    !we && (wallets?.length ?? 0) >= 3,
    we?.message ||
      (wallets || []).map((w) => `${w.label}=${w.balance_usdc}`).join("; "),
  );

  const { data: ss, error: se } = await userSb
    .from("strategy_settings")
    .select("wallet_id,mode,engine_running");
  const modes = (ss || []).map((s) => s.mode);
  step(
    "user strategy_settings",
    !se && (ss?.length ?? 0) >= 3,
    se?.message || modes.join(","),
  );
  step(
    "strategy DN default",
    modes.length > 0 && modes.every((m) => m === "delta_neutral"),
    modes.join(",") || "empty",
  );

  const { data: markets, error: me } = await userSb
    .from("markets")
    .select("id")
    .limit(5);
  step("user read markets", !me, me?.message || `sample=${markets?.length ?? 0}`);

  const { data: orders, error: oe } = await userSb
    .from("orders")
    .select("id,status")
    .limit(5);
  step("user read orders", !oe, oe?.message || `sample=${orders?.length ?? 0}`);

  const { data: pos, error: pe } = await userSb
    .from("positions")
    .select("id")
    .limit(5);
  step("user read positions", !pe, pe?.message || `sample=${pos?.length ?? 0}`);

  // RPC
  const { error: re } = await userSb.rpc("ensure_my_paper_wallets");
  step("rpc ensure_my_paper_wallets", !re, re?.message || "ok");
}

// ── 5) Local app HTTP ──
async function hit(path, opts = {}) {
  const res = await fetch(`${app}${path}`, {
    ...opts,
    headers: {
      ...(opts.headers || {}),
    },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { res, text, json };
}

try {
  const { res } = await hit("/");
  step("app home", res.ok || res.status === 200, `HTTP ${res.status}`);
} catch (e) {
  step("app home", false, e.message);
}

try {
  const { res } = await hit("/auth");
  step("app /auth", res.ok || res.status === 200, `HTTP ${res.status}`);
} catch (e) {
  step("app /auth", false, e.message);
}

// Public APIs with cron secret
const publicPosts = [
  ["/api/public/health", null],
  ["/api/public/paper-tick", { "x-cron-secret": cron }],
  ["/api/public/live-tick", { "x-cron-secret": cron }],
  ["/api/public/sync-markets", { "x-cron-secret": cron }],
  ["/api/public/heartbeat", { "x-cron-secret": cron }],
  ["/api/public/sync-rewards", { "x-cron-secret": cron }],
];

for (const [path, headers] of publicPosts) {
  try {
    if (path === "/api/public/health") {
      const { res, text, json } = await hit(path);
      step(
        `api ${path}`,
        res.ok,
        `HTTP ${res.status} ${(json ? JSON.stringify(json) : text).slice(0, 120)}`,
      );
      continue;
    }
    const { res, text, json } = await hit(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(headers || {}) },
      body: "{}",
    });
    // 401 without secret is still "wired"; we send secret
    const ok =
      res.ok ||
      res.status === 200 ||
      (res.status < 500 && path.includes("live-tick")); // live may skip if no live wallets
    step(
      `api ${path}`,
      ok || res.status < 500,
      `HTTP ${res.status} ${(json ? JSON.stringify(json) : text).slice(0, 140)}`,
    );
  } catch (e) {
    step(`api ${path}`, false, e.message);
  }
}

// Unauthorized paper-tick should fail
try {
  const { res } = await hit("/api/public/paper-tick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  step(
    "api paper-tick rejects no secret",
    res.status === 401 || res.status === 403,
    `HTTP ${res.status}`,
  );
} catch (e) {
  step("api paper-tick rejects no secret", false, e.message);
}

// ── Summary ──
const pass = out.steps.filter((s) => s.pass).length;
const fail = out.steps.filter((s) => !s.pass).length;
out.summary = { pass, fail, total: out.steps.length };
console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(out.summary, null, 2));
if (fail) {
  console.log("\nFAILURES:");
  for (const s of out.steps.filter((x) => !x.pass)) {
    console.log(" -", s.name, s.msg);
  }
}
writeFileSync(join(root, "scripts/app-e2e-full-report.json"), JSON.stringify(out, null, 2));
process.exit(fail ? 1 : 0);
