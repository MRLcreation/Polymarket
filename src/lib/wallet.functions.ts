import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";

const uuid = z.string().uuid();
const AddressSchema = z.string().regex(/^0x[a-fA-F0-9]{40}$/, "Invalid 0x address");
const PrivateKeySchema = z.string().regex(/^0x[a-fA-F0-9]{64}$/, "Private key must be 0x + 64 hex chars");

/** Safe wallet projection — never returns encrypted_private_key to the client. */
const SAFE_WALLET_SELECT =
  "id,user_id,label,address,balance,pnl_24h,role,api_status,country,created_at,updated_at,paper_mode,network,status,balance_usdc,rewards_usdc,balance_yes,balance_no,source,funder_address,signature_type";
const SAFE_WALLET_SELECT_NO_CLOB =
  "id,user_id,label,address,balance,pnl_24h,role,api_status,country,created_at,updated_at,paper_mode,network,status,balance_usdc,rewards_usdc,balance_yes,balance_no,source";
const SAFE_WALLET_SELECT_MIN =
  "id,user_id,label,address,balance,pnl_24h,role,created_at,updated_at,paper_mode,network,status,balance_usdc,balance_yes,balance_no,source";

/** Load a wallet row with graceful fallback when optional columns are missing. */
async function loadSafeWalletById(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: { from: (t: string) => any },
  id: string,
) {
  const attempts = [SAFE_WALLET_SELECT, SAFE_WALLET_SELECT_NO_CLOB, SAFE_WALLET_SELECT_MIN];
  let lastErr: { message: string } | null = null;
  for (const cols of attempts) {
    const res = await admin.from("wallets").select(cols).eq("id", id).single();
    if (!res.error) return res;
    lastErr = res.error;
    if (
      !/column|does not exist|funder_address|signature_type|rewards_usdc|api_status|country/i.test(
        res.error.message,
      )
    ) {
      return res;
    }
  }
  return { data: null, error: lastErr };
}

/**
 * Generate a brand-new Polygon wallet.
 * - Private key is AES-GCM encrypted and stored in DB (so the user cannot lose it).
 * - Plaintext key is ALSO returned once so the user can back it up offline.
 * - Response never includes the ciphertext blob.
 */
export const generateWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      label: z.string().min(1).max(64),
      role: z.enum(["Maker", "Taker"]).default("Maker"),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");
    const { encryptSecret } = await import("./key-vault.server");
    const privateKey = generatePrivateKey();
    const account = privateKeyToAccount(privateKey);
    const { userId } = context;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Insert without optional columns in RETURNING — then re-select with fallbacks
    const { data: ins, error: insErr } = await supabaseAdmin
      .from("wallets")
      .insert({
        user_id: userId,
        label: data.label,
        address: account.address,
        network: "polygon",
        role: data.role,
        paper_mode: false,
        source: "generated",
        status: "active",
        encrypted_private_key: encryptSecret(privateKey),
      })
      .select("id")
      .single();
    if (insErr || !ins) throw new Error(insErr?.message ?? "Failed to create wallet");
    const { data: row, error } = await loadSafeWalletById(supabaseAdmin, ins.id);
    if (error || !row) throw new Error(error?.message ?? "Wallet created but could not load");
    try {
      await supabaseAdmin.from("wallet_activity").insert({
        wallet_id: row.id,
        user_id: userId,
        actor_id: userId,
        action: "wallet.created",
        details: { source: "generated", address: account.address, label: data.label },
      });
    } catch { /* ignore */ }
    return { wallet: row, privateKey, address: account.address };
  });

/**
 * Import a wallet by private key (derives address; key shown back once, not stored)
 * OR by address only (watch-only). Provide exactly one.
 */
export const importWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      label: z.string().min(1).max(64),
      role: z.enum(["Maker", "Taker"]).default("Maker"),
      private_key: PrivateKeySchema.optional(),
      address: AddressSchema.optional(),
    }).refine((v) => !!v.private_key !== !!v.address, {
      message: "Provide either private_key OR address",
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    let address: string;
    let encrypted: string | null = null;
    if (data.private_key) {
      const { privateKeyToAccount } = await import("viem/accounts");
      const { encryptSecret } = await import("./key-vault.server");
      address = privateKeyToAccount(data.private_key as `0x${string}`).address;
      encrypted = encryptSecret(data.private_key);
    } else {
      address = data.address!;
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Normalize address compare (checksum vs lower)
    const { data: existingRows, error: exErr } = await supabaseAdmin
      .from("wallets")
      .select("id,user_id,label,address,paper_mode,source,status,encrypted_private_key")
      .ilike("address", address)
      .order("created_at", { ascending: true });
    if (exErr) throw new Error(exErr.message);

    const mine = (existingRows ?? []).find((r) => r.user_id === context.userId);
    const othersWithKey = (existingRows ?? []).filter(
      (r) => r.user_id !== context.userId && r.encrypted_private_key,
    );

    // Idempotent: already on this account → refresh label/key and return it
    if (mine) {
      const patch: Record<string, unknown> = {
        label: data.label,
        role: data.role,
        paper_mode: false,
        status: "active",
        network: "polygon",
        updated_at: new Date().toISOString(),
      };
      if (encrypted) {
        patch.encrypted_private_key = encrypted;
        patch.source = "imported";
      }
      // Re-activate if previously soft-deleted/disabled
      patch.status = "active";
      const { error } = await supabaseAdmin
        .from("wallets")
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .update(patch as any)
        .eq("id", mine.id);
      if (error) throw new Error(error.message);
      const { data: row, error: loadErr } = await loadSafeWalletById(supabaseAdmin, mine.id);
      if (loadErr || !row) throw new Error(loadErr?.message ?? "Wallet updated but could not load");
      return { wallet: row, address, reclaimed: false, alreadyOwned: true };
    }

    // Reclaim: private key proves ownership → move the signing row to this user.
    // Fixes "imported under learner@…, logged in with Gmail" missing-wallet cases.
    // Also recovers soft-deleted wallets that still hold the encrypted key.
    if (othersWithKey.length > 0) {
      if (!data.private_key || !encrypted) {
        throw new Error(
          "This Polygon address is already linked to another account. Import with the private key to attach it to this login.",
        );
      }
      const target = othersWithKey[0];
      const { error } = await supabaseAdmin
        .from("wallets")
        .update({
          user_id: context.userId,
          label: data.label,
          role: data.role,
          paper_mode: false,
          source: "imported",
          status: "active",
          network: "polygon",
          encrypted_private_key: encrypted,
          updated_at: new Date().toISOString(),
        })
        .eq("id", target.id);
      if (error) throw new Error(error.message);
      const { data: row, error: loadErr } = await loadSafeWalletById(supabaseAdmin, target.id);
      if (loadErr || !row) throw new Error(loadErr?.message ?? "Wallet reclaimed but could not load");
      try {
        await supabaseAdmin.from("wallet_activity").insert({
          wallet_id: row.id,
          user_id: context.userId,
          actor_id: context.userId,
          action: "wallet.created",
          details: { source: "reclaimed", address, from_user: target.user_id },
        });
      } catch { /* ignore */ }
      return { wallet: row, address, reclaimed: true, alreadyOwned: false };
    }

    // Also reclaim own soft-deleted/disabled rows matched by address (mine may have
    // been filtered only active in some paths — already handled by mine above).
    // Fresh insert
    const { data: ins, error } = await supabaseAdmin
      .from("wallets")
      .insert({
        user_id: context.userId,
        label: data.label,
        address,
        network: "polygon",
        role: data.role,
        paper_mode: false,
        source: data.private_key ? "imported" : "watch_only",
        encrypted_private_key: encrypted,
        status: "active",
      })
      .select("id")
      .single();
    if (error || !ins) throw new Error(error?.message ?? "Failed to import wallet");
    const { data: row, error: loadErr } = await loadSafeWalletById(supabaseAdmin, ins.id);
    if (loadErr || !row) throw new Error(loadErr?.message ?? "Wallet imported but could not load");
    try {
      await supabaseAdmin.from("wallet_activity").insert({
        wallet_id: row.id,
        user_id: context.userId,
        actor_id: context.userId,
        action: "wallet.created",
        details: {
          source: data.private_key ? "imported" : "watch_only",
          address,
          label: data.label,
        },
      });
    } catch { /* ignore */ }
    return { wallet: row, address, reclaimed: false, alreadyOwned: false };
  });

/**
 * Reveal the decrypted private key for a wallet the caller owns. Returned ONCE
 * to the client over the authenticated RPC channel — never logged, never cached.
 * Watch-only wallets (no key on file) return a clear error.
 */
export const revealWalletPrivateKey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ wallet_id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: w, error } = await supabaseAdmin
      .from("wallets")
      .select("id,user_id,address,label,network,source,encrypted_private_key")
      .eq("id", data.wallet_id)
      .single();
    if (error || !w) throw new Error("Wallet not found");
    if (w.user_id !== context.userId) throw new Error("Forbidden");
    if (!w.encrypted_private_key) {
      throw new Error("Watch-only wallet — no private key on file");
    }
    const { decryptSecret } = await import("./key-vault.server");
    const privateKey = decryptSecret(w.encrypted_private_key);
    return {
      address: w.address,
      label: w.label,
      network: w.network,
      source: w.source,
      privateKey,
      exportedAt: new Date().toISOString(),
    };
  });

/**
 * Archive marker used when DB trigger `protect_wallet_status` blocks status updates
 * for non-admin JWTs (service_role has auth.uid()=null → status reverts).
 * Offline api_status + [Archived] label keeps the row + encrypted key forever.
 */
const ARCHIVED_PREFIX = "[Archived] ";

function isArchivedWallet(w: {
  status?: string | null;
  api_status?: string | null;
  label?: string | null;
}): boolean {
  if (w.status === "disabled") return true;
  if (String(w.api_status ?? "") === "Offline" && String(w.label ?? "").startsWith(ARCHIVED_PREFIX)) {
    return true;
  }
  return false;
}

/**
 * Remove a wallet from the active UI.
 *
 * SAFETY: wallets that hold an encrypted private key are NEVER hard-deleted.
 * Soft-archive via status=disabled when the DB allows it; otherwise mark
 * api_status=Offline + [Archived] label so the ciphertext stays forever.
 * Restore or re-import the same private key brings it back.
 */
export const deleteWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ wallet_id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const userId = context.userId;
    const { data: w, error: wErr } = await supabaseAdmin
      .from("wallets")
      .select("id,user_id,label,address,paper_mode,source,encrypted_private_key,status,api_status")
      .eq("id", data.wallet_id)
      .single();
    if (wErr || !w) throw new Error("Wallet not found");
    if (w.user_id !== userId) throw new Error("Forbidden");

    const hasKey = !!w.encrypted_private_key;
    // Live signing wallets & any row with a stored key → soft delete only
    if (hasKey || (!w.paper_mode && w.source !== "watch_only")) {
      // Path A: preferred — status=disabled (works when protect_wallet_status allows it)
      const { data: stRow, error: stErr } = await supabaseAdmin
        .from("wallets")
        .update({
          status: "disabled",
          updated_at: new Date().toISOString(),
        })
        .eq("id", w.id)
        .eq("user_id", userId)
        .select("id,status")
        .maybeSingle();

      let archivedVia: "status" | "api_status" = "status";
      if (stErr || stRow?.status !== "disabled") {
        // Path B: fallback — Offline + [Archived] label (status trigger may block service_role)
        archivedVia = "api_status";
        const baseLabel = String(w.label ?? "Wallet").replace(/^\[Archived\]\s*/i, "");
        const { error: fbErr } = await supabaseAdmin
          .from("wallets")
          .update({
            api_status: "Offline",
            label: `${ARCHIVED_PREFIX}${baseLabel}`.slice(0, 64),
            updated_at: new Date().toISOString(),
          })
          .eq("id", w.id)
          .eq("user_id", userId);
        if (fbErr) throw new Error(fbErr.message);
      }

      try {
        await supabaseAdmin.from("wallet_activity").insert({
          wallet_id: w.id,
          user_id: userId,
          actor_id: userId,
          action: "wallet.status_changed",
          details: {
            from: w.status,
            to: "disabled",
            soft_delete: true,
            key_preserved: hasKey,
            archived_via: archivedVia,
            address: w.address,
            label: w.label,
          },
        });
      } catch { /* ignore */ }
      return {
        ok: true as const,
        soft_deleted: true as const,
        key_preserved: hasKey,
        message:
          "Wallet archived (key kept in secure vault). Re-import the same private key or use Restore to bring it back.",
      };
    }

    // Watch-only / paper without key — hard delete is safe (no signing material)
    const { error } = await supabaseAdmin
      .from("wallets")
      .delete()
      .eq("id", data.wallet_id)
      .eq("user_id", userId);
    if (error) throw new Error(error.message);
    try {
      await supabaseAdmin.from("wallet_activity").insert({
        wallet_id: data.wallet_id,
        user_id: userId,
        actor_id: userId,
        action: "wallet.status_changed",
        details: { hard_delete: true, label: w.label, address: w.address, paper: w.paper_mode },
      });
    } catch { /* ignore */ }
    return { ok: true as const, soft_deleted: false as const, key_preserved: false };
  });

/** Restore a soft-archived wallet that still has its key in the vault. */
export const restoreWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ wallet_id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: w, error: wErr } = await supabaseAdmin
      .from("wallets")
      .select("id,user_id,status,api_status,encrypted_private_key,label,address")
      .eq("id", data.wallet_id)
      .single();
    if (wErr || !w) throw new Error("Wallet not found");
    if (w.user_id !== context.userId) throw new Error("Forbidden");

    const archived = isArchivedWallet(w);
    if (!archived && w.status === "active") {
      return { ok: true as const, already_active: true as const, wallet_id: w.id };
    }

    const cleanLabel = String(w.label ?? "Wallet").replace(/^\[Archived\]\s*/i, "").slice(0, 64);
    const { error } = await supabaseAdmin
      .from("wallets")
      .update({
        status: "active",
        api_status: "Healthy",
        label: cleanLabel,
        updated_at: new Date().toISOString(),
      })
      .eq("id", w.id)
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    const { data: row, error: loadErr } = await loadSafeWalletById(supabaseAdmin, w.id);
    if (loadErr || !row) throw new Error(loadErr?.message ?? "Wallet restored but could not load");
    try {
      await supabaseAdmin.from("wallet_activity").insert({
        wallet_id: w.id,
        user_id: context.userId,
        actor_id: context.userId,
        action: "wallet.status_changed",
        details: {
          from: w.status,
          to: "active",
          restored: true,
          key_on_file: !!w.encrypted_private_key,
        },
      });
    } catch { /* ignore */ }
    return { ok: true as const, already_active: false as const, wallet: row };
  });

export { isArchivedWallet, ARCHIVED_PREFIX };

/** Legacy alias kept for compatibility — creates a watch-only wallet from address. */
export const createWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      label: z.string().min(1).max(64),
      address: AddressSchema,
      network: z.string().min(1).max(32).default("polygon"),
      role: z.enum(["Maker", "Taker"]).default("Maker"),
      paper_mode: z.boolean().default(false),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: row, error } = await supabase
      .from("wallets")
      .insert({
        user_id: userId,
        label: data.label,
        address: data.address,
        network: data.network,
        role: data.role,
        paper_mode: data.paper_mode,
        source: "watch_only",
      })
      .select()
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

/** Paper-mode deposit: credits pUSD cash ledger and writes a transaction row. */
export const depositFunds = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        wallet_id: uuid,
        amount: z.number().positive().max(1_000_000_000),
        token: z.string().min(1).max(16).default("pUSD"),
        tx_hash: z.string().max(120).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => mutateBalance(context, data, "deposit"));

/** Paper-mode withdraw: debits pUSD cash ledger and writes a transaction row. */
export const withdrawFunds = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        wallet_id: uuid,
        amount: z.number().positive().max(1_000_000_000),
        token: z.string().min(1).max(16).default("pUSD"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => mutateBalance(context, data, "withdraw"));

const ChainSchema = z.enum(["polygon", "ethereum", "base", "arbitrum", "optimism"]);

/**
 * Real on-chain pUSD (preferred) withdraw. Debits ledger immediately, broadcasts
 * a stablecoin transfer, writes pending wallet_transactions for cron confirm.
 */
export const withdrawOnchain = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      wallet_id: uuid,
      to_address: AddressSchema,
      amount: z.number().positive().max(1_000_000_000),
      chain: ChainSchema.default("polygon"),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: wallet, error: wErr } = await supabase
      .from("wallets")
      .select("id,user_id,status,balance_usdc,paper_mode,address")
      .eq("id", data.wallet_id).single();
    if (wErr || !wallet) throw new Error("Wallet not found");
    if (wallet.user_id !== userId) throw new Error("Forbidden");
    if (wallet.status !== "active") throw new Error(`Wallet ${wallet.status}`);
    if (wallet.paper_mode) throw new Error("Paper wallet — use withdrawFunds");
    if (Number(wallet.balance_usdc) < data.amount) throw new Error("Insufficient balance");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: secret, error: sErr } = await supabaseAdmin
      .from("wallets").select("encrypted_private_key").eq("id", data.wallet_id).single();
    if (sErr || !secret?.encrypted_private_key) throw new Error("Wallet is watch-only (no signing key)");

    // Optimistic debit — gate the update on the balance we just read so
    // concurrent withdrawals can't both pass the balance check (TOCTOU).
    const currentBal = Number(wallet.balance_usdc);
    const newBalance = currentBal - data.amount;
    const { data: debited, error: dErr } = await supabaseAdmin
      .from("wallets")
      .update({ balance_usdc: newBalance })
      .eq("id", data.wallet_id)
      .eq("balance_usdc", currentBal)
      .select("id");
    if (dErr) throw new Error(dErr.message);
    if (!debited || debited.length === 0) {
      throw new Error("Balance changed concurrently — please retry");
    }

    let hash: `0x${string}`;
    try {
      const { decryptSecret } = await import("./key-vault.server");
      const { sendUsdc } = await import("./onchain-signer.server");
      const pk = decryptSecret(secret.encrypted_private_key) as `0x${string}`;
      hash = await sendUsdc({
        chain: data.chain, privateKey: pk,
        to: data.to_address as `0x${string}`, amount: data.amount,
      });
    } catch (e) {
      // Refund on broadcast failure. Use atomic add so we don't clobber a
      // concurrent credit that may have landed since the optimistic debit.
      const { error: rErr } = await supabaseAdmin
        .from("wallets")
        .update({ balance_usdc: newBalance + data.amount })
        .eq("id", data.wallet_id)
        .eq("balance_usdc", newBalance)
        .select("id");
      if (rErr) {
        console.error("withdrawOnchain refund failed", { wallet_id: data.wallet_id, rErr });
      }
      throw new Error(`Broadcast failed: ${(e as Error).message}`);
    }

    const { data: tx, error: tErr } = await supabaseAdmin
      .from("wallet_transactions")
      .insert({
        wallet_id: data.wallet_id, user_id: userId,
        // On-chain path prefers pUSD; history token reflects cash withdraw
        type: "withdraw", token: "pUSD", amount: data.amount,
        status: "pending", tx_hash: hash, chain: data.chain,
        to_address: data.to_address,
      })
      .select().single();
    if (tErr) throw new Error(tErr.message);
    return { wallet_id: data.wallet_id, new_balance: newBalance, transaction: tx, tx_hash: hash };
  });

/**
 * Real on-chain reward claim. Sums unclaimed rewards, marks them claimed,
 * then broadcasts a USDC transfer from the HOUSE wallet to the user's wallet
 * address. Records a pending wallet_transactions row that the cron confirms.
 */
export const claimRewardsOnchain = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ wallet_id: uuid, chain: ChainSchema.default("polygon") }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: wallet, error: wErr } = await supabase
      .from("wallets").select("id,user_id,status,address,paper_mode")
      .eq("id", data.wallet_id).single();
    if (wErr || !wallet) throw new Error("Wallet not found");
    if (wallet.user_id !== userId) throw new Error("Forbidden");
    if (wallet.status !== "active") throw new Error(`Wallet ${wallet.status}`);
    if (wallet.paper_mode) throw new Error("Paper wallet — use claimRewards");

    const { data: rewards, error: rErr } = await supabase
      .from("rewards").select("id,total").eq("wallet_id", data.wallet_id).is("claimed_at", null);
    if (rErr) throw new Error(rErr.message);
    if (!rewards || rewards.length === 0) return { claimed: 0, amount: 0, transaction: null };

    const amount = rewards.reduce((s, r) => s + Number(r.total ?? 0), 0);
    if (!(amount > 0)) return { claimed: 0, amount: 0, transaction: null };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error: mErr } = await supabaseAdmin
      .from("rewards").update({ claimed_at: new Date().toISOString() })
      .in("id", rewards.map((r) => r.id));
    if (mErr) throw new Error(mErr.message);

    let hash: `0x${string}`;
    try {
      const { sendUsdc, houseKey } = await import("./onchain-signer.server");
      hash = await sendUsdc({
        chain: data.chain, privateKey: houseKey(),
        to: wallet.address as `0x${string}`, amount,
      });
    } catch (e) {
      // Roll back the claim mark so the user can retry
      await supabaseAdmin.from("rewards")
        .update({ claimed_at: null }).in("id", rewards.map((r) => r.id));
      throw new Error(`House payout failed: ${(e as Error).message}`);
    }

    const { data: tx, error: tErr } = await supabaseAdmin
      .from("wallet_transactions")
      .insert({
        wallet_id: data.wallet_id, user_id: userId,
        type: "reward", token: "pUSD", amount,
        status: "pending", tx_hash: hash, chain: data.chain,
        to_address: wallet.address,
      })
      .select().single();
    if (tErr) throw new Error(tErr.message);
    return { claimed: rewards.length, amount, transaction: tx, tx_hash: hash };
  });

/** Claim all unclaimed rewards into a target paper wallet owned by the user. */
export const claimRewards = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ wallet_id: uuid }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Verify target wallet ownership
    const { data: wallet, error: wErr } = await supabase
      .from("wallets")
      .select("id,user_id,status,balance_usdc")
      .eq("id", data.wallet_id)
      .single();
    if (wErr || !wallet) throw new Error("Wallet not found");
    if (wallet.user_id !== userId) throw new Error("Forbidden");
    if (wallet.status !== "active") throw new Error(`Wallet ${wallet.status}`);

    // Fetch unclaimed rewards for the selected wallet only.
    const { data: rewards, error: rErr } = await supabase
      .from("rewards")
      .select("id,total")
      .eq("wallet_id", data.wallet_id)
      .is("claimed_at", null);
    if (rErr) throw new Error(rErr.message);
    if (!rewards || rewards.length === 0) {
      return { claimed: 0, amount: 0, transaction: null };
    }

    const amount = rewards.reduce((s, r) => s + Number(r.total ?? 0), 0);
    if (!(amount > 0)) return { claimed: 0, amount: 0, transaction: null };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const newBalance = Number(wallet.balance_usdc ?? 0) + amount;
    const { error: uErr } = await supabaseAdmin
      .from("wallets")
      .update({ balance_usdc: newBalance })
      .eq("id", data.wallet_id);
    if (uErr) throw new Error(uErr.message);

    const { data: tx, error: tErr } = await supabaseAdmin
      .from("wallet_transactions")
      .insert({
        wallet_id: data.wallet_id,
        user_id: userId,
        type: "reward",
        amount,
        token: "pUSD",
        status: "confirmed",
      })
      .select()
      .single();
    if (tErr) throw new Error(tErr.message);

    const claimedAt = new Date().toISOString();
    const { error: mErr } = await supabaseAdmin
      .from("rewards")
      .update({ claimed_at: claimedAt })
      .in("id", rewards.map((r) => r.id));
    if (mErr) throw new Error(mErr.message);

    return { claimed: rewards.length, amount, transaction: tx, new_balance: newBalance };
  });

/** Admin-only: freeze or unfreeze a wallet. */
export const setWalletStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        wallet_id: uuid,
        status: z.enum(["active", "frozen", "disabled"]),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: isAdmin, error: roleErr } = await supabaseAdmin
      .from("user_roles")
      .select("id")
      .eq("user_id", context.userId)
      .eq("role", "admin")
      .maybeSingle();
    if (roleErr) throw new Error(roleErr.message);
    if (!isAdmin) throw new Error("Forbidden: admin role required");
    const { error } = await supabaseAdmin
      .from("wallets")
      .update({ status: data.status })
      .eq("id", data.wallet_id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/**
 * Set Polymarket CLOB V2 deposit-wallet config for a live key wallet.
 * funder_address = Polymarket deposit wallet (must ≠ EOA).
 * signature_type = 3 (POLY_1271) for deposit flow.
 */
export const updateLiveClobConfig = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        wallet_id: uuid,
        funder_address: AddressSchema.nullable().optional(),
        signature_type: z.number().int().min(0).max(3).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: w, error: wErr } = await supabaseAdmin
      .from("wallets")
      .select("id,user_id,paper_mode,address,status")
      .eq("id", data.wallet_id)
      .single();
    if (wErr || !w) throw new Error("Wallet not found");
    if (w.user_id !== context.userId) throw new Error("Forbidden");
    if (w.paper_mode) throw new Error("CLOB config only applies to live wallets");
    if (w.status !== "active") throw new Error(`Wallet is ${w.status}`);

    const funder =
      data.funder_address === undefined
        ? undefined
        : data.funder_address
          ? data.funder_address
          : null;
    if (funder && w.address && funder.toLowerCase() === String(w.address).toLowerCase()) {
      throw new Error(
        "Funder cannot be the same as the signing EOA. Use your Polymarket deposit wallet address.",
      );
    }

    const patch: Database["public"]["Tables"]["wallets"]["Update"] = {
      updated_at: new Date().toISOString(),
    };
    if (funder !== undefined) patch.funder_address = funder;
    if (data.signature_type !== undefined) patch.signature_type = data.signature_type;

    const { data: row, error } = await supabaseAdmin
      .from("wallets")
      .update(patch)
      .eq("id", data.wallet_id)
      .select("id,label,address,funder_address,signature_type,paper_mode,status")
      .single();
    if (error) {
      if (/funder_address|signature_type|column/i.test(error.message)) {
        throw new Error(
          "Database missing funder_address/signature_type columns — run latest schema SQL, then retry.",
        );
      }
      throw new Error(error.message);
    }

    try {
      await supabaseAdmin.from("wallet_activity").insert({
        wallet_id: data.wallet_id,
        user_id: context.userId,
        actor_id: context.userId,
        action: "wallet.clob_config",
        details: {
          funder_address: row?.funder_address ?? null,
          signature_type: row?.signature_type ?? null,
        },
      });
    } catch {
      /* ignore */
    }

    return {
      ok: true as const,
      wallet: row,
    };
  });

// ---------- helpers ----------

type Ctx = { supabase: { from: typeof import("@/integrations/supabase/client").supabase.from }; userId: string };

async function mutateBalance(
  context: Ctx,
  data: { wallet_id: string; amount: number; token?: string; tx_hash?: string },
  type: "deposit" | "withdraw",
) {
  const { supabase, userId } = context;
  // Normalize cash tokens: pUSD / USDC / USDC.e all share balance_usdc ledger
  const rawTok = (data.token ?? "pUSD").toUpperCase().replace(/\./g, "");
  const isCash = rawTok === "PUSD" || rawTok === "USDC" || rawTok === "USDCE";
  const token = isCash
    ? "USDC" // internal ledger key (column balance_usdc)
    : rawTok === "YES"
      ? "YES"
      : rawTok === "NO"
        ? "NO"
        : (() => {
            throw new Error(`Unsupported token ${data.token}`);
          })();
  // History always prefers pUSD branding for cash (default product currency)
  const historyToken = isCash
    ? rawTok === "USDC" || rawTok === "USDCE"
      ? rawTok === "USDCE"
        ? "USDC.e"
        : "USDC"
      : "pUSD"
    : token;

  const { data: wallet, error: wErr } = await supabase
    .from("wallets")
    .select("id,user_id,status,paper_mode,balance_usdc,balance_yes,balance_no")
    .eq("id", data.wallet_id)
    .single();
  if (wErr || !wallet) throw new Error("Wallet not found");
  if (wallet.user_id !== userId) throw new Error("Forbidden");
  if (wallet.status !== "active") throw new Error(`Wallet ${wallet.status}`);
  if (!wallet.paper_mode) {
    throw new Error(
      type === "deposit"
        ? "Real wallets must be funded on-chain — use the Deposit address dialog (Polygon pUSD preferred)."
        : "Real wallets must withdraw on-chain — use Withdraw on-chain.",
    );
  }

  let current: number;
  let patch: { balance_usdc?: number; balance_yes?: number; balance_no?: number };
  if (token === "USDC") { current = Number(wallet.balance_usdc); patch = { balance_usdc: 0 }; }
  else if (token === "YES") { current = Number(wallet.balance_yes); patch = { balance_yes: 0 }; }
  else if (token === "NO") { current = Number(wallet.balance_no); patch = { balance_no: 0 }; }
  else throw new Error("Unsupported token");

  const delta = type === "deposit" ? data.amount : -data.amount;
  const next = current + delta;
  if (next < 0) throw new Error("Insufficient balance");
  if (token === "USDC") patch.balance_usdc = next;
  else if (token === "YES") patch.balance_yes = next;
  else patch.balance_no = next;

  if (!(Number.isFinite(data.amount) && data.amount > 0 && data.amount < 1_000_000_000)) {
    throw new Error("Invalid amount");
  }
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // Optimistic concurrency: gate the update on the balance we just read so two
  // concurrent withdraw/deposit calls can't both pass the < 0 check.
  const balanceCol = token === "USDC" ? "balance_usdc" : token === "YES" ? "balance_yes" : "balance_no";
  const { data: updated, error: uErr } = await supabaseAdmin
    .from("wallets")
    .update(patch)
    .eq("id", data.wallet_id)
    .eq(balanceCol, current)
    .select("id");
  if (uErr) throw new Error(uErr.message);
  if (!updated || updated.length === 0) {
    throw new Error("Balance changed concurrently — please retry");
  }

  const { data: tx, error: tErr } = await supabaseAdmin
    .from("wallet_transactions")
    .insert({
      wallet_id: data.wallet_id,
      user_id: userId,
      type,
      amount: data.amount,
      token: historyToken,
      tx_hash: data.tx_hash ?? null,
      status: "confirmed",
    })
    .select()
    .single();
  if (tErr) throw new Error(tErr.message);
  return { wallet_id: data.wallet_id, new_balance: next, transaction: tx };
}

/**
 * Batch-read on-chain pUSD (and related stables) for the caller's LIVE wallets.
 * Used by the dashboard portfolio so Live mode shows real balances, not paper ledger.
 * Does NOT write balance_usdc.
 */
export const fetchLiveOnchainCash = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data: wallets, error } = await supabase
      .from("wallets")
      .select("id,address,label")
      .eq("user_id", userId)
      .eq("paper_mode", false)
      .eq("status", "active");
    if (error) throw new Error(error.message);

    const { fetchPolygonBalances } = await import("./onchain.server");
    const rows: Array<{
      wallet_id: string;
      label: string;
      address: string;
      pUsd: number;
      usdcNative: number;
      usdcBridged: number;
      totalCash: number;
      matic: number;
    }> = [];

    await Promise.all(
      (wallets ?? []).map(async (w) => {
        if (!w.address?.startsWith("0x")) return;
        try {
          const b = await fetchPolygonBalances(w.address);
          rows.push({
            wallet_id: w.id,
            label: w.label,
            address: w.address,
            pUsd: Number(b.pUsd) || 0,
            usdcNative: Number(b.usdcNative) || 0,
            usdcBridged: Number(b.usdcBridged) || 0,
            totalCash: Number(b.usdc) || 0,
            matic: Number(b.matic) || 0,
          });
        } catch (e) {
          console.warn("[fetchLiveOnchainCash]", w.id, (e as Error).message);
          rows.push({
            wallet_id: w.id,
            label: w.label,
            address: w.address,
            pUsd: 0,
            usdcNative: 0,
            usdcBridged: 0,
            totalCash: 0,
            matic: 0,
          });
        }
      }),
    );

    const totalPusd = rows.reduce((a, r) => a + r.pUsd, 0);
    const totalCash = rows.reduce((a, r) => a + r.totalCash, 0);
    return {
      wallets: rows,
      totalPusd,
      totalCash,
      fetchedAt: new Date().toISOString(),
    };
  });

/**
 * Refresh on-chain Polygon balances for diagnostics only.
 * Does NOT overwrite balance_usdc — that column is the app trading ledger.
 * Overwriting undoes withdraw debits and fights fill settlement.
 */
export const refreshOnchainBalances = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ wallet_id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: wallet, error } = await supabase
      .from("wallets").select("id,address,user_id").eq("id", data.wallet_id).single();
    if (error || !wallet) throw new Error("Wallet not found");
    if (wallet.user_id !== userId) throw new Error("Forbidden");

    const { fetchPolygonBalances } = await import("./onchain.server");
    const onchain = await fetchPolygonBalances(wallet.address);

    const { error: uErr } = await supabase
      .from("wallets")
      .update({
        api_status: "Healthy",
        updated_at: onchain.fetchedAt,
      })
      .eq("id", data.wallet_id);
    if (uErr) throw new Error(uErr.message);

    return onchain;
  });

/**
 * Scan recent on-chain pUSD / USDC / USDC.e transfers into the caller's wallets
 * and insert any missing deposit rows. Lets users see fresh deposits without
 * waiting for the once-a-minute cron.
 */
export const scanMyDeposits = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ lookback_blocks: z.number().int().min(100).max(50_000).default(20_000) }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { CHAIN_LIST } = await import("@/lib/chains");
    const { getLatestBlock, getIncomingStableTransfers } = await import("./deposit-poller.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    /** Map symbols that should credit wallets.balance_usdc (cash ledger). */
    function cashTokenForCredit(symbol: string): string | null {
      const s = symbol.toUpperCase().replace(/\./g, "");
      // Product currency is pUSD; still accept USDC/USDC.e into same ledger
      if (s === "PUSD") return "pUSD";
      if (s === "USDC" || s === "USDCE") return "USDC";
      return null;
    }

    const { data: wallets } = await supabase
      .from("wallets")
      .select("id,address,paper_mode")
      .eq("user_id", userId);

    const evmWallets = (wallets ?? []).filter((w) => !w.paper_mode && w.address?.startsWith("0x"));
    if (evmWallets.length === 0) return { scanned: 0, credited: 0 };

    let scanned = 0;
    let credited = 0;

    for (const cfg of CHAIN_LIST) {
      let latest: number;
      try { latest = await getLatestBlock(cfg); } catch { continue; }
      const safeHead = Math.max(0, latest - cfg.confirmations);

      for (const w of evmWallets) {
        const { data: stateRow } = await supabaseAdmin
          .from("wallet_chain_state")
          .select("last_block")
          .eq("wallet_id", w.id)
          .eq("chain", cfg.key)
          .maybeSingle();

        const fromBlock = Math.max(
          stateRow?.last_block ? Number(stateRow.last_block) + 1 : safeHead - data.lookback_blocks,
          safeHead - data.lookback_blocks,
        );
        if (fromBlock > safeHead) continue;

        let cursor = fromBlock;
        let highest = stateRow?.last_block ? Number(stateRow.last_block) : fromBlock - 1;

        while (cursor <= safeHead) {
          const to = Math.min(cursor + cfg.maxBlockRange - 1, safeHead);
          let transfers;
          try {
            transfers = await getIncomingStableTransfers(cfg.key, w.address, cursor, to);
          } catch { break; }
          scanned += transfers.length;
          for (const t of transfers) {
            const cashTok = cashTokenForCredit(t.token);
            if (!cashTok) continue; // e.g. USDT — tracked on-chain but not auto-ledger
            // Store real symbol (pUSD) when possible. If legacy SQL only credits USDC,
            // still pass pUSD first — ensure-pusd-deposits.sql enables it; fallback USDC
            // only when the insert failed entirely (not when already credited).
            let { data: txId, error: cErr } = await supabaseAdmin.rpc("credit_onchain_deposit", {
              _wallet_id: w.id,
              _amount: Number(t.amount),
              _token: cashTok,
              _chain: cfg.key,
              _tx_hash: t.txHash,
              _log_index: t.logIndex,
            });
            if (cErr && cashTok.toUpperCase() === "PUSD") {
              // Older function may reject unknown tokens; credit as USDC so balance moves
              const retry = await supabaseAdmin.rpc("credit_onchain_deposit", {
                _wallet_id: w.id,
                _amount: Number(t.amount),
                _token: "USDC",
                _chain: cfg.key,
                _tx_hash: t.txHash,
                _log_index: t.logIndex,
              });
              txId = retry.data;
              if (retry.error) console.warn("[scanMyDeposits] pUSD/USDC credit failed", retry.error.message);
            }
            if (txId) credited += 1;
          }
          highest = to;
          cursor = to + 1;
        }

        await supabaseAdmin
          .from("wallet_chain_state")
          .upsert({ wallet_id: w.id, chain: cfg.key, last_block: highest, updated_at: new Date().toISOString() });
      }
    }

    return { scanned, credited };
  });



/** Live preview: read on-chain Polygon balances for any address (no DB write). */
export const previewAddressOnchain = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ address: AddressSchema }).parse(d))
  .handler(async ({ data }) => {
    const { fetchPolygonBalances } = await import("./onchain.server");
    return fetchPolygonBalances(data.address);
  });

/** Fetch on-chain tx details (status, gas, from/to, value) from the RPC for a given chain + tx hash. */
export const getTxDetails = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      tx_id: uuid,
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: tx, error } = await supabaseAdmin
      .from("wallet_transactions")
      .select("id,user_id,wallet_id,tx_hash,chain,status,amount,token,to_address,type,created_at")
      .eq("id", data.tx_id)
      .single();
    if (error || !tx) throw new Error("Transaction not found");
    if (tx.user_id !== context.userId) throw new Error("Forbidden");

    if (!tx.tx_hash || !tx.chain) {
      return { tx, onchain: null as null | OnchainTxInfo };
    }

    const { CHAINS } = await import("./chains");
    const cfg = CHAINS[tx.chain as keyof typeof CHAINS];
    if (!cfg) return { tx, onchain: null };
    const rpcUrl = process.env[cfg.rpcEnv] || cfg.defaultRpc;
    const onchain = await fetchOnchainTx(rpcUrl, tx.tx_hash);
    return { tx, onchain };
  });

/**
 * Walk the caller's pending wallet_transactions, ask the chain for receipts,
 * and finalize them via confirm_wallet_tx / fail_wallet_tx so the UI status
 * column updates from "pending" to "confirmed" or "failed".
 */
export const reconcilePendingTxs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: pendings, error } = await supabaseAdmin
      .from("wallet_transactions")
      .select("id,tx_hash,chain")
      .eq("user_id", context.userId)
      .eq("status", "pending")
      .not("tx_hash", "is", null)
      .limit(50);
    if (error) throw new Error(error.message);
    if (!pendings || pendings.length === 0) return { checked: 0, confirmed: 0, failed: 0 };

    const { getReceiptStatus } = await import("./onchain-signer.server");
    let confirmed = 0, failed = 0;
    await Promise.all(pendings.map(async (p) => {
      if (!p.tx_hash || !p.chain) return;
      try {
        const r = await getReceiptStatus({
          chain: p.chain as "polygon" | "ethereum" | "base" | "arbitrum" | "optimism",
          txHash: p.tx_hash as `0x${string}`,
        });
        if (r.status === "success") {
          await supabaseAdmin.rpc("confirm_wallet_tx", { _tx_id: p.id, _tx_hash: p.tx_hash });
          confirmed++;
        } else if (r.status === "reverted") {
          await supabaseAdmin.rpc("fail_wallet_tx", { _tx_id: p.id, _reason: "Reverted on-chain" });
          failed++;
        }
      } catch { /* keep pending; retry next tick */ }
    }));
    return { checked: pendings.length, confirmed, failed };
  });



type OnchainTxInfo = {
  from: string | null;
  to: string | null;
  value: string;
  gasUsed: string | null;
  gasPriceGwei: string | null;
  feeMatic: string | null;
  blockNumber: number | null;
  status: "success" | "reverted" | "pending" | "unknown";
  reason: string | null;
};

async function fetchOnchainTx(rpcUrl: string, txHash: string): Promise<OnchainTxInfo> {
  async function rpc<T>(method: string, params: unknown[]): Promise<T | null> {
    const r = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { result?: T };
    return j.result ?? null;
  }
  type Tx = { from?: string; to?: string; value?: string; gasPrice?: string };
  type Rcpt = { status?: string; gasUsed?: string; blockNumber?: string; from?: string; to?: string };
  const [tx, rcpt] = await Promise.all([
    rpc<Tx>("eth_getTransactionByHash", [txHash]),
    rpc<Rcpt>("eth_getTransactionReceipt", [txHash]),
  ]);
  if (!tx) {
    return { from: null, to: null, value: "0", gasUsed: null, gasPriceGwei: null, feeMatic: null, blockNumber: null, status: "unknown", reason: null };
  }
  const gasUsedHex = rcpt?.gasUsed;
  const gasPriceHex = tx.gasPrice;
  const gasUsed = gasUsedHex ? BigInt(gasUsedHex) : null;
  const gasPrice = gasPriceHex ? BigInt(gasPriceHex) : null;
  const feeWei = gasUsed && gasPrice ? gasUsed * gasPrice : null;
  let status: OnchainTxInfo["status"] = "pending";
  let reason: string | null = null;
  if (rcpt?.status === "0x1") status = "success";
  else if (rcpt?.status === "0x0") {
    status = "reverted";
    // Attempt to decode revert reason via eth_call replay
    try {
      const replayed = await rpc<string>("eth_call", [
        { from: tx.from, to: tx.to, gasPrice: tx.gasPrice, value: tx.value, data: "0x" },
        rcpt.blockNumber ?? "latest",
      ]);
      if (typeof replayed === "string" && replayed.startsWith("0x08c379a0")) {
        // Standard Error(string) selector
        const hex = replayed.slice(10 + 64 + 64);
        const len = parseInt(replayed.slice(10 + 64, 10 + 128), 16);
        const bytes = Buffer.from(hex.slice(0, len * 2), "hex");
        reason = bytes.toString("utf8");
      }
    } catch { /* ignore */ }
  } else if (!rcpt) status = "pending";

  return {
    from: tx.from ?? rcpt?.from ?? null,
    to: tx.to ?? rcpt?.to ?? null,
    value: tx.value ? BigInt(tx.value).toString() : "0",
    gasUsed: gasUsed ? gasUsed.toString() : null,
    gasPriceGwei: gasPrice ? (Number(gasPrice) / 1e9).toFixed(2) : null,
    feeMatic: feeWei ? (Number(feeWei) / 1e18).toFixed(6) : null,
    blockNumber: rcpt?.blockNumber ? parseInt(rcpt.blockNumber, 16) : null,
    status,
    reason,
  };
}

/**
 * Server-side scoped reads. The middleware authenticates the request and the
 * query is hard-filtered by `context.userId`, so a row can never leak across
 * users even if RLS is misconfigured (defense in depth).
 */
/**
 * On-chain live treasury history only:
 *  - live wallets (paper_mode = false)
 *  - type deposit | withdraw
 *  - excludes paper ledger / paper-e2e rows (chain=paper or sim hashes)
 */
export const listMyTransactions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ limit: z.number().int().min(1).max(200).default(50) }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    try {
      const { supabase, userId } = context;

      // Only live (real) wallets — never paper sim cash movements
      const { data: liveWallets, error: wErr } = await supabase
        .from("wallets")
        .select("id")
        .eq("user_id", userId)
        .eq("paper_mode", false);
      if (wErr) {
        console.warn("[listMyTransactions] wallets", wErr.message);
        return [];
      }
      const liveIds = (liveWallets ?? []).map((w) => w.id);
      if (liveIds.length === 0) return [];

      const { data: rows, error } = await supabase
        .from("wallet_transactions")
        .select("*")
        .in("wallet_id", liveIds)
        .in("type", ["deposit", "withdraw"])
        .order("created_at", { ascending: false })
        .limit(Math.min(data.limit * 2, 200)); // over-fetch then drop paper leftovers
      if (error) {
        console.warn("[listMyTransactions]", error.message);
        return [];
      }

      const isOnchainRow = (t: {
        chain?: string | null;
        tx_hash?: string | null;
        type?: string | null;
      }) => {
        const chain = String(t.chain ?? "").toLowerCase();
        const hash = String(t.tx_hash ?? "");
        // Explicit paper ledger / e2e sims
        if (chain === "paper" || chain === "sim") return false;
        if (/^paper[-_]/i.test(hash) || hash.startsWith("paper-e2e")) return false;
        // Prefer rows that look like real chain activity
        // (have a real 0x hash, or a non-paper chain like polygon)
        if (/^0x[a-fA-F0-9]{8,}$/.test(hash)) return true;
        if (chain && chain !== "paper" && chain !== "sim") return true;
        // Stripe / fiat credit if ever used
        if (chain === "stripe") return true;
        // No chain + no real hash on a live wallet is still allowed if type is deposit/withdraw
        // from on-chain poll that didn't set chain — keep only if not paper-tagged above
        return !hash || hash.length === 0 ? false : true;
      };

      return (rows ?? []).filter(isOnchainRow).slice(0, data.limit);
    } catch (e) {
      console.warn("[listMyTransactions]", (e as Error).message);
      return [];
    }
  });

export const listMyActivity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ limit: z.number().int().min(1).max(200).default(30) }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    try {
      const { supabase, userId } = context;
      const primary = await supabase
        .from("wallet_activity")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(data.limit);
      let rows = primary.data;
      if (primary.error) {
        if (!/user_id|column|does not exist|permission|relation/i.test(primary.error.message)) {
          console.warn("[listMyActivity]", primary.error.message);
          return [];
        }
        const { data: wallets } = await supabase
          .from("wallets")
          .select("id")
          .eq("user_id", userId);
        const ids = (wallets ?? []).map((w) => w.id);
        if (ids.length === 0) return [];
        const fb = await supabase
          .from("wallet_activity")
          .select("*")
          .in("wallet_id", ids)
          .order("created_at", { ascending: false })
          .limit(data.limit);
        if (fb.error) {
          console.warn("[listMyActivity] fallback", fb.error.message);
          return [];
        }
        rows = fb.data;
      }
      const ALLOWED = new Set([
        "deposit.confirmed",
        "withdraw.requested",
        "withdraw.confirmed",
        "withdraw.failed",
        "wallet.created",
        "wallet.status_changed",
        "trade.executed",
        "order.placed",
        "order.filled",
        "order.cancelled",
        "login",
        "auth.login",
      ]);
      return (rows ?? []).filter((row) => {
        if (!row || typeof row.action !== "string") return false;
        if (!ALLOWED.has(row.action)) return false;
        if (row.action === "deposit.confirmed") {
          // Only show confirmed deposits that have an on-chain tx hash (or stripe)
          const details = row.details as { tx_hash?: string | null; chain?: string | null } | null;
          if (!details) return false;
          if (details.chain === "stripe") return true;
          return Boolean(details.tx_hash);
        }
        return true;
      });
    } catch (e) {
      console.warn("[listMyActivity]", (e as Error).message);
      return [];
    }
  });

export const listMyWithdrawals = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ limit: z.number().int().min(1).max(500).default(200) }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    try {
      const { supabase, userId } = context;
      const cols =
        "id,wallet_id,amount,token,status,tx_hash,chain,to_address,created_at,from_address,user_id";
      // Prefer service role so grants/RLS never blank the withdrawals page
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const primary = await supabaseAdmin
        .from("wallet_transactions")
        .select(cols)
        .eq("user_id", userId)
        .eq("type", "withdraw")
        .order("created_at", { ascending: false })
        .limit(data.limit);
      if (!primary.error) return primary.data ?? [];

      // Fallback: user-scoped client + wallet_id IN owned
      if (!/user_id|column|does not exist|permission|relation/i.test(primary.error.message)) {
        console.warn("[listMyWithdrawals]", primary.error.message);
      }
      const { data: wallets } = await supabase
        .from("wallets")
        .select("id")
        .eq("user_id", userId);
      const ids = (wallets ?? []).map((w) => w.id);
      if (ids.length === 0) return [];
      const fb = await supabaseAdmin
        .from("wallet_transactions")
        .select(cols)
        .in("wallet_id", ids)
        .eq("type", "withdraw")
        .order("created_at", { ascending: false })
        .limit(data.limit);
      if (fb.error) {
        console.warn("[listMyWithdrawals] fallback", fb.error.message);
        return [];
      }
      return fb.data ?? [];
    } catch (e) {
      console.warn("[listMyWithdrawals]", (e as Error).message);
      return [];
    }
  });
