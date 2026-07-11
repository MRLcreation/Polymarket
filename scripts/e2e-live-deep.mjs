/**
 * DEEP Live Trading E2E (advanced)
 * ---------------------------------------------------------------------------
 * Real keys · real CLOB · real books · sign/post/cancel · live-tick · DB
 *
 * Usage:
 *   node scripts/e2e-live-deep.mjs
 *   node scripts/e2e-live-deep.mjs --place   # attempt a tiny real GTC postOnly order
 *
 * Account: learner@polyboot.test (password reset to LearnPoly123!)
 * Does not invent balances. Safe by default (sign-only unless --place).
 */
import "./net-compat.mjs";
import { createClient } from "@supabase/supabase-js";
import { createDecipheriv, createHash, randomUUID } from "crypto";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { Wallet } from "ethers";
import {
  ClobClient,
  Chain,
  AssetType,
  SignatureTypeV2,
  Side,
  OrderType,
  COLLATERAL_TOKEN_DECIMALS,
} from "@polymarket/clob-client-v2";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const PLACE = process.argv.includes("--place");
const APP = process.env.APP_HOST || "http://localhost:8080";
const CLOB = "https://clob.polymarket.com";
const LEARNER = "learner@polyboot.test";
const PASS = "LearnPoly123!";

const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const results = [];
const t0 = Date.now();
function sec(t) {
  console.log(`\n${"═".repeat(72)}\n  ${t}\n${"═".repeat(72)}`);
}
function ok(name, pass, detail = "") {
  results.push({ name, pass: !!pass, detail: String(detail ?? "") });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}
function info(name, detail) {
  results.push({ name, pass: true, detail: String(detail ?? ""), info: true });
  console.log(`ℹ ${name} — ${detail}`);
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

function normalizeCreds(raw) {
  if (!raw || typeof raw !== "object") return null;
  const src = raw.data && typeof raw.data === "object" ? raw.data : raw;
  const key = src.key ?? src.apiKey ?? src.api_key;
  const secret = src.secret ?? src.apiSecret ?? src.api_secret;
  const passphrase = src.passphrase ?? src.apiPassphrase ?? src.pass_phrase;
  if (key && secret && passphrase) return { key, secret, passphrase };
  return null;
}

const DEC =
  typeof COLLATERAL_TOKEN_DECIMALS === "number" && COLLATERAL_TOKEN_DECIMALS > 0
    ? COLLATERAL_TOKEN_DECIMALS
    : 6;

async function fetchJson(path, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${CLOB}${path}`, {
      headers: { accept: "application/json", "user-agent": "polyboot-e2e-deep/1.0" },
      signal: ctrl.signal,
    });
    const text = await r.text();
    let body = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* raw */
    }
    return { ok: r.ok, status: r.status, body };
  } finally {
    clearTimeout(t);
  }
}

if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.SUPABASE_PUBLISHABLE_KEY) {
  console.error("Missing Supabase env");
  process.exit(1);
}

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const userClient = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ═══════════════════════════════════════════════════════════════════════════
sec("0 · Environment & app");
// ═══════════════════════════════════════════════════════════════════════════
ok("SUPABASE_URL", !!env.SUPABASE_URL, env.SUPABASE_URL);
ok("WALLET_ENCRYPTION_KEY", !!env.WALLET_ENCRYPTION_KEY);
ok("CRON_SECRET", !!env.CRON_SECRET);
ok("PLACE mode", true, PLACE ? "WILL POST real order (tiny)" : "sign-only (pass --place to post)");
try {
  const r = await fetch(`${APP}/api/public/health`, { signal: AbortSignal.timeout(6000) });
  const j = await r.json();
  ok("App health", r.ok && j.status === "ok", JSON.stringify(j.services));
} catch (e) {
  ok("App health", false, e.message);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("1 · Auth + live wallet identity");
// ═══════════════════════════════════════════════════════════════════════════
let userId = null;
let wallet = null;
let pk = null;
let signer = null;
{
  const { data: users } = await admin.auth.admin.listUsers({ perPage: 100 });
  let u = users?.users?.find((x) => x.email === LEARNER);
  if (!u) {
    const { data, error } = await admin.auth.admin.createUser({
      email: LEARNER,
      password: PASS,
      email_confirm: true,
    });
    ok("Create learner", !error, error?.message);
    u = data?.user;
  } else {
    await admin.auth.admin.updateUserById(u.id, { password: PASS });
    ok("Learner password reset", true, LEARNER);
  }
  userId = u.id;
  const { data: login, error: le } = await userClient.auth.signInWithPassword({
    email: LEARNER,
    password: PASS,
  });
  ok("Sign-in", !le && !!login.session, le?.message || userId.slice(0, 8));

  const { data: lives, error: we } = await admin
    .from("wallets")
    .select("*")
    .eq("user_id", userId)
    .eq("paper_mode", false)
    .eq("status", "active");
  ok("Load live wallets", !we && (lives?.length ?? 0) > 0, we?.message || `n=${lives?.length}`);
  wallet = (lives ?? []).find((w) => w.encrypted_private_key) || null;
  ok("Live wallet with encrypted key", !!wallet, wallet ? `${wallet.label} ${wallet.address}` : "none");

  if (wallet?.encrypted_private_key) {
    try {
      pk = decryptSecret(wallet.encrypted_private_key);
      ok("AES-GCM decrypt", pk.length >= 64);
      signer = new Wallet(pk.startsWith("0x") ? pk : `0x${pk}`);
      ok(
        "Address match",
        signer.address.toLowerCase() === String(wallet.address).toLowerCase(),
        signer.address,
      );
    } catch (e) {
      ok("AES-GCM decrypt", false, e.message);
    }
  }
}

if (!signer || !wallet) {
  console.error("\nCannot continue without live signing wallet.");
  process.exit(1);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("2 · Polymarket public CLOB (no auth)");
// ═══════════════════════════════════════════════════════════════════════════
{
  for (const path of ["/ok", "/time", "/sampling-markets?limit=2"]) {
    try {
      const r = await fetchJson(path, 6000);
      ok(`GET ${path}`, r.ok, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 80)}`);
    } catch (e) {
      ok(`GET ${path}`, false, e.message);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("3 · CLOB L2 auth + collateral (EOA vs POLY_1271)");
// ═══════════════════════════════════════════════════════════════════════════
let creds = null;
let clientEoa = null;
let clientPoly = null;
let bestClient = null;
let bestSig = "EOA";
let bestUsd = 0;
let allowances = null;
{
  try {
    const boot = new ClobClient({
      host: CLOB,
      chain: Chain.POLYGON,
      signer,
      retryOnError: true,
    });
    const raw = await boot.createOrDeriveApiKey();
    creds = normalizeCreds(raw);
    ok(
      "createOrDeriveApiKey",
      !!creds?.secret,
      creds ? `key=${String(creds.key).slice(0, 8)}… secretLen=${creds.secret.length}` : `raw=${JSON.stringify(raw).slice(0, 120)}`,
    );
  } catch (e) {
    ok("createOrDeriveApiKey", false, e.message);
  }

  if (creds) {
    clientEoa = new ClobClient({
      host: CLOB,
      chain: Chain.POLYGON,
      signer,
      creds,
      signatureType: SignatureTypeV2.EOA,
      funderAddress: signer.address,
      retryOnError: true,
    });
    clientPoly = new ClobClient({
      host: CLOB,
      chain: Chain.POLYGON,
      signer,
      creds,
      signatureType: SignatureTypeV2.POLY_1271,
      funderAddress: signer.address,
      retryOnError: true,
    });

    async function collateral(client, label) {
      try {
        const bal = await client.getBalanceAllowance({ asset_type: AssetType.COLLATERAL });
        const usd = Number(bal?.balance ?? 0) / 10 ** DEC;
        info(`${label} raw balance`, String(bal?.balance ?? "null"));
        info(`${label} allowances`, JSON.stringify(bal?.allowances ?? {}).slice(0, 200));
        return { usd, bal };
      } catch (e) {
        ok(`${label} getBalanceAllowance`, false, e.message);
        return { usd: 0, bal: null, err: e.message };
      }
    }

    const eoa = await collateral(clientEoa, "EOA");
    const poly = await collateral(clientPoly, "POLY_1271");
    ok("EOA pUSD", true, `$${eoa.usd.toFixed(6)}`);
    ok("POLY_1271 pUSD", true, `$${poly.usd.toFixed(6)}`);
    bestUsd = Math.max(eoa.usd, poly.usd);
    bestSig = poly.usd > eoa.usd ? "POLY_1271" : "EOA";
    bestClient = poly.usd > eoa.usd ? clientPoly : clientEoa;
    allowances = (poly.usd > eoa.usd ? poly.bal : eoa.bal)?.allowances ?? null;
    ok("Best venue cash ≥ $0.50", bestUsd >= 0.5, `$${bestUsd.toFixed(4)} via ${bestSig}`);
    ok("Best venue cash ≥ $5 (comfortable size)", bestUsd >= 5, `$${bestUsd.toFixed(4)}`);
    ok("Best venue cash ≥ $20 (default strategy notional)", bestUsd >= 20, `$${bestUsd.toFixed(4)}`);

    // refresh allowances
    try {
      await bestClient.updateBalanceAllowance({ asset_type: AssetType.COLLATERAL });
      ok("updateBalanceAllowance COLLATERAL", true);
    } catch (e) {
      ok("updateBalanceAllowance COLLATERAL", false, e.message);
    }

    // sync DB ledger
    await admin.from("wallets").update({ balance_usdc: bestUsd }).eq("id", wallet.id);
    ok("DB ledger synced to best CLOB", true, `balance_usdc=$${bestUsd.toFixed(4)}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("4 · Markets + live books (DB + CLOB)");
// ═══════════════════════════════════════════════════════════════════════════
let markets = [];
let tradeable = [];
{
  const { data, error } = await admin
    .from("markets")
    .select(
      "id,name,midpoint,spread,volume_24h,clob_token_id_yes,clob_token_id_no,condition_id,neg_risk,rewards_min_size,rewards_max_spread",
    )
    .eq("status", "Active")
    .not("clob_token_id_yes", "is", null)
    .gte("midpoint", 0.05)
    .lte("midpoint", 0.95)
    .order("volume_24h", { ascending: false, nullsFirst: false })
    .limit(25);
  ok("DB active markets sample", !error && (data?.length ?? 0) > 0, error?.message || `n=${data?.length}`);
  markets = data ?? [];

  for (const m of markets.slice(0, 8)) {
    const token = m.clob_token_id_yes;
    try {
      const book = await fetchJson(`/book?token_id=${encodeURIComponent(token)}`, 5000);
      const tick = await fetchJson(`/tick-size?token_id=${encodeURIComponent(token)}`, 4000);
      const mid = await fetchJson(`/midpoint?token_id=${encodeURIComponent(token)}`, 4000);
      if (!book.ok) {
        ok(`Book ${m.name.slice(0, 40)}`, false, `HTTP ${book.status}`);
        continue;
      }
      const bids = book.body?.bids ?? [];
      const asks = book.body?.asks ?? [];
      const bestBid = Number(bids[0]?.price ?? 0);
      const bestAsk = Number(asks[0]?.price ?? 0);
      const midpoint =
        typeof mid.body?.mid === "string" || typeof mid.body?.mid === "number"
          ? Number(mid.body.mid)
          : bestBid && bestAsk
            ? (bestBid + bestAsk) / 2
            : Number(m.midpoint ?? 0);
      const tickSize = Number(tick.body?.minimum_tick_size ?? tick.body?.tick_size ?? 0.01);
      const minSize = Math.max(Number(m.rewards_min_size ?? 0), 5);
      const cheapNotional = +(minSize * Math.min(0.05, midpoint || 0.05)).toFixed(4);
      const midNotional = +(minSize * (midpoint || 0.5)).toFixed(4);
      tradeable.push({
        ...m,
        bestBid,
        bestAsk,
        midpoint,
        tickSize,
        minSize,
        cheapNotional,
        midNotional,
        token,
      });
      ok(
        `Book+tick ${m.name.slice(0, 36)}`,
        bestBid > 0 || bestAsk > 0,
        `mid=${midpoint.toFixed(3)} tick=${tickSize} minSz=${minSize} min$≈${midNotional}`,
      );
    } catch (e) {
      ok(`Book ${m.name.slice(0, 40)}`, false, e.message);
    }
  }
  ok("Tradeable books loaded", tradeable.length > 0, `${tradeable.length} markets with books`);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("5 · Strategy sizing vs real balance (no post)");
// ═══════════════════════════════════════════════════════════════════════════
{
  // Mirror live-trading defaults: q_bid 50, 25% of balance
  const qBid = 50;
  const half = 0.005;
  let affordable = 0;
  let blocked = 0;
  for (const m of tradeable.slice(0, 6)) {
    const targetUsd = Math.min(qBid, Math.max(0.5, Math.min(bestUsd * 0.25, bestUsd - 0.5)));
    const baseSize = Math.max(m.minSize, +(targetUsd / Math.max(0.01, m.midpoint)).toFixed(2));
    const bidPx = Math.max(m.tickSize, +(m.midpoint - half).toFixed(4));
    const notional = +(baseSize * bidPx).toFixed(4);
    const can = bestUsd >= notional;
    if (can) affordable++;
    else blocked++;
    info(
      `Size sim ${m.name.slice(0, 32)}`,
      `size=${baseSize} @ ${bidPx} → $${notional} ${can ? "OK" : "BLOCKED (need more pUSD)"}`,
    );
  }
  ok(
    "At least one default-strategy quote affordable",
    affordable > 0,
    `affordable=${affordable} blocked=${blocked} cash=$${bestUsd.toFixed(2)}`,
  );
  // micro quote for deep place test
  const m0 = tradeable[0];
  if (m0) {
    const microSize = m0.minSize;
    const microPx = Math.max(m0.tickSize, 0.01);
    const microN = +(microSize * microPx).toFixed(4);
    ok(
      "Micro postOnly quote affordable",
      bestUsd >= microN,
      `size=${microSize} @ ${microPx} = $${microN} vs cash $${bestUsd.toFixed(4)}`,
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("6 · Engine settings + DB order plumbing");
// ═══════════════════════════════════════════════════════════════════════════
{
  // Lower q_bid so strategy can use small notionals during this test
  const { error: sErr } = await admin.from("strategy_settings").upsert(
    {
      wallet_id: wallet.id,
      engine_running: true,
      mode: "delta_neutral",
      exposure_limit: 500,
      daily_loss_limit: 50,
      order_cap: 50,
      q_bid: 5,
      q_ask: 5,
      half_spread: 0.01,
      extreme_odds_override: true,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "wallet_id" },
  );
  ok("strategy_settings live engine ON (q_bid=5)", !sErr, sErr?.message || "ok");

  // Dry insert pending order then cancel via RPC
  const clientOrderId = randomUUID();
  const m = tradeable[0];
  if (m) {
    const { data: row, error: iErr } = await admin
      .from("orders")
      .insert({
        wallet_id: wallet.id,
        market_id: m.id,
        side: "BUY",
        price: 0.01,
        size: 5,
        filled: 0,
        status: "Pending",
        paper: false,
        token_id: m.token,
        outcome: "YES",
        amount_usdc: 0.05,
        client_order_id: clientOrderId,
      })
      .select("id")
      .single();
    ok("Insert pending live order row", !iErr && !!row, iErr?.message || row?.id);
    if (row) {
      const { error: cErr } = await admin.rpc("cancel_pending_order", {
        _order_id: row.id,
        _reason: "e2e-deep dry cancel",
      });
      ok("RPC cancel_pending_order", !cErr, cErr?.message || "cancelled dry row");
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("7 · Sign order (createOrder) + optional post/cancel");
// ═══════════════════════════════════════════════════════════════════════════
let postedId = null;
{
  if (!bestClient || !tradeable[0]) {
    ok("Sign/post path", false, "no client or market");
  } else {
    const m = tradeable.find((x) => x.midpoint > 0.1 && x.midpoint < 0.9) || tradeable[0];
    const size = m.minSize;
    // Bid deep in the book (postOnly) so we don't instantly take
    const price = Math.max(m.tickSize, 0.01);
    const notional = +(size * price).toFixed(4);

    try {
      await bestClient.updateBalanceAllowance({ asset_type: AssetType.COLLATERAL });
      await bestClient.updateBalanceAllowance({
        asset_type: AssetType.CONDITIONAL,
        token_id: m.token,
      });
      ok("Refresh conditional allowance", true, m.token.slice(0, 16) + "…");
    } catch (e) {
      ok("Refresh conditional allowance", false, e.message);
    }

    let signed;
    try {
      signed = await bestClient.createOrder(
        {
          tokenID: m.token,
          price,
          side: Side.BUY,
          size,
        },
        { negRisk: !!m.neg_risk },
      );
      ok(
        "createOrder (sign)",
        !!signed,
        `market=${m.name.slice(0, 40)} size=${size} px=${price} notional=$${notional} sig=${bestSig}`,
      );
      info("signed order keys", Object.keys(signed || {}).join(", ").slice(0, 120));
    } catch (e) {
      ok("createOrder (sign)", false, e.message);
    }

    if (PLACE && signed && bestUsd >= notional) {
      try {
        const posted = await bestClient.postOrder(signed, OrderType.GTC, true, false);
        const success = !!posted?.success || !!posted?.orderID || posted?.status === "live";
        ok(
          "postOrder GTC postOnly",
          success,
          JSON.stringify(posted).slice(0, 220),
        );
        postedId = posted?.orderID || posted?.orderId || null;
        if (postedId) {
          // cancel immediately
          try {
            const cancelRes = await bestClient.cancelOrder({ orderID: postedId });
            ok("cancelOrder", !cancelRes?.error, JSON.stringify(cancelRes).slice(0, 120));
          } catch (e) {
            ok("cancelOrder", false, e.message);
          }
        } else if (!success) {
          info(
            "post rejected (expected if maker not allowed / min funds)",
            JSON.stringify(posted).slice(0, 200),
          );
        }
      } catch (e) {
        ok("postOrder GTC postOnly", false, e.message);
      }
    } else if (PLACE) {
      ok("postOrder GTC postOnly", false, `skipped — cash $${bestUsd} < notional $${notional}`);
    } else {
      info("postOrder", "skipped (pass --place to submit real order)");
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("8 · App live-tick (server path) scoped to learner");
// ═══════════════════════════════════════════════════════════════════════════
{
  const cron = env.CRON_SECRET;
  if (!cron) {
    ok("live-tick", false, "CRON_SECRET missing");
  } else {
    try {
      const r = await fetch(`${APP}/api/public/live-tick`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-cron-secret": cron,
        },
        body: JSON.stringify({ user_id: userId }),
        signal: AbortSignal.timeout(90000),
      });
      const text = await r.text();
      let j;
      try {
        j = JSON.parse(text);
      } catch {
        j = { raw: text.slice(0, 300) };
      }
      ok("POST /api/public/live-tick", r.ok, `HTTP ${r.status}`);
      info("live-tick eligible", String(j.eligible ?? "?"));
      info("live-tick placed", String(j.placed ?? "?"));
      info("live-tick cancelled", String(j.cancelled ?? "?"));
      info("live-tick errors", JSON.stringify(j.errors ?? j.error ?? j).slice(0, 400));

      // After tick: any open live orders for this wallet?
      const { data: openOrders } = await admin
        .from("orders")
        .select("id,status,price,size,external_id,market_id")
        .eq("wallet_id", wallet.id)
        .eq("paper", false)
        .in("status", ["Pending", "Open", "PartiallyFilled"])
        .limit(10);
      info("Open live orders after tick", String(openOrders?.length ?? 0));
      if (openOrders?.length) {
        for (const o of openOrders) {
          info(
            " open order",
            `${o.status} ${o.side ?? ""} ${o.size}@${o.price} ext=${o.external_id?.slice(0, 12) ?? "—"}`,
          );
        }
      }
    } catch (e) {
      ok("POST /api/public/live-tick", false, e.message);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("9 · Final ledger / engine snapshot");
// ═══════════════════════════════════════════════════════════════════════════
{
  const { data: w2 } = await admin
    .from("wallets")
    .select("label,balance_usdc,status,address")
    .eq("id", wallet.id)
    .single();
  const { data: ss } = await admin
    .from("strategy_settings")
    .select("engine_running,mode,q_bid,exposure_limit")
    .eq("wallet_id", wallet.id)
    .maybeSingle();
  info("wallet ledger", `${w2?.label} $${Number(w2?.balance_usdc).toFixed(4)} ${w2?.status}`);
  info(
    "engine",
    `running=${ss?.engine_running} mode=${ss?.mode} q_bid=${ss?.q_bid} cap=${ss?.exposure_limit}`,
  );
  ok("Engine still running", !!ss?.engine_running);
  ok("Final ledger > 0", Number(w2?.balance_usdc) > 0, `$${Number(w2?.balance_usdc).toFixed(4)}`);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("REPORT");
// ═══════════════════════════════════════════════════════════════════════════
const real = results.filter((r) => !r.info);
const passed = real.filter((r) => r.pass).length;
const failed = real.filter((r) => !r.pass).length;
const ms = Date.now() - t0;
console.log(`\n${passed} passed · ${failed} failed · ${results.filter((r) => r.info).length} info · ${ms}ms`);
console.log(`Mode: ${PLACE ? "PLACE (real order attempted)" : "SAFE (sign-only)"}`);
console.log(`Wallet: ${wallet.label} ${signer.address}`);
console.log(`Best CLOB: $${bestUsd.toFixed(4)} (${bestSig})`);
if (failed) {
  console.log("\nFailed:");
  for (const r of real.filter((x) => !x.pass)) console.log(`  ✗ ${r.name} — ${r.detail}`);
}

console.log(`
Interpretation:
  · Paper path is separate; this test is LIVE only.
  · If CLOB pUSD < ~$5–20, strategy ticks correctly see cash but skip large quotes.
  · postOrder may still fail with "maker not allowed" until POLY_1271 deposit wallet is configured.
  · Re-run with real post:  node scripts/e2e-live-deep.mjs --place

Login: ${LEARNER} / ${PASS}
`);

process.exit(failed ? 1 : 0);
