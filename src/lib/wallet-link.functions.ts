import { createServerFn } from "@tanstack/react-start";
import { getRequestHost, getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { verifyMessage, isAddress, getAddress } from "viem";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const NONCE_TTL_MS = 5 * 60 * 1000;

export function buildSiweMessage(args: {
  address: string;
  nonce: string;
  issuedAt: string;
  domain: string;
}) {
  return [
    `${args.domain} wants you to sign in with your Ethereum account:`,
    args.address,
    "",
    "Link this wallet to your Polymarket Liquidity Suite account.",
    "",
    `URI: https://${args.domain}`,
    `Version: 1`,
    `Chain ID: 137`,
    `Nonce: ${args.nonce}`,
    `Issued At: ${args.issuedAt}`,
  ].join("\n");
}

/** Resolve the host the server is actually serving from, for SIWE domain binding. */
function getServerHost(): string {
  // Prefer the request Host header; fall back to forwarded host or configured APP_HOST.
  const host =
    getRequestHost({ xForwardedHost: true }) ||
    getRequestHeader("host") ||
    process.env.APP_HOST ||
    "";
  // Strip any scheme / path defensively.
  return host.replace(/^https?:\/\//i, "").split("/")[0].toLowerCase();
}

export const getWalletNonce = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const nonce = crypto.randomUUID().replace(/-/g, "");
    const issuedAt = new Date().toISOString();
    const domain = getServerHost();

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("siwe_nonces").insert({
      nonce,
      user_id: context.userId,
      issued_at: issuedAt,
    });
    if (error) throw new Error("Failed to issue nonce");

    return { nonce, issuedAt, domain };
  });

const VerifyInput = z.object({
  address: z.string().min(10).max(64),
  signature: z.string().min(20).max(400),
  nonce: z.string().min(8).max(64),
  issuedAt: z.string().min(10).max(64),
  domain: z.string().min(3).max(128),
});

export const verifyAndSaveWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => VerifyInput.parse(d))
  .handler(async ({ data, context }) => {
    if (!isAddress(data.address)) throw new Error("Invalid address");

    // 1. Domain binding — reject signatures whose SIWE domain does not match
    //    the host this server is actually serving from. Prevents phishing pages
    //    from collecting signatures for our domain and replaying them here.
    const expectedHost = getServerHost();
    const claimedHost = data.domain.replace(/^https?:\/\//i, "").split("/")[0].toLowerCase();
    if (!expectedHost || claimedHost !== expectedHost) {
      throw new Error("Invalid SIWE domain");
    }

    // 2. Freshness window.
    const issued = Date.parse(data.issuedAt);
    if (Number.isNaN(issued) || Date.now() - issued > NONCE_TTL_MS) {
      throw new Error("Nonce expired — try again");
    }

    // 3. Server-side nonce check + single-use consumption.
    //    The nonce must (a) have been issued by us, (b) belong to this user,
    //    (c) not already be consumed.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: consumed, error: consumeErr } = await supabaseAdmin
      .from("siwe_nonces")
      .update({ consumed_at: new Date().toISOString() })
      .eq("nonce", data.nonce)
      .eq("user_id", context.userId)
      .is("consumed_at", null)
      .gte("issued_at", new Date(Date.now() - NONCE_TTL_MS).toISOString())
      .select("nonce")
      .maybeSingle();
    if (consumeErr || !consumed) {
      throw new Error("Unknown or already-used nonce");
    }

    // 4. Verify the signature against the exact message the client signed.
    const checksummed = getAddress(data.address);
    const message = buildSiweMessage({
      address: checksummed,
      nonce: data.nonce,
      issuedAt: data.issuedAt,
      domain: claimedHost,
    });
    const ok = await verifyMessage({
      address: checksummed,
      message,
      signature: data.signature as `0x${string}`,
    });
    if (!ok) throw new Error("Signature verification failed");

    const { error } = await context.supabase
      .from("profiles")
      .update({
        wallet_address: checksummed,
        wallet_verified_at: new Date().toISOString(),
        wallet_chain_id: 137,
      })
      .eq("id", context.userId);
    if (error) {
      if (error.code === "23505") throw new Error("That wallet is already linked to another account");
      throw new Error(error.message);
    }
    return { address: checksummed };
  });

export const disconnectLinkedWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { error } = await context.supabase
      .from("profiles")
      .update({
        wallet_address: null,
        wallet_verified_at: null,
        wallet_chain_id: null,
      })
      .eq("id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
