import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync, readdirSync, statSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const report = { ok: true, checks: [], fails: [] };

function ok(name, pass, detail = "") {
  report.checks.push({ name, pass: !!pass, detail });
  if (!pass) {
    report.ok = false;
    report.fails.push(`${name}: ${detail}`);
  }
  console.log(`${pass ? "PASS" : "FAIL"} | ${name}${detail ? " — " + detail : ""}`);
}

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

// 1) Structure
const paths = [
  "src/lib/paper-tick-simple.server.ts",
  "src/lib/dn-strategy.ts",
  "src/lib/auth.functions.ts",
  "src/lib/portfolio.ts",
  "src/lib/background-worker.server.ts",
  "src/server.ts",
  "src/routes/auth.tsx",
  "package.json",
  "supabase/migrations",
  "scripts/POLYBOOT_FULL_MIGRATION_BUNDLE.sql",
  "node_modules",
];
for (const p of paths) ok(`path ${p}`, existsSync(join(root, p)));

const migs = readdirSync(join(root, "supabase", "migrations")).filter((f) => f.endsWith(".sql"));
ok("migrations count >= 90", migs.length >= 90, `count=${migs.length}`);

// 2) Env
const must = [
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "VITE_SUPABASE_URL",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
  "WALLET_ENCRYPTION_KEY",
  "CRON_SECRET",
];
for (const k of must) ok(`env ${k}`, !!env[k]);
ok(
  "env points to supabase project",
  /https:\/\/[a-z0-9]+\.supabase\.co/i.test(env.SUPABASE_URL || ""),
  env.SUPABASE_URL || "missing",
);
ok(
  "publishable matches client",
  env.SUPABASE_PUBLISHABLE_KEY === env.VITE_SUPABASE_PUBLISHABLE_KEY,
);
ok(
  ".env service role set",
  !!(env.SUPABASE_SERVICE_ROLE_KEY || "") &&
    (env.SUPABASE_SERVICE_ROLE_KEY.startsWith("sb_secret_") ||
      env.SUPABASE_SERVICE_ROLE_KEY.startsWith("eyJ")),
);

// 3) Strategy code markers
const tick = readFileSync(join(root, "src/lib/paper-tick-simple.server.ts"), "utf8");
ok("strategy withUserTickLock", tick.includes("withUserTickLock"));
ok("strategy ensurePositionRow", tick.includes("ensurePositionRow"));
ok("strategy SET_NEVER_LOSE_MAX", tick.includes("SET_NEVER_LOSE_MAX"));
ok("strategy same-tick re-hedge", tick.includes("RE-HEDGE same-tick") || tick.includes("rehedge-"));
ok("strategy orphan flatten", tick.includes("ORPHAN FLATTEN") || tick.includes("flat-orphan"));
ok("strategy rewards markets", tick.includes("rewards_enabled"));
ok("strategy risk daily loss", tick.includes("dailyLossLimit") || tick.includes("daily_loss_limit"));
ok("dn equal qty builder", readFileSync(join(root, "src/lib/dn-strategy.ts"), "utf8").includes("EQUAL TOKEN QUANTITY") || readFileSync(join(root, "src/lib/dn-strategy.ts"), "utf8").includes("budgetQty"));
ok("auth registerDirect schema probe", readFileSync(join(root, "src/lib/auth.functions.ts"), "utf8").includes("Database is empty") || readFileSync(join(root, "src/lib/auth.functions.ts"), "utf8").includes("profiles"));
ok("portfolio rewards not in ROI trading", readFileSync(join(root, "src/lib/portfolio.ts"), "utf8").includes("tradingEquity"));

// 4) DB + API
const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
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
for (const t of needTables) {
  const { error } = await admin.from(t).select("*").limit(1);
  ok(`rest table ${t}`, !error, error?.message || "");
}

const needFuncs = [
  "handle_new_user",
  "seed_paper_wallets",
  "ensure_my_paper_wallets",
  "fill_trade_and_settle",
  "cancel_pending_order",
];
const pw = env.DB_PASSWORD || "";
const ref = env.SUPABASE_PROJECT_ID || "nhmxkyucyaticfmqatnp";
let pgOk = false;
const pgHosts = [
  env.DATABASE_URL,
  pw
    ? {
        host: "aws-1-ap-south-1.pooler.supabase.com",
        port: 6543,
        user: `postgres.${ref}`,
        password: pw,
        database: "postgres",
        ssl: { rejectUnauthorized: false },
        connectionTimeoutMillis: 20000,
      }
    : null,
  pw
    ? {
        host: "aws-0-ap-southeast-1.pooler.supabase.com",
        port: 6543,
        user: `postgres.${ref}`,
        password: pw,
        database: "postgres",
        ssl: { rejectUnauthorized: false },
        connectionTimeoutMillis: 20000,
      }
    : null,
].filter(Boolean);
try {
  let c = null;
  for (const cfg of pgHosts) {
    const client =
      typeof cfg === "string"
        ? new pg.Client({
            connectionString: cfg,
            ssl: { rejectUnauthorized: false },
            connectionTimeoutMillis: 20000,
          })
        : new pg.Client(cfg);
    try {
      await client.connect();
      c = client;
      break;
    } catch {
      try {
        await client.end();
      } catch {
        /* */
      }
    }
  }
  if (!c) throw new Error("no pg host");
  pgOk = true;
  const t = await c.query(
    `select count(*)::int as n from information_schema.tables where table_schema='public' and table_type='BASE TABLE'`,
  );
  const f = await c.query(
    `select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'`,
  );
  const names = new Set(f.rows.map((r) => r.proname));
  ok("pg connect", true, `tables=${t.rows[0].n} funcs=${f.rows.length}`);
  ok("pg tables >= 18", t.rows[0].n >= 18, `n=${t.rows[0].n}`);
  for (const fn of needFuncs) ok(`pg func ${fn}`, names.has(fn));
  // trigger
  const tr = await c.query(
    `select 1 from pg_trigger where tgname='on_auth_user_created' limit 1`,
  );
  ok("pg trigger on_auth_user_created", tr.rows.length > 0);
  await c.end();
} catch (e) {
  ok("pg connect", false, e.message);
}

// 5) Auth + wallets
const email = "chainforge.app@gmail.com";
const password = "chainforge.app@gmail.com";
const anon = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: sess, error: loginErr } = await anon.auth.signInWithPassword({ email, password });
ok("auth login", !loginErr && !!sess?.session, loginErr?.message || "");
if (sess?.user) {
  const { data: wallets, error: wErr } = await admin
    .from("wallets")
    .select("id,label,balance_usdc,paper_mode,status")
    .eq("user_id", sess.user.id);
  ok("user has paper wallets", !wErr && (wallets?.length || 0) >= 3, wErr?.message || `count=${wallets?.length || 0}`);
  const cash = (wallets || []).reduce((a, w) => a + Number(w.balance_usdc || 0), 0);
  ok("paper cash seeded", cash >= 25000, `cash=${cash}`);
  const ids = (wallets || []).map((w) => w.id);
  if (ids.length) {
    const { data: ss } = await admin
      .from("strategy_settings")
      .select("mode,engine_running")
      .in("wallet_id", ids);
    const allDn = (ss || []).every((s) => s.mode === "delta_neutral");
    ok("settings delta_neutral", allDn, (ss || []).map((s) => s.mode).join(","));
  }
}

// 6) Localhost
try {
  const r = await fetch(env.APP_HOST || "http://localhost:8080/", {
    signal: AbortSignal.timeout(12000),
  });
  ok("localhost home", r.ok || r.status < 500, `http=${r.status}`);
  const a = await fetch((env.APP_HOST || "http://localhost:8080") + "/auth", {
    signal: AbortSignal.timeout(12000),
  });
  ok("localhost auth", a.ok || a.status < 500, `http=${a.status}`);
} catch (e) {
  ok("localhost home", false, e.message);
  ok("localhost auth", false, "server down — run npm run dev");
}

// 7) Cron paper-tick smoke (if up)
try {
  const app = (env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
  const res = await fetch(app + "/api/public/paper-tick", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-cron-secret": env.CRON_SECRET || "",
    },
    body: "{}",
    signal: AbortSignal.timeout(120000),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 120) };
  }
  ok("paper-tick endpoint", res.ok, `http=${res.status} body=${JSON.stringify(body).slice(0, 160)}`);
} catch (e) {
  ok("paper-tick endpoint", false, e.message);
}

console.log("\n=== SUMMARY ===");
console.log(
  JSON.stringify(
    {
      ok: report.ok,
      pass: report.checks.filter((c) => c.pass).length,
      fail: report.checks.filter((c) => !c.pass).length,
      total: report.checks.length,
      fails: report.fails,
    },
    null,
    2,
  ),
);
process.exit(report.ok ? 0 : 1);
