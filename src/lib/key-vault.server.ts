import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";

/**
 * AES-256-GCM at-rest encryption for wallet private keys.
 * The master key is taken from WALLET_ENCRYPTION_KEY (hex, 64 chars = 32 bytes).
 * If shorter/missing-hex, we SHA-256 it to derive a 32-byte key so the system
 * still functions during setup, but operators should provide a proper 32-byte hex key.
 *
 * Payload format: base64( iv(12) || authTag(16) || ciphertext )
 */
function getMasterKey(): Buffer {
  const raw = process.env.WALLET_ENCRYPTION_KEY;
  if (!raw) throw new Error("WALLET_ENCRYPTION_KEY is not configured");
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  return createHash("sha256").update(raw).digest();
}

export function encryptSecret(plaintext: string): string {
  const key = getMasterKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString("base64");
}

export function decryptSecret(payload: string): string {
  const key = getMasterKey();
  const buf = Buffer.from(payload, "base64");
  if (buf.length < 28) throw new Error("Encrypted payload too short");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString("utf8");
}
