/**
 * Full E2E: auth → wallets → paper trading → live readiness → CLOB balance
 *
 * Usage: node scripts/e2e-full-trading.mjs
 * Does NOT delete accounts. Uses learner@polyboot.test (resets password to known).
 */
import { createClient } from "@supabase/supabase-js";
import { createDecipheriv, createHash } from "crypto";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { Wallet } from "ethers";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const url = env.SUPABASE_URL;
const pub = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY;
const sr = env.SUPABASE_SERVICE_ROLE_KEY;
const APP = process.env.APP_HOST || "http://localhost:8080";
const LEARNER_EMAIL = "learner@polyboot.test";
const LEARNER_PASS = "LearnPoly123!";

const results = [];
function ok(name, pass, detail = "") {
  results.push({ name, pass: !!pass, detail: String(detail || "") });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}
function section(t) {
  console.log(`\n══ ${t} ══`);
}

function decryptSecret(payload) {
  const raw = env.WALLET_ENCRYPTION_KEY;
  if (!raw) throw new Error("WALLET_ENCRYPTION_KEY missing");
  const key = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, "hex")
    : createHash("sha256").update(raw).digest();
  const buf = Buffer.from(payload, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

if (!url || !pub || !sr) {
  console.error("Missing SUPABASE_URL / PUBLISHABLE / SERVICE_ROLE");
  process.exit(1);
}

const admin = createClient(url, sr, { auth: { persistSession: false, autoRefreshToken: false } });
const user = createClient(url, pub, { auth: { persistSession: false, autoRefreshToken: false } });

// ── 0) App health ──────────────────────────────────────────────────────────
section("0 · App & env");
{
  try {
    const r = await fetch(`${APP}/api/public/health`, { signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    ok("App /api/public/health", r.ok && j.status === "ok", `db=${j.services?.database} engine=${j.services?.trading_engine}`);
  } catch (e) {
    ok("App /api/public/health", false, e.message);
  }
  ok("WALLET_ENCRYPTION_KEY set", !!env.WALLET_ENCRYPTION_KEY);
  ok("CRON_SECRET set", !!env.CRON_SECRET);
  ok("POLYGON_RPC_URL set", !!env.POLYGON_RPC_URL);
}

// ── 1) Auth ────────────────────────────────────────────────────────────────
section("1 · Auth");
let learnerId = null;
{
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 100 });
  let u = list?.users?.find((x) => x.email === LEARNER_EMAIL);
  if (!u) {
    const { data, error } = await admin.auth.admin.createUser({
      email: LEARNER_EMAIL,
      password: LEARNER_PASS,
      email_confirm: true,
      user_metadata: { display_name: "Learner" },
    });
    ok("Create learner", !error, error?.message || data.user?.id);
    u = data?.user;
  } else {
    await admin.auth.admin.updateUserById(u.id, { password: LEARNER_PASS });
    ok("Reset learner password", true, LEARNER_EMAIL);
  }
  learnerId = u?.id ?? null;
  const { data: login, error: lErr } = await user.auth.signInWithPassword({
    email: LEARNER_EMAIL,
    password: LEARNER_PASS,
  });
  ok("Learner sign-in", !lErr && !!login.session, lErr?.message || `uid=${learnerId?.slice(0, 8)}`);
}

// ── 2) Wallet process ──────────────────────────────────────────────────────
section("2 · Wallet process");
let paperIds = [];
let liveIds = [];
let liveWallet = null;
{
  // ensure paper via RPC
  const { error: e1 } = await user.rpc("ensure_my_paper_wallets");
  ok("ensure_my_paper_wallets (user)", !e1, e1?.message || "ok");

  // list as user (safe columns only)
  const { data: safe, error: se } = await user
    .from("wallets")
    .select("id,label,paper_mode,balance_usdc,status,address,source")
    .eq("user_id", learnerId)
    .order("created_at");
  ok("User SELECT wallets (safe cols)", !se, se?.message || `${safe?.length ?? 0} rows`);

  // rewards_usdc may deny — document
  const { error: re } = await user
    .from("wallets")
    .select("id,rewards_usdc")
    .eq("user_id", learnerId)
    .limit(1);
  ok(
    "User SELECT rewards_usdc",
    !re,
    re ? `EXPECTED if grants not applied: ${re.message}` : "granted",
  );

  // admin full list
  const { data: all, error: ae } = await admin
    .from("wallets")
    .select(
      "id,label,paper_mode,balance_usdc,balance,status,address,source,encrypted_private_key",
    )
    .eq("user_id", learnerId);
  ok("Admin list user wallets", !ae, `${all?.length ?? 0} total`);

  const paper = (all ?? []).filter((w) => w.paper_mode);
  const live = (all ?? []).filter((w) => !w.paper_mode);
  paperIds = paper.map((w) => w.id);
  liveIds = live.map((w) => w.id);
  liveWallet = live.find((w) => w.encrypted_private_key) || live[0] || null;

  ok("Paper wallets exist", paper.length >= 1, paper.map((w) => `${w.label}=$${Number(w.balance_usdc).toFixed(2)}`).join(", ") || "none");
  const paperCash = paper.reduce((a, w) => a + Number(w.balance_usdc ?? 0), 0);
  ok("Paper cash > 0", paperCash > 0, `total=$${paperCash.toFixed(2)}`);

  ok(
    "Live wallet exists",
    live.length >= 1,
    live.map((w) => `${w.label} ${w.source} key=${!!w.encrypted_private_key}`).join(", ") || "none",
  );

  // strategy_settings upsert (paper start)
  if (paperIds[0]) {
    const { error: sErr } = await admin.from("strategy_settings").upsert(
      {
        wallet_id: paperIds[0],
        engine_running: true,
        mode: "delta_neutral",
        exposure_limit: 5000,
        daily_loss_limit: 500,
        order_cap: 200,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "wallet_id" },
    );
    ok("Paper engine_running=true", !sErr, sErr?.message || paperIds[0].slice(0, 8));
  }

  // wallet_transactions / activity readable
  const { error: txE } = await admin
    .from("wallet_transactions")
    .select("id")
    .eq("user_id", learnerId)
    .limit(5);
  ok("wallet_transactions readable", !txE, txE?.message || "ok");

  // markets for trading
  const { count: mCount, error: mE } = await admin
    .from("markets")
    .select("id", { count: "exact", head: true })
    .eq("status", "Active")
    .not("clob_token_id_yes", "is", null);
  ok("Active CLOB markets", !mE && (mCount ?? 0) > 0, mE?.message || `count=${mCount}`);
}

// ── 3) Paper trading process ───────────────────────────────────────────────
section("3 · Paper trading process");
{
  // portfolio math from admin data
  const { data: paper } = await admin
    .from("wallets")
    .select("id,balance,balance_usdc,rewards_usdc,pnl_24h")
    .eq("user_id", learnerId)
    .eq("paper_mode", true);
  const cash = (paper ?? []).reduce((a, w) => a + Number(w.balance_usdc ?? 0), 0);
  const seed = (paper ?? []).reduce((a, w) => a + Number(w.balance ?? 0), 0);
  const ids = (paper ?? []).map((w) => w.id);

  let posMv = 0;
  let posCount = 0;
  if (ids.length) {
    const { data: pos } = await admin
      .from("positions")
      .select("quantity,avg_price,last_mark")
      .in("wallet_id", ids)
      .eq("status", "open")
      .gt("quantity", 0);
    posCount = pos?.length ?? 0;
    posMv = (pos ?? []).reduce(
      (a, p) => a + Number(p.quantity) * Number(p.last_mark ?? p.avg_price ?? 0),
      0,
    );
  }
  const equity = cash + posMv;
  ok("Paper portfolio equity > 0", equity > 0, `cash=$${cash.toFixed(2)} mv=$${posMv.toFixed(2)} equity=$${equity.toFixed(2)} positions=${posCount}`);

  // open orders / trades tables
  if (ids.length) {
    const { error: oE } = await admin.from("orders").select("id").in("wallet_id", ids).limit(3);
    ok("Paper orders query", !oE, oE?.message || "ok");
    const { data: trades, error: tE } = await admin
      .from("trades")
      .select("id,pnl,side")
      .in("wallet_id", ids)
      .order("executed_at", { ascending: false })
      .limit(5);
    ok("Paper trades query", !tE, tE?.message || `recent=${trades?.length ?? 0}`);
  }

  // paper-tick public endpoint (needs cron secret)
  const cron = env.CRON_SECRET;
  if (cron) {
    try {
      const r = await fetch(`${APP}/api/public/paper-tick`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-cron-secret": cron,
        },
        body: JSON.stringify({ user_id: learnerId }),
        signal: AbortSignal.timeout(45000),
      });
      const text = await r.text();
      let body = text;
      try {
        body = JSON.stringify(JSON.parse(text)).slice(0, 200);
      } catch {
        body = text.slice(0, 200);
      }
      ok("POST /api/public/paper-tick", r.ok || r.status === 200, `HTTP ${r.status} ${body}`);
    } catch (e) {
      ok("POST /api/public/paper-tick", false, e.message);
    }
  } else {
    ok("POST /api/public/paper-tick", false, "CRON_SECRET missing");
  }

  // after tick balances still non-negative
  const { data: paper2 } = await admin
    .from("wallets")
    .select("balance_usdc")
    .eq("user_id", learnerId)
    .eq("paper_mode", true);
  const neg = (paper2 ?? []).some((w) => Number(w.balance_usdc) < -0.01);
  ok("Paper cash non-negative after tick", !neg, `wallets=${paper2?.length}`);
}

// ── 4) Live trading process ────────────────────────────────────────────────
section("4 · Live trading process");
{
  if (!liveWallet?.encrypted_private_key) {
    ok("Live wallet with key", false, "Import a live key on /wallets first");
  } else {
    ok("Live wallet with key", true, `${liveWallet.label} ${liveWallet.address?.slice(0, 12)}…`);

    // decrypt
    let pk;
    try {
      pk = decryptSecret(liveWallet.encrypted_private_key);
      ok("Decrypt live private key", pk.length >= 64, "ok");
    } catch (e) {
      ok("Decrypt live private key", false, e.message);
    }

    if (pk) {
      const signer = new Wallet(pk.startsWith("0x") ? pk : `0x${pk}`);
      ok(
        "Key derives wallet address",
        signer.address.toLowerCase() === String(liveWallet.address).toLowerCase(),
        signer.address,
      );

      // CLOB balance
      try {
        const { ClobClient, Chain, AssetType, SignatureTypeV2, COLLATERAL_TOKEN_DECIMALS } =
          await import("@polymarket/clob-client-v2");
        const host = "https://clob.polymarket.com";
        const boot = new ClobClient({
          host,
          chain: Chain.POLYGON,
          signer,
          retryOnError: true,
        });
        const rawCreds = await boot.createOrDeriveApiKey();
        // SDK may return {key,secret,passphrase} or nested/raw shapes
        const creds = (() => {
          const src = rawCreds?.data && typeof rawCreds.data === "object" ? rawCreds.data : rawCreds;
          if (!src) return null;
          const key = src.key ?? src.apiKey ?? src.api_key;
          const secret = src.secret ?? src.apiSecret ?? src.api_secret;
          const passphrase = src.passphrase ?? src.apiPassphrase ?? src.pass_phrase;
          if (key && secret && passphrase) return { key, secret, passphrase };
          if (rawCreds?.key && rawCreds?.secret) return rawCreds;
          return null;
        })();
        ok(
          "CLOB createOrDeriveApiKey",
          !!creds?.secret && !!creds?.key,
          `secretLen=${(creds?.secret || "").length} rawKeys=${rawCreds ? Object.keys(rawCreds).join(",") : "null"}`,
        );
        if (!creds) throw new Error("empty API creds from CLOB");

        const dec =
          typeof COLLATERAL_TOKEN_DECIMALS === "number" && COLLATERAL_TOKEN_DECIMALS > 0
            ? COLLATERAL_TOKEN_DECIMALS
            : 6;

        async function bal(sig) {
          const c = new ClobClient({
            host,
            chain: Chain.POLYGON,
            signer,
            creds,
            signatureType: sig,
            funderAddress: signer.address,
            retryOnError: true,
          });
          const b = await c.getBalanceAllowance({ asset_type: AssetType.COLLATERAL });
          return Number(b?.balance ?? 0) / 10 ** dec;
        }

        const eoa = await bal(SignatureTypeV2.EOA);
        const p1271 = await bal(SignatureTypeV2.POLY_1271);
        const best = Math.max(eoa, p1271);
        ok("CLOB pUSD (EOA)", true, `$${eoa.toFixed(4)}`);
        ok("CLOB pUSD (POLY_1271)", true, `$${p1271.toFixed(4)}`);
        ok(
          "CLOB pUSD usable (≥ $0.50)",
          best >= 0.5,
          best >= 0.5
            ? `best=$${best.toFixed(4)} → live tick should not report $0`
            : `best=$${best.toFixed(4)} — fund pUSD on this address for live orders`,
        );

        // sync ledger to best
        if (best > 0) {
          await admin.from("wallets").update({ balance_usdc: best }).eq("id", liveWallet.id);
          ok("Sync ledger from CLOB", true, `balance_usdc=$${best.toFixed(4)}`);
        }
      } catch (e) {
        ok("CLOB balance probe", false, e.message?.slice(0, 180));
      }
    }

    // start live engine
    const { error: engE } = await admin.from("strategy_settings").upsert(
      {
        wallet_id: liveWallet.id,
        engine_running: true,
        mode: "delta_neutral",
        exposure_limit: 500,
        daily_loss_limit: 50,
        order_cap: 50,
        extreme_odds_override: true,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "wallet_id" },
    );
    ok("Live engine_running=true", !engE, engE?.message || "started");

    // live-tick endpoint
    const cron = env.CRON_SECRET;
    if (cron) {
      try {
        const r = await fetch(`${APP}/api/public/live-tick`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-cron-secret": cron,
          },
          body: JSON.stringify({ user_id: learnerId }),
          signal: AbortSignal.timeout(60000),
        });
        const text = await r.text();
        let summary = text.slice(0, 280);
        try {
          const j = JSON.parse(text);
          summary = JSON.stringify({
            ok: j.ok,
            placed: j.placed,
            eligible: j.eligible,
            errors: (j.errors || []).slice(0, 2),
          });
        } catch {
          /* raw */
        }
        // 200 with placed 0 + errors can still be "process works"
        ok(
          "POST /api/public/live-tick",
          r.ok,
          `HTTP ${r.status} ${summary}`,
        );
      } catch (e) {
        ok("POST /api/public/live-tick", false, e.message);
      }
    }
  }
}

// ── 5) Wallet deposit / history plumbing ───────────────────────────────────
section("5 · Wallet deposit / history plumbing");
{
  {
    const { error } = await admin.from("wallet_transactions").select("id").limit(1);
    ok("Table wallet_transactions", !error, error?.message || "ok");
  }
  {
    const { error } = await admin.from("wallet_activity").select("id").limit(1);
    ok("Table wallet_activity", !error, error?.message || "ok");
  }
  {
    // composite PK — no id column
    const { error } = await admin.from("wallet_chain_state").select("wallet_id,chain,last_block").limit(1);
    ok("Table wallet_chain_state", !error, error?.message || "ok");
  }

  // credit_onchain_deposit RPC exists?
  const { error: rpcE } = await admin.rpc("credit_onchain_deposit", {
    _wallet_id: "00000000-0000-0000-0000-000000000000",
    _amount: 0.01,
    _token: "pUSD",
    _chain: "polygon",
    _tx_hash: "0xe2e_test",
    _log_index: 999999,
  });
  // expect error (wallet not found) not "function not found"
  ok(
    "RPC credit_onchain_deposit exists",
    !rpcE || !/could not find|does not exist|PGRST202/i.test(rpcE.message),
    rpcE?.message?.slice(0, 100) || "callable",
  );
}

// ── 6) Permissions snapshot ────────────────────────────────────────────────
section("6 · Auth permissions snapshot");
{
  const probes = [
    ["wallets", "id,label,balance_usdc"],
    ["positions", "id"],
    ["orders", "id"],
    ["trades", "id"],
    ["markets", "id"],
    ["strategy_settings", "wallet_id,engine_running"],
  ];
  for (const [table, sel] of probes) {
    const { error } = await user.from(table).select(sel).limit(1);
    ok(`Auth SELECT ${table}`, !error, error?.message || "ok");
  }
}

// ── Report ─────────────────────────────────────────────────────────────────
section("REPORT");
const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${passed} passed · ${failed} failed · ${results.length} total\n`);
if (failed) {
  console.log("Failed checks:");
  for (const r of results.filter((x) => !x.pass)) {
    console.log(`  ✗ ${r.name} — ${r.detail}`);
  }
}
console.log("\nManual UI checklist:");
console.log("  1. Login learner@polyboot.test / LearnPoly123!");
console.log("  2. Top bar → Paper Trading → equity > $0, Start bot, wait for fills");
console.log("  3. Top bar → Live Trading → readiness expand, Start Live Bot");
console.log("  4. /wallets → paper + live cards, import/deposit dialogs open");
console.log(`\nLearner: ${LEARNER_EMAIL} / ${LEARNER_PASS}`);
process.exit(failed ? 1 : 0);
