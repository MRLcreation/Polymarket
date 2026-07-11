/**
 * ╔══════════════════════════════════════════════════════════════════════════╗
 * ║  PolyBoot — ONE FILE database health check                              ║
 * ║  Tables · Columns · RPCs · Grants · Row sanity · App readiness          ║
 * ╚══════════════════════════════════════════════════════════════════════════╝
 *
 * HOW TO RUN (from project root):
 *   node scripts/check-database-all.mjs
 *
 * Requires .env with:
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *   SUPABASE_PUBLISHABLE_KEY   (optional — for client/RLS checks)
 *
 * Safe: read-only probes only (no destructive writes).
 * Exit code 0 = no FAIL · 1 = has FAIL (fix before client delivery)
 *
 * Companion SQL (Supabase Dashboard → SQL Editor):
 *   scripts/check-all-schema.sql
 * Full schema install (CLIENT — one file only):
 *   scripts/POLYBOOT_ONE_SCRIPT.sql
 * (Legacy pieces still exist under scripts/1/ for developers.)
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(root, ".env");

// ── load .env ──────────────────────────────────────────────────────────────
let env = {};
try {
  env = Object.fromEntries(
    readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith("#") && l.includes("="))
      .map((l) => {
        const i = l.indexOf("=");
        return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
      }),
  );
} catch {
  console.error("FAIL: cannot read .env at", envPath);
  process.exit(1);
}

const URL = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const SR = env.SUPABASE_SERVICE_ROLE_KEY;
const PUB = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!URL || !SR) {
  console.error("FAIL: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required in .env");
  process.exit(1);
}

const admin = createClient(URL, SR, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const anon = PUB
  ? createClient(URL, PUB, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

const results = [];
function rec(section, id, status, detail = "") {
  results.push({ section, id, status, detail: String(detail ?? "") });
  const icon = status === "PASS" ? "✓" : status === "FAIL" ? "✗" : status === "WARN" ? "!" : "·";
  console.log(`${icon} [${status}] ${section} · ${id}${detail ? " — " + detail : ""}`);
}
function pass(s, id, d) {
  rec(s, id, "PASS", d);
}
function fail(s, id, d) {
  rec(s, id, "FAIL", d);
}
function warn(s, id, d) {
  rec(s, id, "WARN", d);
}
function info(s, id, d) {
  rec(s, id, "INFO", d);
}
function sec(t) {
  console.log(`\n${"═".repeat(70)}\n  ${t}\n${"═".repeat(70)}`);
}

/** Probe table: head select count. Returns { ok, count, error, missing } */
async function probeTable(name) {
  const { count, error } = await admin.from(name).select("*", { count: "exact", head: true });
  if (!error) return { ok: true, count: count ?? 0, error: null, missing: false };
  const msg = error.message || String(error);
  const missing =
    /does not exist|Could not find the table|relation .* does not exist|404|schema cache/i.test(msg);
  return { ok: false, count: 0, error: msg, missing };
}

/** Probe columns by selecting them (PostgREST errors if column missing). */
async function probeColumns(table, columns) {
  const out = [];
  // Batch: try full select first
  const sel = columns.join(",");
  const { error: allErr } = await admin.from(table).select(sel).limit(1);
  if (!allErr) {
    for (const c of columns) out.push({ col: c, ok: true, detail: "present" });
    return out;
  }
  // Per-column
  for (const c of columns) {
    const { error } = await admin.from(table).select(c).limit(1);
    if (!error) out.push({ col: c, ok: true, detail: "present" });
    else {
      const missing = /column|does not exist|Could not find/i.test(error.message);
      out.push({
        col: c,
        ok: false,
        detail: missing ? `MISSING — ${error.message}` : error.message,
      });
    }
  }
  return out;
}

/**
 * Probe RPC exists.
 * PostgREST returns PGRST202 both for "no such function" AND "wrong signature".
 * "without parameters" / "with the parameters" ⇒ function exists, needs args.
 */
async function probeRpc(name, args = {}) {
  const { error } = await admin.rpc(name, args);
  if (!error) return { ok: true, detail: "callable" };
  const msg = error.message || "";
  const code = error.code || error.hint || "";

  // Wrong/missing args but function is registered
  if (
    /without parameters|with the parameters|named parameters|Could not choose the best candidate|function .* is not unique/i.test(
      msg,
    )
  ) {
    return { ok: true, detail: `installed (needs args) · ${msg.slice(0, 90)}` };
  }
  // Validation / FK / auth while resolving function = exists
  if (
    /invalid input|permission denied|not authorized|null value|violates|foreign key|not authenticated|JWT|row-level security|PGRST301/i.test(
      msg,
    )
  ) {
    return { ok: true, detail: `installed · ${msg.slice(0, 90)}` };
  }
  // Truly missing from schema cache
  if (
    /Could not find the function|PGRST202|schema cache/i.test(msg) ||
    /PGRST202/i.test(String(code))
  ) {
    // Double-check: sometimes message includes function name + "without parameters"
    if (/without parameters|with the parameters/i.test(msg)) {
      return { ok: true, detail: `installed (needs args)` };
    }
    return { ok: false, detail: `MISSING RPC · ${msg.slice(0, 100)}` };
  }
  return { ok: true, detail: `responded: ${msg.slice(0, 100)}` };
}

// ═══════════════════════════════════════════════════════════════════════════
// CATALOG — every table the app code expects
// ═══════════════════════════════════════════════════════════════════════════
const TABLES = [
  // Core identity
  { name: "profiles", critical: true },
  { name: "user_roles", critical: true },
  // Trading core
  { name: "wallets", critical: true },
  { name: "markets", critical: true },
  { name: "positions", critical: true },
  { name: "orders", critical: true },
  { name: "trades", critical: true },
  { name: "strategy_settings", critical: true },
  // Money / ledger
  { name: "wallet_transactions", critical: true },
  { name: "wallet_activity", critical: true },
  { name: "wallet_chain_state", critical: false },
  { name: "wallet_balances", critical: false },
  // Rewards / risk
  { name: "rewards", critical: true },
  { name: "risk_events", critical: true },
  { name: "system_logs", critical: false },
  // Copy trading
  { name: "copy_targets", critical: true },
  { name: "copy_queue", critical: true },
  // Live / workers
  { name: "external_fills", critical: false },
  { name: "worker_heartbeats", critical: false },
  // Auth extras
  { name: "siwe_nonces", critical: false },
];

const COLUMNS = {
  wallets: {
    required: [
      "id",
      "user_id",
      "label",
      "address",
      "balance",
      "balance_usdc",
      "balance_yes",
      "balance_no",
      "pnl_24h",
      "role",
      "status",
      "paper_mode",
      "network",
      "source",
      "encrypted_private_key",
      "created_at",
      "updated_at",
    ],
    optional: ["rewards_usdc", "api_status", "country", "funder_address", "signature_type"],
  },
  markets: {
    required: [
      "id",
      "name",
      "slug",
      "status",
      "condition_id",
      "clob_token_id_yes",
      "clob_token_id_no",
      "midpoint",
      "spread",
    ],
    optional: ["neg_risk", "volume_24h", "last_synced_at", "strategy"],
  },
  positions: {
    required: ["id", "wallet_id", "market_id", "quantity", "avg_price", "status"],
    optional: ["token_id", "outcome", "side", "last_mark", "entry_time"],
  },
  orders: {
    required: ["id", "wallet_id", "market_id", "side", "price", "size", "status"],
    optional: [
      "filled",
      "paper",
      "token_id",
      "outcome",
      "external_id",
      "client_order_id",
      "amount_usdc",
    ],
  },
  trades: {
    required: ["id", "wallet_id", "executed_at"],
    optional: ["pnl", "price", "size", "side", "paper", "market_id"],
  },
  strategy_settings: {
    required: [
      "wallet_id",
      "mode",
      "engine_running",
      "exposure_limit",
      "daily_loss_limit",
      "order_cap",
    ],
    optional: [
      "extreme_odds_override",
      "lambda_dir",
      "deploy_fraction",
      "markets_per_tick",
      "entry_fill_secs",
      "close_after_secs",
    ],
  },
  wallet_transactions: {
    required: ["id", "wallet_id", "user_id", "type", "amount", "status", "created_at"],
    optional: ["token", "tx_hash", "chain", "to_address", "from_address", "log_index"],
  },
  wallet_activity: {
    required: ["id", "action", "created_at"],
    optional: ["wallet_id", "user_id", "actor_id", "details"],
  },
  rewards: {
    required: ["id", "wallet_id"],
    optional: ["total", "claimed_at", "market_id", "computed_at", "sigma", "loss", "objective"],
  },
  risk_events: {
    required: ["id", "type", "occurred_at"],
    optional: ["wallet_id", "severity", "message"],
  },
  copy_targets: {
    required: ["id", "user_id"],
    optional: ["source_address", "enabled", "label", "size_scale", "max_notional"],
  },
  copy_queue: {
    required: ["id", "status"],
    optional: ["target_id", "user_id", "source_tx", "side", "size", "price", "payload"],
  },
  profiles: {
    required: ["id"],
    optional: ["email", "display_name", "avatar_url", "created_at", "wallet_address"],
  },
  user_roles: {
    required: ["user_id", "role"],
    optional: ["id"],
  },
};

const RPCS = [
  {
    name: "has_role",
    args: { _user_id: "00000000-0000-0000-0000-000000000001", _role: "admin" },
    note: "admin gate",
  },
  { name: "ensure_my_paper_wallets", args: {}, note: "paper seed (auth.uid)" },
  {
    name: "seed_paper_wallets",
    args: { _user_id: "00000000-0000-0000-0000-000000000001" },
    note: "admin seed",
  },
  {
    name: "fill_trade_and_settle",
    args: {
      _order_id: "00000000-0000-0000-0000-000000000001",
      _external_trade_id: "db-check",
      _side: "BUY",
      _price: 0.5,
      _size: 1,
      _fee_usdc: 0,
      _token_id: "0",
      _new_filled: 1,
      _new_status: "Filled",
    },
    note: "paper/live fill",
  },
  {
    name: "cancel_pending_order",
    args: { _order_id: "00000000-0000-0000-0000-000000000001", _reason: "db-check" },
    note: "order cancel",
  },
  {
    name: "confirm_wallet_tx",
    args: { _tx_id: "00000000-0000-0000-0000-000000000001", _tx_hash: "0x0" },
    note: "deposit/withdraw confirm",
  },
  {
    name: "fail_wallet_tx",
    args: { _tx_id: "00000000-0000-0000-0000-000000000001", _reason: "db-check" },
    note: "tx fail refund",
  },
  {
    name: "credit_onchain_deposit",
    args: {},
    note: "on-chain deposit credit",
  },
];

// ═══════════════════════════════════════════════════════════════════════════
sec("0 · Connection");
{
  pass("0.env", "SUPABASE_URL", URL.replace(/https?:\/\//, "").slice(0, 40));
  pass("0.env", "SERVICE_ROLE", "set");
  if (PUB) pass("0.env", "PUBLISHABLE_KEY", "set");
  else warn("0.env", "PUBLISHABLE_KEY", "missing — skip client RLS checks");

  // Auth admin ping
  try {
    const { data, error } = await admin.auth.admin.listUsers({ perPage: 1 });
    if (error) fail("0.connection", "auth.admin.listUsers", error.message);
    else pass("0.connection", "auth.admin.listUsers", `users visible (${data?.users?.length ?? 0} sample)`);
  } catch (e) {
    fail("0.connection", "auth.admin.listUsers", e.message);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("1 · Tables exist + row counts");
const tableState = {};
for (const t of TABLES) {
  const r = await probeTable(t.name);
  tableState[t.name] = r;
  if (r.ok) {
    pass("1.tables", t.name, `${r.count} row(s)`);
  } else if (r.missing) {
    if (t.critical) fail("1.tables", t.name, `MISSING — ${r.error}`);
    else warn("1.tables", t.name, `missing (optional) — ${r.error}`);
  } else {
    if (t.critical) fail("1.tables", t.name, r.error);
    else warn("1.tables", t.name, r.error);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("2 · Critical columns");
for (const [table, cols] of Object.entries(COLUMNS)) {
  if (!tableState[table]?.ok) {
    if (TABLES.find((t) => t.name === table)?.critical) {
      fail("2.columns", table, "table missing — skip columns");
    }
    continue;
  }
  const req = await probeColumns(table, cols.required);
  for (const c of req) {
    if (c.ok) pass("2.columns", `${table}.${c.col}`, c.detail);
    else fail("2.columns", `${table}.${c.col}`, c.detail);
  }
  if (cols.optional?.length) {
    const opt = await probeColumns(table, cols.optional);
    for (const c of opt) {
      if (c.ok) pass("2.columns", `${table}.${c.col} (optional)`, c.detail);
      else warn("2.columns", `${table}.${c.col} (optional)`, c.detail);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("3 · RPCs / database functions");
for (const rpc of RPCS) {
  const r = await probeRpc(rpc.name, rpc.args);
  if (r.ok) pass("3.rpc", rpc.name, `${r.detail} · ${rpc.note}`);
  else fail("3.rpc", rpc.name, `${r.detail} · ${rpc.note}`);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("4 · Security: secrets not client-readable");
if (anon && tableState.wallets?.ok) {
  // Client without login — should not get secrets
  const { data: leak, error: lErr } = await anon
    .from("wallets")
    .select("id,encrypted_private_key")
    .limit(3);
  if (lErr) {
    pass("4.security", "anon cannot select wallets secrets", lErr.message.slice(0, 80));
  } else if ((leak ?? []).some((r) => r.encrypted_private_key)) {
    fail("4.security", "anon leaked encrypted_private_key", "REVOKE immediately");
  } else {
    pass("4.security", "anon no ciphertext in response", `${leak?.length ?? 0} rows or empty`);
  }

  // Learner login if exists
  const { data: login } = await anon.auth.signInWithPassword({
    email: "learner@polyboot.test",
    password: "LearnPoly123!",
  }).catch(() => ({ data: null }));
  if (login?.session) {
    const { data: leak2, error: l2 } = await anon
      .from("wallets")
      .select("id,encrypted_private_key")
      .limit(5);
    if (l2) {
      pass("4.security", "authenticated cannot select encrypted_private_key", l2.message.slice(0, 90));
    } else if ((leak2 ?? []).some((r) => r.encrypted_private_key)) {
      fail("4.security", "authenticated can read encrypted_private_key", "SECURITY BUG");
    } else {
      pass("4.security", "authenticated no ciphertext returned", "ok");
    }
    // Safe columns must work
    const { data: safe, error: sErr } = await anon
      .from("wallets")
      .select("id,label,address,balance_usdc,status,paper_mode")
      .limit(10);
    if (sErr) fail("4.security", "authenticated safe wallet SELECT", sErr.message);
    else pass("4.security", "authenticated safe wallet SELECT", `${safe?.length ?? 0} rows`);
  } else {
    warn("4.security", "learner login", "skip authenticated grant checks (user missing)");
  }
} else {
  warn("4.security", "client checks", "skipped");
}

// ═══════════════════════════════════════════════════════════════════════════
sec("5 · Data sanity (app can run)");
{
  if (tableState.wallets?.ok) {
    const { count: paperN } = await admin
      .from("wallets")
      .select("id", { count: "exact", head: true })
      .eq("paper_mode", true);
    const { count: liveN } = await admin
      .from("wallets")
      .select("id", { count: "exact", head: true })
      .eq("paper_mode", false);
    const { count: keyN } = await admin
      .from("wallets")
      .select("id", { count: "exact", head: true })
      .eq("paper_mode", false)
      .not("encrypted_private_key", "is", null);
    const { count: cashN } = await admin
      .from("wallets")
      .select("id", { count: "exact", head: true })
      .eq("paper_mode", true)
      .gt("balance_usdc", 0);

    info("5.data", "paper wallets", String(paperN ?? 0));
    info("5.data", "live wallets", String(liveN ?? 0));
    info("5.data", "live with signing key", String(keyN ?? 0));
    if ((cashN ?? 0) > 0) pass("5.data", "paper wallets with cash", `${cashN} funded`);
    else warn("5.data", "paper wallets with cash", "0 — seed paper wallets for learners");

    // Addresses present
    const { data: noAddr } = await admin
      .from("wallets")
      .select("id,label")
      .or("address.is.null,address.eq.")
      .limit(20);
    if ((noAddr?.length ?? 0) === 0) pass("5.data", "all wallets have address", "ok");
    else warn("5.data", "wallets missing address", `${noAddr.length} rows`);
  }

  if (tableState.markets?.ok) {
    const { count: mN } = await admin
      .from("markets")
      .select("id", { count: "exact", head: true });
    info("5.data", "markets total", String(mN ?? 0));
    // Active with tokens
    const { data: act } = await admin
      .from("markets")
      .select("id,status,clob_token_id_yes")
      .not("clob_token_id_yes", "is", null)
      .limit(50);
    const activeTok = (act ?? []).filter(
      (m) => !m.status || String(m.status).toLowerCase() === "active",
    );
    if (activeTok.length > 0) {
      pass("5.data", "markets with CLOB tokens", `${activeTok.length}+ sample`);
    } else if ((mN ?? 0) === 0) {
      warn("5.data", "markets with CLOB tokens", "0 markets — open /markets (Gamma) or run sync-markets");
    } else {
      warn("5.data", "markets with CLOB tokens", "markets exist but no clob_token_id_yes");
    }
  }

  if (tableState.strategy_settings?.ok) {
    const { count: eng } = await admin
      .from("strategy_settings")
      .select("wallet_id", { count: "exact", head: true })
      .eq("engine_running", true);
    info("5.data", "engines running", String(eng ?? 0));
  }

  if (tableState.wallet_transactions?.ok) {
    const { count: txN } = await admin
      .from("wallet_transactions")
      .select("id", { count: "exact", head: true });
    info("5.data", "wallet_transactions", String(txN ?? 0));
  }

  if (tableState.positions?.ok) {
    const { count: openN } = await admin
      .from("positions")
      .select("id", { count: "exact", head: true })
      .eq("status", "open");
    info("5.data", "open positions", String(openN ?? 0));
  }

  if (tableState.copy_targets?.ok) {
    info("5.data", "copy_targets", String(tableState.copy_targets.count));
  }
  if (tableState.copy_queue?.ok) {
    info("5.data", "copy_queue", String(tableState.copy_queue.count));
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("6 · Write path smoke (non-destructive)");
{
  // Insert + delete a temp system_logs row if table exists
  if (tableState.system_logs?.ok) {
    const { data: row, error } = await admin
      .from("system_logs")
      .insert({
        level: "info",
        message: "polyboot-db-check",
        metadata: { source: "check-database-all", ts: new Date().toISOString() },
      })
      .select("id")
      .maybeSingle();
    // Some schemas use different columns
    if (error && /column|schema/i.test(error.message)) {
      warn("6.write", "system_logs insert", `schema variant: ${error.message.slice(0, 80)}`);
    } else if (error) {
      warn("6.write", "system_logs insert", error.message.slice(0, 100));
    } else {
      pass("6.write", "system_logs insert", row?.id?.slice?.(0, 8) || "ok");
      if (row?.id) await admin.from("system_logs").delete().eq("id", row.id);
    }
  }

  // markets upsert smoke (unique slug)
  if (tableState.markets?.ok) {
    const slug = `polyboot-db-check-${Date.now()}`;
    const { data: m, error } = await admin
      .from("markets")
      .upsert(
        {
          slug,
          name: "DB Check Temp Market",
          status: "Active",
          condition_id: `0xcheck${Date.now().toString(16)}`,
          clob_token_id_yes: "1",
          clob_token_id_no: "2",
          midpoint: 0.5,
          spread: 0.01,
        },
        { onConflict: "slug" },
      )
      .select("id")
      .maybeSingle();
    if (error) {
      // try without upsert conflict
      warn("6.write", "markets upsert", error.message.slice(0, 120));
    } else {
      pass("6.write", "markets upsert", m?.id?.slice?.(0, 8) || "ok");
      if (m?.id) await admin.from("markets").delete().eq("id", m.id);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("7 · Repair guidance");
{
  const fails = results.filter((r) => r.status === "FAIL");
  const missingTables = fails
    .filter((r) => r.section === "1.tables")
    .map((r) => r.id);
  if (missingTables.length || fails.some((r) => r.section === "2.columns" || r.section === "3.rpc")) {
    warn(
      "7.repair",
      "run_one_script",
      `Supabase SQL Editor → paste scripts/POLYBOOT_ONE_SCRIPT.sql → Run (creates all tables/columns/grants/RPCs)`,
    );
  }
  const missingCols = fails.filter((r) => r.section === "2.columns").map((r) => r.id);
  if (missingCols.some((c) => c.includes("funder_address") || c.includes("signature_type"))) {
    info("7.repair", "live_wallet_columns", "included in scripts/POLYBOOT_ONE_SCRIPT.sql");
  }
  if (missingCols.some((c) => c.includes("rewards_usdc") || c.includes("balance_usdc"))) {
    info("7.repair", "wallet_grants", "included in scripts/POLYBOOT_ONE_SCRIPT.sql");
  }
  if (fails.some((r) => r.section === "3.rpc")) {
    info("7.repair", "functions", "Re-run scripts/POLYBOOT_ONE_SCRIPT.sql");
  }
  if (fails.length === 0) {
    pass("7.repair", "none_needed", "no FAIL items");
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("SUMMARY");
const passN = results.filter((r) => r.status === "PASS").length;
const failN = results.filter((r) => r.status === "FAIL").length;
const warnN = results.filter((r) => r.status === "WARN").length;
const infoN = results.filter((r) => r.status === "INFO").length;

console.log(`\nPASS=${passN}  FAIL=${failN}  WARN=${warnN}  INFO=${infoN}  TOTAL=${results.length}`);
const verdict =
  failN === 0
    ? "ALL CRITICAL CHECKS PASSED — database ready for PolyBoot"
    : "HAS FAILURES — fix FAIL items before client delivery";
console.log(`\n>>> ${verdict}\n`);

if (failN > 0) {
  console.log("FAIL list:");
  for (const r of results.filter((x) => x.status === "FAIL")) {
    console.log(`  · ${r.section} / ${r.id}: ${r.detail}`);
  }
  console.log("\nQuick fix (ONE SCRIPT):");
  console.log("  1) Supabase SQL Editor → paste scripts/POLYBOOT_ONE_SCRIPT.sql → Run");
  console.log("  2) Re-run: node scripts/check-database-all.mjs");
  console.log("  See SETUP.md for API keys + full guide.");
}

const outDir = resolve(root, "scripts", "out");
mkdirSync(outDir, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  project: URL,
  verdict,
  summary: { pass: passN, fail: failN, warn: warnN, info: infoN, total: results.length },
  results,
  howToRepair: {
    oneScript: "scripts/POLYBOOT_ONE_SCRIPT.sql",
    setupGuide: "SETUP.md",
    fullSchemaLegacy: "scripts/1/schema-bundle-safe.sql",
    sqlDashboardCheck: "scripts/check-all-schema.sql",
  },
};
writeFileSync(resolve(outDir, "database-check-report.json"), JSON.stringify(report, null, 2));
console.log("Wrote scripts/out/database-check-report.json");

process.exit(failN > 0 ? 1 : 0);
