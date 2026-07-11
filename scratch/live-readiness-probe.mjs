/**
 * Full live readiness probe — real CLOB, real keys, no mocks.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { Wallet } from "ethers";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

function decryptSecret(payload) {
  const key = /^[0-9a-fA-F]{64}$/.test(env.WALLET_ENCRYPTION_KEY)
    ? Buffer.from(env.WALLET_ENCRYPTION_KEY, "hex")
    : createHash("sha256").update(env.WALLET_ENCRYPTION_KEY).digest();
  const buf = Buffer.from(payload, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

console.log("=== ENV ===");
console.log("WALLET_ENCRYPTION_KEY", !!env.WALLET_ENCRYPTION_KEY);
console.log("CRON_SECRET", !!env.CRON_SECRET);
console.log("POLYMARKET_FUNDER_ADDRESS", env.POLYMARKET_FUNDER_ADDRESS || "(not set)");
console.log("POLYMARKET_SIGNATURE_TYPE", env.POLYMARKET_SIGNATURE_TYPE || "(not set)");
console.log("POLYGON_RPC_URL", env.POLYGON_RPC_URL || "(default)");

// CLOB ok
for (const url of [
  "https://clob.polymarket.com/ok",
  "https://clob.polymarket.com/sampling-markets?limit=1",
]) {
  try {
    const r = await fetch(url, { headers: { accept: "application/json" } });
    console.log("CLOB", url.split(".com")[1], r.status, (await r.text()).slice(0, 40));
  } catch (e) {
    console.log("CLOB fail", e.message);
  }
}

// markets
const { count: mCount } = await admin
  .from("markets")
  .select("id", { count: "exact", head: true })
  .eq("status", "Active")
  .not("clob_token_id_yes", "is", null);
console.log("Active markets with CLOB tokens:", mCount);

// all live wallets
const { data: lives, error: le } = await admin
  .from("wallets")
  .select("*")
  .eq("paper_mode", false);
console.log("\n=== LIVE WALLETS ===", le?.message ?? `count=${lives?.length}`);
const { data: users } = await admin.auth.admin.listUsers({ perPage: 50 });
const byId = Object.fromEntries((users?.users ?? []).map((u) => [u.id, u.email]));

for (const w of lives ?? []) {
  console.log("\n---", w.label, byId[w.user_id] ?? w.user_id.slice(0, 8));
  console.log("  address", w.address);
  console.log("  status", w.status, "source", w.source);
  console.log("  balance_usdc (ledger)", w.balance_usdc);
  console.log("  has key", !!w.encrypted_private_key);
  console.log("  funder_address col", w.funder_address ?? "(column missing or null)");
  console.log("  signature_type col", w.signature_type ?? "(column missing or null)");

  const { data: ss } = await admin
    .from("strategy_settings")
    .select("*")
    .eq("wallet_id", w.id)
    .maybeSingle();
  console.log("  strategy_settings", ss ? { engine_running: ss.engine_running, mode: ss.mode } : "NONE");

  if (!w.encrypted_private_key) continue;
  let pk;
  try {
    pk = decryptSecret(w.encrypted_private_key);
    console.log("  decrypt OK", pk.slice(0, 6) + "…");
  } catch (e) {
    console.log("  decrypt FAIL", e.message);
    continue;
  }
  const signer = new Wallet(pk.startsWith("0x") ? pk : `0x${pk}`);
  console.log("  signer address", signer.address);
  console.log("  address match", signer.address.toLowerCase() === String(w.address).toLowerCase());

  // on-chain pUSD via simple eth_call if we know token - skip, use app module later
}

// Try clob client via dynamic import of project code
console.log("\n=== CLOB CLIENT PROBE (MRL or first with key) ===");
const probe = (lives ?? []).find((w) => w.encrypted_private_key);
if (probe) {
  try {
    // Use same approach as server - run via vite-node or import built
    const { createRequire } = await import("module");
    // Direct: replicate getBalanceAllowance with clob-client-v2
    const { ClobClient, Chain, SignatureTypeV2, AssetType } = await import("@polymarket/clob-client-v2");
    const { createL1Headers } = await import("@polymarket/clob-client-v2");
    // Fall back simpler path from polymarket-live
    const pk = decryptSecret(probe.encrypted_private_key);
    const signer = new Wallet(pk.startsWith("0x") ? pk : `0x${pk}`);
    console.log("EOA", signer.address);

    // create/derive api key via host
    const host = "https://clob.polymarket.com";
    // Use ClobClient createOrDeriveApiKey if available
    const client0 = new ClobClient({ host, chain: Chain.POLYGON, signer, retryOnError: true });
    let creds;
    try {
      if (typeof client0.createOrDeriveApiKey === "function") {
        creds = await client0.createOrDeriveApiKey();
        console.log("createOrDeriveApiKey OK", Object.keys(creds || {}));
      } else {
        console.log("createOrDeriveApiKey missing, methods:", Object.getOwnPropertyNames(Object.getPrototypeOf(client0)).slice(0, 40));
      }
    } catch (e) {
      console.log("createOrDeriveApiKey error:", e.message?.slice(0, 300));
    }

    const funder = env.POLYMARKET_FUNDER_ADDRESS || signer.address;
    const sigType = Number(env.POLYMARKET_SIGNATURE_TYPE ?? 0) || SignatureTypeV2.EOA;
    console.log("funder", funder, "sigType", sigType);

    if (creds) {
      const client = new ClobClient({
        host,
        chain: Chain.POLYGON,
        signer,
        creds,
        signatureType: sigType,
        funderAddress: funder,
        retryOnError: true,
      });
      try {
        const bal = await client.getBalanceAllowance({ asset_type: AssetType.COLLATERAL });
        console.log("getBalanceAllowance raw", JSON.stringify(bal).slice(0, 400));
        const raw = Number(bal?.balance ?? 0);
        console.log("CLOB pUSD", raw / 1e6);
      } catch (e) {
        console.log("getBalanceAllowance error", e.message?.slice(0, 400));
      }
    }
  } catch (e) {
    console.log("probe fatal", e.message, e.stack?.split("\n").slice(0, 5).join("\n"));
  }
}

// Column existence
const sample = lives?.[0];
if (sample) {
  console.log("\n=== wallet columns present ===");
  console.log(Object.keys(sample).sort().join(", "));
}
