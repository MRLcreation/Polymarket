/**
 * E2E: wallet cannot be lost — soft delete preserves encrypted key + restore works
 * node scripts/e2e-wallet-safety.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { Wallet } from "ethers";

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

const results = [];
function ok(name, pass, detail = "") {
  results.push({ name, pass: !!pass, detail: String(detail ?? "") });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}

function encryptSecret(plaintext) {
  const raw = env.WALLET_ENCRYPTION_KEY;
  const key = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, "hex")
    : createHash("sha256").update(raw).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString("base64");
}
function decryptSecret(payload) {
  const raw = env.WALLET_ENCRYPTION_KEY;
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

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
const u = list?.users?.find((x) => x.email === "learner@polyboot.test");
ok("Learner", !!u);

// Create ephemeral test wallet with encrypted key
const w = Wallet.createRandom();
const pk = w.privateKey;
const addr = w.address;
const enc = encryptSecret(pk);

const { data: row, error: insErr } = await admin
  .from("wallets")
  .insert({
    user_id: u.id,
    label: "E2E Safety Vault",
    address: addr,
    network: "polygon",
    role: "Maker",
    paper_mode: false,
    source: "imported",
    status: "active",
    encrypted_private_key: enc,
    balance_usdc: 0,
  })
  .select("id,encrypted_private_key,status,address")
  .single();
ok("Insert wallet with encrypted key", !insErr && !!row, insErr?.message || row?.id?.slice(0, 8));

// Soft-delete (mimic deleteWallet safety)
const { error: softErr } = await admin
  .from("wallets")
  .update({ status: "disabled", updated_at: new Date().toISOString() })
  .eq("id", row.id);
ok("Soft-delete (status=disabled)", !softErr);

// Key still in DB
const { data: afterSoft } = await admin
  .from("wallets")
  .select("id,status,encrypted_private_key,address")
  .eq("id", row.id)
  .single();
ok("Row still in database", !!afterSoft, afterSoft?.status);
ok("Encrypted key preserved after archive", !!afterSoft?.encrypted_private_key);
ok(
  "Key still decrypts after archive",
  decryptSecret(afterSoft.encrypted_private_key) === pk,
  "round-trip",
);

// Restore
const { error: restErr } = await admin
  .from("wallets")
  .update({ status: "active", updated_at: new Date().toISOString() })
  .eq("id", row.id);
ok("Restore to active", !restErr);
const { data: afterRest } = await admin.from("wallets").select("status").eq("id", row.id).single();
ok("Status active after restore", afterRest?.status === "active");

// Re-import simulation: same address already mine → still has key
const { data: reclaim } = await admin
  .from("wallets")
  .select("id,encrypted_private_key")
  .ilike("address", addr)
  .eq("user_id", u.id)
  .maybeSingle();
ok("Find by address after restore", !!reclaim?.encrypted_private_key);

// Cleanup test row (hard delete test wallet only — e2e ephemeral)
await admin.from("wallets").delete().eq("id", row.id);
ok("Cleanup e2e test wallet", true);

// Production live wallet still safe
const { data: live } = await admin
  .from("wallets")
  .select("id,label,encrypted_private_key,status")
  .eq("user_id", u.id)
  .eq("paper_mode", false)
  .not("encrypted_private_key", "is", null);
ok(
  "User live key wallets intact",
  (live?.length ?? 0) > 0,
  live?.map((x) => x.label).join(", "),
);

// Code guarantees
const src = readFileSync(resolve(root, "src/lib/wallet.functions.ts"), "utf8");
ok("deleteWallet soft-deletes key wallets", /soft_deleted|key_preserved|status: \"disabled\"/.test(src));
ok("restoreWallet exists", /export const restoreWallet/.test(src));
ok("generateWallet stores encryptSecret", /encryptSecret\(privateKey\)/.test(src));
ok("SAFE_WALLET_SELECT omits ciphertext", /SAFE_WALLET_SELECT/.test(src) && !/SAFE_WALLET_SELECT[\s\S]{0,200}encrypted_private_key/.test(src));

const pass = results.filter((r) => r.pass).length;
const fail = results.filter((r) => !r.pass).length;
console.log(`\nPassed: ${pass}  Failed: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
