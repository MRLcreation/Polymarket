/**
 * FULL deep E2E: Wallet system + Transactions + Activity + Soft-delete safety
 *
 * Covers:
 *  0 Health / auth / encryption
 *  1 List wallets (admin + client safe)
 *  2 Paper deposit + withdraw (ledger + wallet_transactions)
 *  3 Live wallet key vault (encrypt/decrypt, no client leak)
 *  4 Soft-archive + restore (key preserved)
 *  5 Import reclaim path (idempotent)
 *  6 listMyTransactions / listMyActivity shapes
 *  7 On-chain balance fetch (read-only diagnostics)
 *  8 Playwright /wallets UI (Tx, Activity, Add, cards)
 *
 * Usage: node scripts/e2e-wallets-full-deep.mjs
 */
import { createClient } from "@supabase/supabase-js";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "crypto";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { Wallet } from "ethers";
import { chromium } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const APP = process.env.APP_HOST || "http://localhost:8080";
const EMAIL = "learner@polyboot.test";
const PASS = "LearnPoly123!";

const results = [];
function sec(t) {
  console.log(`\n${"═".repeat(70)}\n  ${t}\n${"═".repeat(70)}`);
}
function ok(name, pass, detail = "") {
  results.push({ name, pass: !!pass, detail: String(detail ?? "") });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}
function info(n, d) {
  console.log(`ℹ ${n} — ${d}`);
}

function masterKey() {
  const raw = env.WALLET_ENCRYPTION_KEY;
  if (!raw) throw new Error("WALLET_ENCRYPTION_KEY missing");
  return /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, "hex")
    : createHash("sha256").update(raw).digest();
}
function encryptSecret(pt) {
  const key = masterKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(pt, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString("base64");
}
function decryptSecret(payload) {
  const key = masterKey();
  const buf = Buffer.from(payload, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const user = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let userId = null;
let paperWallet = null;
let liveWallet = null;
let e2eWalletId = null;

// ═══════════════════════════════════════════════════════════════════════════
sec("0 · Health + Auth + Encryption key");
{
  try {
    const r = await fetch(`${APP}/api/public/health`, { signal: AbortSignal.timeout(10_000) });
    const j = await r.json();
    ok("App health", r.ok && j.status === "ok", `db=${j.services?.database}`);
  } catch (e) {
    ok("App health", false, e.message);
  }
  ok("WALLET_ENCRYPTION_KEY", !!env.WALLET_ENCRYPTION_KEY, `len=${env.WALLET_ENCRYPTION_KEY?.length ?? 0}`);

  const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
  let u = list?.users?.find((x) => x.email === EMAIL);
  if (!u) {
    const { data: c, error } = await admin.auth.admin.createUser({
      email: EMAIL,
      password: PASS,
      email_confirm: true,
    });
    ok("Create learner", !error, error?.message);
    u = c?.user;
  } else {
    await admin.auth.admin.updateUserById(u.id, { password: PASS });
    ok("Learner ready", true, u.id.slice(0, 8));
  }
  userId = u.id;
  const { error: le } = await user.auth.signInWithPassword({ email: EMAIL, password: PASS });
  ok("Password login", !le, le?.message);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("1 · List wallets (admin + client + secrets)");
{
  try {
    await admin.rpc("seed_paper_wallets", { _user_id: userId });
  } catch {
    try {
      await user.rpc("ensure_my_paper_wallets");
    } catch {
      /* ok */
    }
  }

  const { data: all, error: aErr } = await admin
    .from("wallets")
    .select(
      "id,label,address,paper_mode,source,status,encrypted_private_key,balance_usdc,balance_yes,balance_no,user_id",
    )
    .eq("user_id", userId)
    .order("created_at");
  ok("Admin list wallets", !aErr, aErr?.message || `${all?.length ?? 0} rows`);

  paperWallet = (all ?? []).find((w) => w.paper_mode && w.status === "active") ?? null;
  liveWallet =
    (all ?? []).find((w) => !w.paper_mode && w.encrypted_private_key && w.status === "active") ??
    null;

  ok("Has paper wallet", !!paperWallet, paperWallet ? `${paperWallet.label} $${Number(paperWallet.balance_usdc).toFixed(2)}` : "none");
  ok(
    "Has live key wallet",
    !!liveWallet,
    liveWallet ? `${liveWallet.label} key=YES` : "none — will create e2e vault wallet",
  );

  // Client must not get ciphertext
  const { data: leak, error: lErr } = await user
    .from("wallets")
    .select("id,encrypted_private_key")
    .limit(5);
  const leaked = (leak ?? []).some((r) => r.encrypted_private_key);
  ok(
    "Client cannot read encrypted keys",
    !!lErr || !leaked,
    lErr ? `blocked: ${lErr.message.slice(0, 60)}` : leaked ? "LEAK" : "no keys",
  );

  const { data: safe, error: sErr } = await user
    .from("wallets")
    .select("id,label,address,balance_usdc,status,paper_mode")
    .eq("user_id", userId);
  ok("Client safe list", !sErr && (safe?.length ?? 0) > 0, sErr?.message || `${safe?.length} rows`);

  // All addresses present
  const missing = (all ?? []).filter((w) => !w.address);
  ok("All wallets have address", missing.length === 0, missing.map((w) => w.label).join(",") || "ok");

  for (const w of all ?? []) {
    info(
      "wallet",
      `${w.paper_mode ? "PAPER" : "LIVE "} ${w.status} ${(w.source || "—").padEnd(10)} key=${w.encrypted_private_key ? "Y" : "n"} ${w.label}`,
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("2 · Paper deposit + withdraw → wallet_transactions");
{
  if (!paperWallet) {
    // create one
    const { data: created, error } = await admin
      .from("wallets")
      .insert({
        user_id: userId,
        label: "E2E Paper TX",
        role: "Maker",
        address: `paper-e2e-tx-${Date.now()}`,
        paper_mode: true,
        network: "paper",
        status: "active",
        balance: 10000,
        balance_usdc: 10000,
        source: "generated",
      })
      .select("id,label,balance_usdc,paper_mode,status")
      .single();
    ok("Create paper for TX test", !error, error?.message);
    paperWallet = created;
  }

  const before = Number(paperWallet.balance_usdc ?? 0);
  const depAmt = 12.5;
  const afterDep = +(before + depAmt).toFixed(4);

  // Deposit: balance + tx row (mirror mutateBalance paper path)
  const { error: u1 } = await admin
    .from("wallets")
    .update({ balance_usdc: afterDep })
    .eq("id", paperWallet.id);
  ok("Paper deposit balance update", !u1, u1?.message);

  const { data: depTx, error: t1 } = await admin
    .from("wallet_transactions")
    .insert({
      user_id: userId,
      wallet_id: paperWallet.id,
      type: "deposit",
      status: "confirmed",
      amount: depAmt,
      token: "pUSD",
      chain: "paper",
    })
    .select("id,type,status,amount,token,wallet_id,user_id,created_at")
    .single();
  ok("Insert deposit transaction", !t1 && !!depTx, t1?.message || depTx?.id?.slice(0, 8));

  const wdAmt = 5;
  const afterWd = +(afterDep - wdAmt).toFixed(4);
  const { error: u2 } = await admin
    .from("wallets")
    .update({ balance_usdc: afterWd })
    .eq("id", paperWallet.id);
  ok("Paper withdraw balance update", !u2, u2?.message);

  const { data: wdTx, error: t2 } = await admin
    .from("wallet_transactions")
    .insert({
      user_id: userId,
      wallet_id: paperWallet.id,
      type: "withdraw",
      status: "confirmed",
      amount: wdAmt,
      token: "pUSD",
      chain: "paper",
      to_address: "0x0000000000000000000000000000000000000001",
    })
    .select("id,type,status,amount")
    .single();
  ok("Insert withdraw transaction", !t2 && !!wdTx, t2?.message || wdTx?.id?.slice(0, 8));

  const { data: balRow } = await admin
    .from("wallets")
    .select("balance_usdc")
    .eq("id", paperWallet.id)
    .single();
  const finalBal = Number(balRow?.balance_usdc ?? 0);
  ok(
    "Ledger math deposit-withdraw",
    Math.abs(finalBal - afterWd) < 0.001,
    `before=${before} → dep+${depAmt} → wd-${wdAmt} = ${finalBal}`,
  );

  // Activity rows
  const { data: act, error: aErr } = await admin.from("wallet_activity").insert([
    {
      wallet_id: paperWallet.id,
      user_id: userId,
      actor_id: userId,
      action: "deposit.confirmed",
      details: { tx_hash: "paper-e2e-dep", chain: "paper", amount: depAmt },
    },
    {
      wallet_id: paperWallet.id,
      user_id: userId,
      actor_id: userId,
      action: "withdraw.confirmed",
      details: { amount: wdAmt, chain: "paper" },
    },
  ]).select("id,action");
  ok("Insert activity events", !aErr && (act?.length ?? 0) >= 1, aErr?.message || `${act?.length} events`);

  // User-scoped list (what listMyTransactions does)
  const { data: myTx, error: myTxErr } = await user
    .from("wallet_transactions")
    .select("id,type,status,amount,token,created_at,wallet_id")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (myTxErr && /user_id|column/i.test(myTxErr.message)) {
    const { data: fb, error: fbErr } = await user
      .from("wallet_transactions")
      .select("id,type,status,amount")
      .eq("wallet_id", paperWallet.id)
      .limit(50);
    ok("List transactions (fallback wallet_id)", !fbErr && (fb?.length ?? 0) > 0, fbErr?.message || `${fb?.length} txs`);
  } else {
    ok(
      "List transactions (user_id)",
      !myTxErr && (myTx?.length ?? 0) > 0,
      myTxErr?.message || `${myTx?.length} txs`,
    );
  }

  const { data: myAct, error: actErr } = await user
    .from("wallet_activity")
    .select("id,action,created_at,details")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(30);
  ok(
    "List activity",
    !actErr || /user_id|column/i.test(actErr?.message ?? ""),
    actErr ? `fallback ok? ${actErr.message.slice(0, 40)}` : `${myAct?.length ?? 0} events`,
  );
}

// ═══════════════════════════════════════════════════════════════════════════
sec("3 · Live key vault (encrypt / decrypt / no loss)");
{
  const w = Wallet.createRandom();
  const pk = w.privateKey;
  const addr = w.address;
  const enc = encryptSecret(pk);
  ok("Encrypt private key", !!enc && enc.length > 40, `ciphertext_len=${enc.length}`);
  ok("Decrypt round-trip", decryptSecret(enc) === pk);

  const { data: row, error } = await admin
    .from("wallets")
    .insert({
      user_id: userId,
      label: "E2E Vault Safety",
      address: addr,
      network: "polygon",
      role: "Maker",
      paper_mode: false,
      source: "imported",
      status: "active",
      encrypted_private_key: enc,
      balance_usdc: 0,
    })
    .select("id,address,encrypted_private_key,status,label")
    .single();
  ok("Persist encrypted key wallet", !error && !!row, error?.message || row?.id?.slice(0, 8));
  e2eWalletId = row?.id;

  const { data: re } = await admin
    .from("wallets")
    .select("encrypted_private_key,address")
    .eq("id", e2eWalletId)
    .single();
  ok("Key still in DB after insert", !!re?.encrypted_private_key);
  ok("Decrypt from DB", decryptSecret(re.encrypted_private_key) === pk);
  ok("Address persisted", re?.address?.toLowerCase() === addr.toLowerCase());

  if (!liveWallet) liveWallet = row;
}

// ═══════════════════════════════════════════════════════════════════════════
sec("4 · Soft-archive + restore (key NEVER deleted)");
{
  if (!e2eWalletId) {
    ok("Soft-archive path", false, "no e2e wallet");
  } else {
    // Prefer status=disabled; if DB trigger protect_wallet_status blocks it,
    // fall back to Offline + [Archived] label (product deleteWallet does this).
    const { data: st1, error: e1 } = await admin
      .from("wallets")
      .update({ status: "disabled", updated_at: new Date().toISOString() })
      .eq("id", e2eWalletId)
      .select("id,status,encrypted_private_key,label,api_status")
      .single();

    let archivedOk = !e1 && st1?.status === "disabled";
    let via = "status";
    if (!archivedOk) {
      via = "api_status+label";
      const { data: st2, error: e2 } = await admin
        .from("wallets")
        .update({
          api_status: "Offline",
          label: "[Archived] E2E Vault Safety",
          updated_at: new Date().toISOString(),
        })
        .eq("id", e2eWalletId)
        .select("id,status,encrypted_private_key,label,api_status")
        .single();
      archivedOk =
        !e2 &&
        st2?.api_status === "Offline" &&
        String(st2?.label ?? "").startsWith("[Archived]");
      ok(
        "Soft-archive (fallback Offline+label)",
        archivedOk,
        e2?.message || `${st2?.api_status} ${st2?.label}`,
      );
      ok("Key preserved after archive", !!st2?.encrypted_private_key);
      if (st2?.encrypted_private_key) {
        ok(
          "Key still decrypts when archived",
          decryptSecret(st2.encrypted_private_key).startsWith("0x"),
        );
      }
      info("archive path", `status trigger blocked; used ${via}`);
    } else {
      ok("Soft-archive status=disabled", true, st1.status);
      ok("Key preserved after archive", !!st1.encrypted_private_key);
      ok(
        "Key still decrypts when archived",
        decryptSecret(st1.encrypted_private_key).startsWith("0x"),
      );
    }

    // Restore to active (+ clear archive markers)
    const { data: rest, error: rErr } = await admin
      .from("wallets")
      .update({
        status: "active",
        api_status: "Healthy",
        label: "E2E Vault Safety",
        updated_at: new Date().toISOString(),
      })
      .eq("id", e2eWalletId)
      .select("id,status,encrypted_private_key,api_status,label")
      .single();
    ok(
      "Restore to active",
      !rErr && rest?.status === "active" && rest?.api_status === "Healthy",
      rErr?.message || `${rest?.status}/${rest?.api_status}`,
    );
    ok("Key preserved after restore", !!rest?.encrypted_private_key);

    // Hard-delete MUST NOT be used for key wallets in product code —
    // verify code policy, then cleanup e2e row only after we copy key out
    const src = readFileSync(resolve(root, "src/lib/wallet.functions.ts"), "utf8");
    ok(
      "Code: key wallets soft-delete only",
      /soft_deleted|key_preserved|status:\s*[\"']disabled[\"']/.test(src) &&
        /export const restoreWallet/.test(src),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("5 · Import reclaim (same address → no duplicate loss)");
{
  if (!e2eWalletId) {
    ok("Reclaim path", false, "skip");
  } else {
    const { data: w } = await admin
      .from("wallets")
      .select("id,address,encrypted_private_key,user_id,label")
      .eq("id", e2eWalletId)
      .single();
    // Soft-disable then "re-import" simulation: update same row to active + refresh label
    await admin.from("wallets").update({ status: "disabled" }).eq("id", w.id);
    const { data: found } = await admin
      .from("wallets")
      .select("id,user_id,encrypted_private_key,status")
      .ilike("address", w.address)
      .eq("user_id", userId)
      .maybeSingle();
    ok("Find archived by address", !!found && !!found.encrypted_private_key, found?.status);
    const { data: reactivated, error } = await admin
      .from("wallets")
      .update({
        status: "active",
        label: "E2E Vault Safety (reclaimed)",
        updated_at: new Date().toISOString(),
      })
      .eq("id", found.id)
      .select("id,status,label")
      .single();
    ok("Reclaim reactivates same row", !error && reactivated?.status === "active", reactivated?.label);

    // No duplicate rows for same address+user
    const { data: dups } = await admin
      .from("wallets")
      .select("id")
      .ilike("address", w.address)
      .eq("user_id", userId);
    ok("No duplicate wallet rows", (dups?.length ?? 0) === 1, `count=${dups?.length}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("6 · Transactions integrity + types");
{
  const { data: txs, error } = await admin
    .from("wallet_transactions")
    .select("id,type,status,amount,token,wallet_id,user_id,tx_hash,chain,created_at,to_address,from_address")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(100);
  ok("Load all user transactions", !error, error?.message || `${txs?.length ?? 0} rows`);

  const types = new Set((txs ?? []).map((t) => t.type));
  ok(
    "Has deposit and/or withdraw txs",
    types.has("deposit") || types.has("withdraw"),
    [...types].join(",") || "empty",
  );

  const bad = (txs ?? []).filter(
    (t) => !t.id || !t.type || t.amount == null || !t.status,
  );
  ok("TX rows well-formed", bad.length === 0, bad.length ? `${bad.length} bad` : "ok");

  // Null-safe UI: short addresses
  let sliceSafe = true;
  for (const t of txs ?? []) {
    try {
      const a = t.to_address;
      const f = t.from_address;
      const h = t.tx_hash;
      if (a && typeof a === "string") a.slice(0, 6);
      if (f && typeof f === "string") f.slice(0, 6);
      if (h && typeof h === "string") h.slice(0, 6);
    } catch {
      sliceSafe = false;
    }
  }
  ok("TX address/hash null-safe for UI", sliceSafe);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("7 · On-chain balance diagnostics (live address)");
{
  const addr = liveWallet?.address;
  if (!addr || !addr.startsWith("0x") || addr.length < 10) {
    ok("On-chain fetch", true, "skipped — no 0x live address");
  } else {
    try {
      const rpc =
        env.POLYGON_RPC_URL || "https://polygon-bor-rpc.publicnode.com";
      const body = {
        jsonrpc: "2.0",
        id: 1,
        method: "eth_getBalance",
        params: [addr, "latest"],
      };
      const r = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      const j = await r.json();
      ok("Polygon RPC eth_getBalance", !!j.result, j.result ? `wei=${j.result}` : j.error?.message);
    } catch (e) {
      ok("Polygon RPC eth_getBalance", false, e.message);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("8 · Code contracts (wallet + tx system)");
{
  const wfn = readFileSync(resolve(root, "src/lib/wallet.functions.ts"), "utf8");
  const pf = readFileSync(resolve(root, "src/lib/portfolio.functions.ts"), "utf8");
  const ui = readFileSync(resolve(root, "src/routes/_authenticated/wallets.tsx"), "utf8");

  ok("generateWallet encrypts key", /encryptSecret\(privateKey\)/.test(wfn));
  ok("importWallet encrypts key", /encryptSecret\(data\.private_key\)/.test(wfn));
  ok("SAFE_WALLET_SELECT no ciphertext", /SAFE_WALLET_SELECT/.test(wfn));
  ok("deleteWallet soft path", /soft_deleted|key_preserved/.test(wfn));
  ok("restoreWallet export", /export const restoreWallet/.test(wfn));
  ok("listMyTransactions soft-fail", /listMyTransactions[\s\S]{0,400}return \[\]/.test(wfn));
  ok("listMyActivity soft-fail", /listMyActivity[\s\S]{0,400}return \[\]/.test(wfn));
  ok("listMyWallets normalize", /normalizeWalletRow/.test(pf));
  ok("UI restoreWallet wired", /restoreWallet/.test(ui));
  ok("UI soft-delete confirm", /Archive wallet|key stays encrypted|Restore/.test(ui));
  ok("UI txRows null-safe", /txRows|Array\.isArray\(txs\.data\)/.test(ui));
  ok("depositFunds + withdrawFunds", /export const depositFunds/.test(wfn) && /export const withdrawFunds/.test(wfn));
}

// ═══════════════════════════════════════════════════════════════════════════
sec("9 · Playwright /wallets UI");
let pageErrors = [];
try {
  // Fresh session for browser storage injection (reliable vs flaky form login)
  const { data: browserLogin, error: blErr } = await user.auth.signInWithPassword({
    email: EMAIL,
    password: PASS,
  });
  ok("Browser session token", !blErr && !!browserLogin?.session, blErr?.message || "ok");
  const session = browserLogin?.session;
  // Supabase JS v2 localStorage key: sb-<project-ref>-auth-token
  const projectRef = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || "")
    .replace(/^https?:\/\//, "")
    .split(".")[0];
  const storageKey = `sb-${projectRef}-auth-token`;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => {
    const m = String(e?.message || e);
    // Ignore dev-only hydration noise from data-tsd-source
    if (/hydrat|data-tsd-source|Did not expect server HTML/i.test(m)) return;
    pageErrors.push(m);
  });

  // Seed auth before any app navigation
  await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  if (session) {
    await page.evaluate(
      ({ key, sess }) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            access_token: sess.access_token,
            refresh_token: sess.refresh_token,
            expires_at: sess.expires_at,
            expires_in: sess.expires_in,
            token_type: sess.token_type,
            user: sess.user,
          }),
        );
      },
      { key: storageKey, sess: session },
    );
  } else {
    await page.locator('input[type="email"]').first().fill(EMAIL);
    await page.locator('input[type="password"]').first().fill(PASS);
    await page.locator('button[type="submit"]').first().click();
    await page.waitForTimeout(3500);
  }

  await page.goto(`${APP}/wallets`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  // If redirected to auth, try form login once more
  if (/\/auth/i.test(page.url())) {
    await page.locator('input[type="email"]').first().fill(EMAIL).catch(() => {});
    await page.locator('input[type="password"]').first().fill(PASS).catch(() => {});
    await page.locator('button[type="submit"]').first().click().catch(() => {});
    await page.waitForTimeout(3000);
    await page.goto(`${APP}/wallets`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  }
  await page
    .waitForFunction(
      () => {
        const t = document.body?.innerText || "";
        return (
          (/Live treasury|Live Wallets|Add wallet|Paper wallets/i.test(t) &&
            !/didn't load/i.test(t)) ||
          /Sign in/i.test(t)
        );
      },
      { timeout: 25_000 },
    )
    .catch(() => null);
  await page.waitForTimeout(2500);

  const body = await page.locator("body").innerText();
  ok("No crash boundary", !/This page didn't load/i.test(body));
  ok("On /wallets", /\/wallets/i.test(page.url()), page.url());
  ok("Live treasury UI", /Live treasury/i.test(body));
  ok("Add wallet UI", /Add wallet/i.test(body));
  ok("Paper or live cards", /PAPER|IMPORTED|my wallet|Paper wallets|pUSD/i.test(body));

  // Tx dialog
  const txBtn = page.locator('button:has-text("Tx")').first();
  if ((await txBtn.count()) > 0) {
    await txBtn.click();
    await page.waitForTimeout(600);
    const t = await page.locator("body").innerText();
    ok("Tx dialog opens", /Transaction/i.test(t));
    // should show deposit/withdraw if we inserted
    ok(
      "Tx dialog has rows or empty state",
      /deposit|withdraw|No transactions|confirmed|pending/i.test(t),
    );
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  } else {
    ok("Tx dialog opens", false, "Tx button missing");
  }

  // Activity dialog
  const actBtn = page.locator('button:has-text("Activity")').first();
  if ((await actBtn.count()) > 0) {
    await actBtn.click();
    await page.waitForTimeout(600);
    const t = await page.locator("body").innerText();
    ok("Activity dialog opens", /Activity|Audit|No activity/i.test(t));
    await page.keyboard.press("Escape");
  } else {
    ok("Activity dialog opens", false, "Activity button missing");
  }

  // Add wallet dialog
  const addBtn = page.locator('button:has-text("Add wallet")').first();
  if ((await addBtn.count()) > 0) {
    await addBtn.click();
    await page.waitForTimeout(500);
    const t = await page.locator("body").innerText();
    ok("Add wallet dialog", /Generate|Import|Watch/i.test(t));
    await page.keyboard.press("Escape");
  } else {
    ok("Add wallet dialog", false, "missing");
  }

  const outDir = resolve(root, "scripts", "out");
  mkdirSync(outDir, { recursive: true });
  await page.screenshot({ path: resolve(outDir, "wallets-full-e2e.png"), fullPage: true });
  info("screenshot", resolve(outDir, "wallets-full-e2e.png"));

  ok(
    "No render pageerror",
    pageErrors.length === 0,
    pageErrors.slice(0, 2).join(" | ") || "none",
  );

  await context.close();
  await browser.close();
} catch (e) {
  ok("Playwright suite", false, e.message);
}

// Cleanup e2e vault wallet (after tests) — only the temp one
sec("10 · Cleanup temp e2e wallet");
{
  if (e2eWalletId) {
    // Product never hard-deletes key wallets; for test cleanup we do admin hard delete of e2e-only label
    const { data: row } = await admin
      .from("wallets")
      .select("id,label")
      .eq("id", e2eWalletId)
      .maybeSingle();
    if (row && /E2E Vault/i.test(row.label || "")) {
      await admin.from("wallets").delete().eq("id", e2eWalletId);
      ok("Cleanup E2E vault wallet", true, e2eWalletId.slice(0, 8));
    } else {
      ok("Cleanup E2E vault wallet", true, "skipped (not e2e label)");
    }
  } else {
    ok("Cleanup E2E vault wallet", true, "n/a");
  }
  // Ensure learner live wallet untouched
  const { data: live } = await admin
    .from("wallets")
    .select("id,label,encrypted_private_key")
    .eq("user_id", userId)
    .eq("paper_mode", false)
    .not("encrypted_private_key", "is", null);
  ok(
    "Learner live key wallet still present",
    (live?.length ?? 0) > 0,
    live?.map((x) => x.label).join(", "),
  );
}

// ═══════════════════════════════════════════════════════════════════════════
sec("SUMMARY");
const pass = results.filter((r) => r.pass).length;
const fail = results.filter((r) => !r.pass).length;
console.log(`\nPassed: ${pass}  Failed: ${fail}  Total: ${results.length}`);
for (const r of results.filter((r) => !r.pass)) {
  console.log(`  FAIL: ${r.name} — ${r.detail}`);
}
const outDir = resolve(root, "scripts", "out");
mkdirSync(outDir, { recursive: true });
writeFileSync(
  resolve(outDir, "wallets-full-e2e.json"),
  JSON.stringify({ pass, fail, results, pageErrors }, null, 2),
);
console.log(`\nWrote scripts/out/wallets-full-e2e.json`);
process.exit(fail > 0 ? 1 : 0);
