import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { createDecipheriv, createHash } from "crypto";
import { Wallet } from "ethers";
import {
  ClobClient,
  Chain,
  AssetType,
  SignatureTypeV2,
  Side,
  OrderType,
} from "@polymarket/clob-client-v2";

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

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
  auth: { persistSession: false },
});
const { data: users } = await admin.auth.admin.listUsers({ perPage: 50 });
const u = users.users.find((x) => x.email === "learner@polyboot.test");
const { data: w } = await admin
  .from("wallets")
  .select("*")
  .eq("user_id", u.id)
  .eq("paper_mode", false)
  .not("encrypted_private_key", "is", null)
  .limit(1)
  .single();
const pk = decryptSecret(w.encrypted_private_key);
const signer = new Wallet(pk.startsWith("0x") ? pk : `0x${pk}`);
const boot = new ClobClient({
  host: "https://clob.polymarket.com",
  chain: Chain.POLYGON,
  signer,
  retryOnError: true,
});
const raw = await boot.createOrDeriveApiKey();
const src = raw?.data && typeof raw.data === "object" ? raw.data : raw;
const creds = {
  key: src.key ?? src.apiKey,
  secret: src.secret ?? src.apiSecret,
  passphrase: src.passphrase ?? src.apiPassphrase,
};
const { data: m } = await admin
  .from("markets")
  .select("*")
  .eq("status", "Active")
  .ilike("name", "%Belgium win the 2026%")
  .limit(1)
  .single();
const token = m.clob_token_id_yes;
const mid = Number(m.midpoint);
const size = 5;
const price = Math.max(0.001, +(mid - 0.005).toFixed(3));
console.log("market", m.name, "mid", mid, "px", price, "sz", size, "addr", signer.address);

for (const [label, sig] of [
  ["EOA", SignatureTypeV2.EOA],
  ["POLY_1271", SignatureTypeV2.POLY_1271],
]) {
  const client = new ClobClient({
    host: "https://clob.polymarket.com",
    chain: Chain.POLYGON,
    signer,
    creds,
    signatureType: sig,
    funderAddress: signer.address,
    retryOnError: true,
  });
  try {
    const bal = await client.getBalanceAllowance({ asset_type: AssetType.COLLATERAL });
    const usd = Number(bal.balance) / 1e6;
    try {
      await client.updateBalanceAllowance({ asset_type: AssetType.COLLATERAL });
    } catch {
      /* */
    }
    const signed = await client.createOrder(
      { tokenID: token, price, side: Side.BUY, size },
      { negRisk: false },
    );
    const posted = await client.postOrder(signed, OrderType.GTC, true, false);
    console.log(label, "usd", usd.toFixed(4), "post", JSON.stringify(posted).slice(0, 400));
    if (posted?.orderID) {
      try {
        await client.cancelOrder({ orderID: posted.orderID });
        console.log(label, "cancelled ok", posted.orderID);
      } catch (e) {
        console.log(label, "cancel fail", e.message);
      }
    }
  } catch (e) {
    console.log(label, "ERR", (e.message || String(e)).slice(0, 300));
  }
}
