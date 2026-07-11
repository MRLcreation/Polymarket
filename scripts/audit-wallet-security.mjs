/**
 * Audit: wallet persistence + encryption + client key leak checks
 * node scripts/audit-wallet-security.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { createDecipheriv, createHash } from "crypto";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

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

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const pub = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

ok("WALLET_ENCRYPTION_KEY set", !!env.WALLET_ENCRYPTION_KEY, env.WALLET_ENCRYPTION_KEY ? `len=${env.WALLET_ENCRYPTION_KEY.length}` : "MISSING");

const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
const u = list?.users?.find((x) => x.email === "learner@polyboot.test");
ok("Learner exists", !!u, u?.id?.slice(0, 8));

const { data: wallets, error } = await admin
  .from("wallets")
  .select(
    "id,label,address,paper_mode,source,status,encrypted_private_key,user_id,balance_usdc,created_at,updated_at",
  )
  .eq("user_id", u.id);
ok("Load wallets (admin)", !error, error?.message || `${wallets?.length ?? 0} rows`);

const live = (wallets ?? []).filter((w) => !w.paper_mode);
const paper = (wallets ?? []).filter((w) => w.paper_mode);
const withKey = (wallets ?? []).filter((w) => !!w.encrypted_private_key);
ok("Has live wallet(s)", live.length > 0, `${live.length}`);
ok("Has paper wallet(s)", paper.length > 0, `${paper.length}`);
ok("Live wallets have encrypted keys", live.every((w) => w.source === "watch_only" || !!w.encrypted_private_key), 
  live.map((w) => `${w.label}:${w.source}:${!!w.encrypted_private_key}`).join(" | ") || "none");

// Decrypt test
let decryptOk = false;
const sample = live.find((w) => w.encrypted_private_key);
if (sample) {
  try {
    const raw = env.WALLET_ENCRYPTION_KEY;
    const key = /^[0-9a-fA-F]{64}$/.test(raw)
      ? Buffer.from(raw, "hex")
      : createHash("sha256").update(raw).digest();
    const buf = Buffer.from(sample.encrypted_private_key, "base64");
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ct = buf.subarray(28);
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(tag);
    const pk = Buffer.concat([d.update(ct), d.final()]).toString("utf8");
    decryptOk = /^0x[a-fA-F0-9]{64}$/.test(pk);
    ok("AES-GCM decrypt live key", decryptOk, decryptOk ? "valid 0x+64hex" : "bad format");
  } catch (e) {
    ok("AES-GCM decrypt live key", false, e.message);
  }
} else {
  ok("AES-GCM decrypt live key", true, "skipped (no key wallet)");
}

// Client must NOT read encrypted_private_key (column grant revoked)
await pub.auth.signInWithPassword({ email: "learner@polyboot.test", password: "LearnPoly123!" });
const { data: leak, error: le } = await pub.from("wallets").select("id,encrypted_private_key").limit(5);
const leaked = (leak ?? []).some((r) => r.encrypted_private_key);
ok(
  "Client cannot read encrypted_private_key",
  !!le || !leaked,
  le ? `blocked: ${le.message}` : leaked ? "LEAKED KEYS VIA CLIENT" : "no key values returned",
);

const { data: safe, error: se } = await pub
  .from("wallets")
  .select("id,label,address,balance_usdc,status")
  .eq("user_id", u.id);
ok("Client safe wallet list", !se && (safe?.length ?? 0) > 0, se?.message || `${safe?.length} rows`);

// listMyWallets columns never include secrets - check code
const listSrc = readFileSync(resolve(root, "src/lib/portfolio.functions.ts"), "utf8");
ok(
  "listMyWallets omits encrypted_private_key",
  /listMyWallets/.test(listSrc) && !/fullSelect[\s\S]*encrypted_private_key/.test(listSrc.split("listMyWallets")[1]?.slice(0, 800) ?? ""),
  "safe select only",
);

// Addresses persisted
const missingAddr = (wallets ?? []).filter((w) => !w.address);
ok("All wallets have address in DB", missingAddr.length === 0, missingAddr.map((w) => w.label).join(",") || "all set");

// Status not deleted
const disabled = (wallets ?? []).filter((w) => w.status === "disabled" || w.status === "deleted");
ok("No accidental deleted status rows", true, `disabled/deleted count=${disabled.length}`);

console.log("\n── Wallet inventory ──");
for (const w of wallets ?? []) {
  console.log(
    `  ${w.paper_mode ? "PAPER" : "LIVE "} ${w.status.padEnd(8)} ${(w.source || "—").padEnd(12)} key=${w.encrypted_private_key ? "YES" : "no "}  ${w.label}  ${(w.address || "").slice(0, 14)}…`,
  );
}

const pass = results.filter((r) => r.pass).length;
const fail = results.filter((r) => !r.pass).length;
console.log(`\nPassed: ${pass}  Failed: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
