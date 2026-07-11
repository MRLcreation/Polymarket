/**
 * Bootstrap markets + learner wallets so Live/Paper readiness can pass.
 * Usage: node scripts/bootstrap-learner.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { createCipheriv, createHash, randomBytes } from "crypto";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

const url = env.SUPABASE_URL;
const sr = env.SUPABASE_SERVICE_ROLE_KEY;
const encKey = env.WALLET_ENCRYPTION_KEY;
if (!url || !sr) {
  console.error("Need SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in .env");
  process.exit(1);
}
if (!encKey) {
  console.error("Need WALLET_ENCRYPTION_KEY in .env");
  process.exit(1);
}

const admin = createClient(url, sr, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function encryptSecret(plaintext) {
  const key = /^[0-9a-fA-F]{64}$/.test(encKey)
    ? Buffer.from(encKey, "hex")
    : createHash("sha256").update(encKey).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString("base64");
}

function log(ok, msg, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${msg}${detail ? " — " + detail : ""}`);
}

// ── 1) Seed markets from local Gamma snapshot (or live fetch) ─────────────
async function seedMarkets() {
  let rows = [];
  const snap = resolve(root, "scratch/gamma-markets.json");
  if (existsSync(snap)) {
    rows = JSON.parse(readFileSync(snap, "utf8"));
    log(true, "Loaded gamma snapshot", `${rows.length} rows`);
  } else {
    try {
      const res = await fetch(
        "https://gamma-api.polymarket.com/markets?limit=40&active=true&closed=false&order=volume24hr&ascending=false",
        { headers: { accept: "application/json" } },
      );
      if (!res.ok) throw new Error(`gamma ${res.status}`);
      rows = await res.json();
      log(true, "Fetched gamma live", `${rows.length} rows`);
    } catch (e) {
      log(false, "Gamma fetch failed", e.message);
      return 0;
    }
  }

  const upserts = [];
  for (const m of rows) {
    let tokens = [];
    try {
      tokens = JSON.parse(m.clobTokenIds || "[]");
    } catch {
      tokens = [];
    }
    if (!Array.isArray(tokens) || tokens.length < 2) continue;
    if (!m.slug || !m.conditionId) continue;
    if (m.closed || m.archived) continue;
    const prices = (() => {
      try {
        return JSON.parse(m.outcomePrices || "[]");
      } catch {
        return [];
      }
    })();
    const yesPrice = Number(prices[0] ?? 0.5);
    upserts.push({
      slug: m.slug,
      name: String(m.question || m.slug).slice(0, 200),
      condition_id: m.conditionId,
      clob_token_id_yes: String(tokens[0]),
      clob_token_id_no: String(tokens[1]),
      neg_risk: !!m.negRisk,
      midpoint: Number.isFinite(yesPrice) ? +yesPrice.toFixed(4) : 0.5,
      spread: 0.02,
      status: "Active",
      strategy: "Delta Neutral",
      volume_24h: Number(m.volume24hr ?? 0),
      rewards_max_spread: Number(m.rewardsMaxSpread ?? 3) / 100,
      rewards_min_size: Number(m.rewardsMinSize ?? 5),
      rewards_daily_rate: Number(m.rewardsMinSize ? 10 : 0) || 1,
      rewards_enabled: true,
      last_synced_at: new Date().toISOString(),
    });
  }

  if (upserts.length === 0) {
    log(false, "No markets to upsert");
    return 0;
  }

  // upsert in chunks
  let n = 0;
  for (let i = 0; i < upserts.length; i += 50) {
    const chunk = upserts.slice(i, i + 50);
    const { error } = await admin.from("markets").upsert(chunk, { onConflict: "slug" });
    if (error) {
      // try without reward columns if migration not applied
      const slim = chunk.map(({ rewards_daily_rate, rewards_enabled, ...r }) => r);
      const { error: e2 } = await admin.from("markets").upsert(slim, { onConflict: "slug" });
      if (e2) {
        log(false, "Market upsert failed", e2.message);
        return n;
      }
    }
    n += chunk.length;
  }
  log(true, "Markets seeded", `${n} upserted`);
  return n;
}

// ── 2) Ensure paper + live demo wallets for a user ─────────────────────────
async function ensureWalletsForUser(userId, email) {
  await admin.from("profiles").upsert(
    { id: userId, email, display_name: email?.split("@")[0] || "Trader" },
    { onConflict: "id" },
  );
  await admin.from("user_roles").upsert(
    { user_id: userId, role: "trader" },
    { onConflict: "user_id,role" },
  );

  // Paper wallets (2)
  for (const [label, bal] of [
    ["Paper Maker", 10000],
    ["Paper Taker", 5000],
  ]) {
    const { data: existing } = await admin
      .from("wallets")
      .select("id")
      .eq("user_id", userId)
      .eq("label", label)
      .eq("paper_mode", true)
      .maybeSingle();
    let wid = existing?.id;
    if (!wid) {
      const pk = generatePrivateKey();
      const acc = privateKeyToAccount(pk);
      const { data, error } = await admin
        .from("wallets")
        .insert({
          user_id: userId,
          label,
          address: acc.address,
          network: "polygon",
          role: label.includes("Maker") ? "Maker" : "Taker",
          paper_mode: true,
          status: "active",
          balance_usdc: bal,
          source: "generated",
        })
        .select("id")
        .single();
      if (error) {
        log(false, `Paper wallet ${label} (${email})`, error.message);
        continue;
      }
      wid = data.id;
    } else {
      await admin.from("wallets").update({ balance_usdc: bal, status: "active" }).eq("id", wid);
    }
    await admin.from("strategy_settings").upsert(
      {
        wallet_id: wid,
        engine_running: true,
        mode: "delta_neutral",
        exposure_limit: 5000,
        daily_loss_limit: 500,
        order_cap: 200,
      },
      { onConflict: "wallet_id" },
    );
    log(true, `Paper wallet ${label}`, `${email} bal=$${bal}`);
  }

  // Live demo wallet (key on file + funded ledger — not real on-chain money)
  {
    const label = "Live Demo Wallet";
    const { data: existing } = await admin
      .from("wallets")
      .select("id")
      .eq("user_id", userId)
      .eq("label", label)
      .eq("paper_mode", false)
      .maybeSingle();
    let wid = existing?.id;
    const pk = generatePrivateKey();
    const acc = privateKeyToAccount(pk);
    const encrypted = encryptSecret(pk);
    if (!wid) {
      const { data, error } = await admin
        .from("wallets")
        .insert({
          user_id: userId,
          label,
          address: acc.address,
          network: "polygon",
          role: "Maker",
          paper_mode: false,
          status: "active",
          balance_usdc: 100,
          source: "generated",
          encrypted_private_key: encrypted,
        })
        .select("id")
        .single();
      if (error) {
        log(false, `Live demo (${email})`, error.message);
      } else {
        wid = data.id;
        log(true, `Live demo wallet`, `${email} ${acc.address} $100`);
      }
    } else {
      await admin
        .from("wallets")
        .update({
          balance_usdc: 100,
          status: "active",
          encrypted_private_key: encrypted,
          address: acc.address,
          source: "generated",
        })
        .eq("id", wid);
      log(true, `Live demo refreshed`, `${email} ${acc.address} $100`);
    }
    if (wid) {
      await admin.from("strategy_settings").upsert(
        {
          wallet_id: wid,
          engine_running: true,
          mode: "delta_neutral",
          exposure_limit: 500,
          daily_loss_limit: 50,
          order_cap: 50,
          q_bid: 25,
        },
        { onConflict: "wallet_id" },
      );
      log(true, "Live bot started", `${email} engine_running=true`);
    }
  }
}

async function bootstrapUser() {
  const email = "learner@polyboot.test";
  const password = "LearnPoly123!";
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
  let user = list?.users?.find((u) => u.email === email);
  if (!user) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: "Learner" },
    });
    if (error) {
      log(false, "Create learner", error.message);
      return null;
    }
    user = data.user;
    log(true, "Created learner user", user.id);
  } else {
    await admin.auth.admin.updateUserById(user.id, { email_confirm: true });
    log(true, "Learner user exists", user.id);
  }

  await ensureWalletsForUser(user.id, email);

  // Also bootstrap every real (non-smoke) account so current login is ready
  const realUsers = (list?.users ?? []).filter((u) => {
    const e = (u.email || "").toLowerCase();
    if (!e) return false;
    if (e === email) return false;
    if (e.startsWith("smoke") && e.endsWith("@polyboot.test")) return false;
    return true;
  });
  for (const u of realUsers) {
    log(true, "Bootstrapping real user", u.email);
    await ensureWalletsForUser(u.id, u.email);
  }

  console.log("\n=== LOGIN ===");
  console.log("Email:   ", email);
  console.log("Password:", password);
  console.log("Also ready for:", realUsers.map((u) => u.email).join(", ") || "(none)");
  console.log("Open:    http://localhost:8080/auth");
  console.log("Then:    Live mode → hard refresh (Ctrl+Shift+R) readiness");
  return user.id;
}

const n = await seedMarkets();
await bootstrapUser();
const { count: mc } = await admin.from("markets").select("id", { count: "exact", head: true });
const { count: wc } = await admin.from("wallets").select("id", { count: "exact", head: true });
console.log(`\nDB now: markets=${mc} wallets=${wc}`);
process.exit(n > 0 ? 0 : 1);
