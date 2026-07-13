// Copy trading — follow wallets, watch their Polymarket fills, copy into your queue.
// Execution: in-app (placeTrade) OR external worker via /api/public/copy-queue/*.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";

type CopyTargetRow = Database["public"]["Tables"]["copy_targets"]["Row"];

const AddrSchema = z
  .string()
  .min(10)
  .max(64)
  .transform((s) => s.trim())
  .refine((s) => /^0x[a-fA-F0-9]{40}$/.test(s), "Must be a 0x… EVM address (42 chars)");

function normalizeAddr(a: string) {
  return a.trim().toLowerCase();
}

export const listCopyTargets = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("copy_targets")
      .select("*")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const addCopyTarget = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        address: AddrSchema,
        label: z.string().max(60).optional(),
        maxNotional: z.number().positive().max(10_000).optional(),
        sizeScale: z.number().positive().max(10).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const address = normalizeAddr(data.address);
    const { data: existing } = await context.supabase
      .from("copy_targets")
      .select("id")
      .eq("user_id", context.userId)
      .eq("address", address)
      .maybeSingle();
    if (existing) throw new Error("This wallet is already on your list.");

    const maxNotional = data.maxNotional ?? 25;
    const sizeScale = data.sizeScale ?? 1;

    // Prefer full insert (optional columns may exist on newer schemas)
    let row: CopyTargetRow | null = null;
    let error: { message: string } | null = null;
    {
      const full = await context.supabase
        .from("copy_targets")
        .insert({
          user_id: context.userId,
          address,
          label: data.label?.trim() || null,
          enabled: true,
          max_notional: maxNotional,
          size_scale: sizeScale,
          source_address: address,
        } as any)
        .select("*")
        .single();
      if (full.error && /column|max_notional|size_scale|source_address/i.test(full.error.message)) {
        const basic = await context.supabase
          .from("copy_targets")
          .insert({
            user_id: context.userId,
            address,
            label: data.label?.trim() || null,
            enabled: true,
          })
          .select("*")
          .single();
        row = basic.data as any;
        error = basic.error;
      } else {
        row = full.data as any;
        error = full.error;
      }
    }
    if (error) {
      if (/duplicate key/i.test(error.message)) {
        throw new Error("This wallet is already on your list.");
      }
      throw new Error(error.message);
    }
    return { ok: true as const, target: row };
  });

/** Update max notional / scale for an existing target (safe partial). */
export const updateCopyTargetSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        id: z.string().uuid(),
        maxNotional: z.number().positive().max(10_000).optional(),
        sizeScale: z.number().positive().max(10).optional(),
        label: z.string().max(60).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (data.maxNotional != null) patch.max_notional = data.maxNotional;
    if (data.sizeScale != null) patch.size_scale = data.sizeScale;
    if (data.label !== undefined) patch.label = data.label.trim() || null;

    const { error } = await context.supabase
      .from("copy_targets")
      .update(patch as any)
      .eq("id", data.id)
      .eq("user_id", context.userId);
    if (error) {
      // Columns missing → soft success so UI still works
      if (/column|max_notional|size_scale/i.test(error.message)) {
        return { ok: true as const, partial: true as const };
      }
      throw new Error(error.message);
    }
    return { ok: true as const, partial: false as const };
  });
export const toggleCopyTarget = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ id: z.string().uuid(), enabled: z.boolean() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("copy_targets")
      .update({ enabled: data.enabled, updated_at: new Date().toISOString() })
      .eq("id", data.id)
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

export const removeCopyTarget = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("copy_targets")
      .delete()
      .eq("id", data.id)
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

// Live feed from Polymarket data API for one target — not persisted, just shown.
export type FeedEntry = {
  txHash: string;
  ts: string;
  side: "BUY" | "SELL";
  size: number; // shares
  usdcSize: number; // notional $
  price: number | null;
  marketQuestion: string;
  marketSlug: string;
  eventSlug: string | null;
  assetId: string | null;
  conditionId: string | null;
  outcome: string | null;
};

async function fetchActivity(address: string, limit = 25): Promise<FeedEntry[]> {
  const url = new URL("https://data-api.polymarket.com/activity");
  url.searchParams.set("user", address);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("type", "TRADE");
  try {
    const res = await fetch(url.toString(), {
      headers: { accept: "application/json", "user-agent": "polyboot-copy/1.0" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return [];
    const raw = (await res.json()) as any[];
    return (raw ?? [])
      .map((r): FeedEntry => {
        const tsRaw = r.timestamp ?? r.ts ?? 0;
        const tsMs = Number(tsRaw) > 1e12 ? Number(tsRaw) : Number(tsRaw) * 1000;
        return {
          txHash: String(r.transactionHash ?? r.hash ?? r.id ?? ""),
          ts: new Date(tsMs || Date.now()).toISOString(),
          side: String(r.side ?? "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY",
          size: Number(r.size ?? 0),
          usdcSize: Number(r.usdcSize ?? Number(r.size ?? 0) * Number(r.price ?? 0)),
          price: r.price != null ? Number(r.price) : null,
          marketQuestion: String(r.title ?? r.question ?? "Unknown market"),
          marketSlug: String(r.slug ?? r.eventSlug ?? ""),
          eventSlug: r.eventSlug != null ? String(r.eventSlug) : null,
          assetId: r.asset != null ? String(r.asset) : null,
          conditionId: r.conditionId != null ? String(r.conditionId) : null,
          outcome: r.outcome != null ? String(r.outcome) : null,
        };
      })
      .filter((t) => t.txHash);
  } catch {
    return [];
  }
}

export const getCopyFeed = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({ limitPerTarget: z.number().int().min(1).max(50).default(15) })
      .parse(d ?? { limitPerTarget: 15 }),
  )
  .handler(async ({ data, context }) => {
    const { data: targets, error } = await context.supabase
      .from("copy_targets")
      .select("id,address,label,enabled")
      .eq("user_id", context.userId)
      .eq("enabled", true);
    if (error) throw new Error(error.message);
    if (!targets || targets.length === 0) {
      return {
        feed: [] as (FeedEntry & {
          targetId: string;
          address: string;
          label: string | null;
        })[],
        error: null as string | null,
      };
    }

    const results = await Promise.all(
      targets.map(async (t) => {
        const entries = await fetchActivity(t.address, data.limitPerTarget);
        return entries.map((e) => ({
          ...e,
          targetId: t.id,
          address: t.address,
          label: t.label as string | null,
        }));
      }),
    );
    const flat = results.flat().sort((a, b) => b.ts.localeCompare(a.ts));

    const now = new Date().toISOString();
    await context.supabase
      .from("copy_targets")
      .update({ last_polled_at: now })
      .eq("user_id", context.userId)
      .in(
        "id",
        targets.map((t) => t.id),
      );

    return {
      feed: flat,
      error: flat.length === 0 ? "No recent trades from enabled targets (or API empty)." : null,
    };
  });

export const queueCopyTrade = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        targetId: z.string().uuid(),
        sourceAddress: AddrSchema,
        sourceTx: z.string().min(4).max(128),
        side: z.enum(["BUY", "SELL"]),
        size: z.number().positive().max(1_000_000),
        price: z.number().min(0).max(1).nullable().optional(),
        marketQuestion: z.string().max(400).optional(),
        marketSlug: z.string().max(200).optional(),
        assetId: z.string().max(120).nullable().optional(),
        conditionId: z.string().max(120).nullable().optional(),
        outcome: z.string().max(80).nullable().optional(),
        sourceTs: z.string().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Ensure target belongs to user
    const { data: target } = await context.supabase
      .from("copy_targets")
      .select("id")
      .eq("id", data.targetId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (!target) throw new Error("Target not found");

    const payload = {
      conditionId: data.conditionId ?? null,
      outcome: data.outcome ?? null,
    };

    const { data: inserted, error } = await context.supabase
      .from("copy_queue")
      .insert({
        user_id: context.userId,
        target_id: data.targetId,
        source_address: normalizeAddr(data.sourceAddress),
        source_tx: data.sourceTx,
        side: data.side,
        size: data.size,
        price: data.price ?? null,
        market_question: data.marketQuestion ?? null,
        market_slug: data.marketSlug ?? null,
        asset_id: data.assetId ?? null,
        source_ts: data.sourceTs ?? null,
        status: "pending",
        payload,
      })
      .select("id")
      .single();
    if (error) {
      if (/duplicate key/i.test(error.message)) {
        // Return existing id if possible
        const { data: existing } = await context.supabase
          .from("copy_queue")
          .select("id")
          .eq("user_id", context.userId)
          .eq("source_tx", data.sourceTx)
          .eq("side", data.side)
          .maybeSingle();
        return { ok: true as const, duplicate: true, id: existing?.id ?? null };
      }
      throw new Error(error.message);
    }
    return { ok: true as const, duplicate: false, id: inserted.id as string };
  });

/**
 * Queue + place a real CLOB order from a feed row (no external worker required).
 * Uses the user's best funded live wallet (same as manual trade).
 */
export const copyTradeNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        targetId: z.string().uuid(),
        sourceAddress: AddrSchema,
        sourceTx: z.string().min(4).max(128),
        side: z.enum(["BUY", "SELL"]),
        size: z.number().positive().max(1_000_000), // shares
        price: z.number().min(0.001).max(0.999),
        marketQuestion: z.string().max(400).optional(),
        marketSlug: z.string().max(200).optional(),
        assetId: z.string().min(1, "Missing token id for this trade"),
        conditionId: z.string().min(1, "Missing condition id for this trade"),
        outcome: z.string().min(1).optional(),
        sourceTs: z.string().optional(),
        /** Cap notional $ for safety (default $25) */
        maxNotionalUsd: z.number().positive().max(10_000).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // 1) Queue row (idempotent)
    const queueRes = await queueCopyTradeInternal(context, {
      ...data,
      sourceAddress: normalizeAddr(data.sourceAddress),
    });
    const queueId = queueRes.id;
    if (!queueId) throw new Error("Could not create queue item");

    // 2) Size → notional with safety cap
    const price = data.price;
    let shares = data.size;
    let notional = +(shares * price).toFixed(4);
    const cap = data.maxNotionalUsd ?? 25;
    if (notional > cap) {
      shares = +(cap / price).toFixed(4);
      notional = +(shares * price).toFixed(4);
    }
    if (notional < 0.5) {
      await markQueue(supabaseAdmin, queueId, "failed", "Notional too small after cap (< $0.50)");
      throw new Error("Trade size too small after safety cap. Raise size or price.");
    }

    // 3) Resolve market into local UUID (prefer condition_id match)
    const midpoint = +price.toFixed(4);
    let mRow: { id: string } | null = null;
    {
      const { data: byCond } = await supabaseAdmin
        .from("markets")
        .select("id")
        .eq("condition_id", data.conditionId)
        .maybeSingle();
      if (byCond?.id) {
        mRow = byCond;
        await supabaseAdmin
          .from("markets")
          .update({
            clob_token_id_yes: data.assetId,
            midpoint,
            last_synced_at: new Date().toISOString(),
            status: "Active",
          })
          .eq("id", byCond.id);
      } else {
        const slug =
          (data.marketSlug && data.marketSlug.trim()) ||
          `copy-${data.conditionId.replace(/^0x/i, "").slice(0, 40)}`;
        const { data: upserted, error: mErr } = await supabaseAdmin
          .from("markets")
          .upsert(
            {
              slug,
              name: (data.marketQuestion ?? slug).slice(0, 200),
              condition_id: data.conditionId,
              clob_token_id_yes: data.assetId,
              clob_token_id_no: data.assetId,
              neg_risk: false,
              midpoint,
              spread: 0.01,
              status: "Active" as const,
              strategy: "Delta Neutral" as const,
              last_synced_at: new Date().toISOString(),
            },
            { onConflict: "slug" },
          )
          .select("id")
          .single();
        if (mErr || !upserted) {
          await markQueue(supabaseAdmin, queueId, "failed", mErr?.message ?? "ensure market failed");
          throw new Error(mErr?.message ?? "Could not resolve market");
        }
        mRow = upserted;
      }
    }
    if (!mRow) {
      await markQueue(supabaseAdmin, queueId, "failed", "ensure market failed");
      throw new Error("Could not resolve market");
    }

    // 4) Place real order via placeTrade handler logic (import server fn by dynamic call)
    const { placeTrade } = await import("./trade.functions");
    // placeTrade is createServerFn — we need to invoke handler path carefully.
    // Prefer direct internal place by calling the same module's exported fn with middleware context
    // is hard; instead use a lightweight inline call via supabase + createLiveClobClient is complex.
    // Use placeTrade through server function client pattern is not available here.
    // Solution: call placeTrade's underlying logic by importing and using createServerFn.handler — not public.
    // We'll use dynamic HTTP-less approach: invoke placeTrade as function if .handler exists.

    let tradeResult: any;
    try {
      tradeResult = await placeTradeViaInternal({
        userId: context.userId,
        marketId: mRow.id,
        marketQuestion: data.marketQuestion,
        outcome: data.outcome ?? (data.side === "BUY" ? "YES" : "NO"),
        tokenId: data.assetId,
        side: data.side,
        price,
        amountUsdc: notional,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await markQueue(supabaseAdmin, queueId, "failed", msg);
      throw e;
    }

    if (tradeResult?.rejected) {
      await markQueue(supabaseAdmin, queueId, "failed", tradeResult.error ?? "rejected");
      return {
        ok: false as const,
        rejected: true as const,
        error: tradeResult.error as string,
        queueId,
      };
    }

    await supabaseAdmin
      .from("copy_queue")
      .update({
        status: "done",
        completed_at: new Date().toISOString(),
        claimed_by: "in-app",
        claimed_at: new Date().toISOString(),
        error: null,
        payload: {
          conditionId: data.conditionId,
          outcome: data.outcome,
          order_id: tradeResult?.order_id,
          shares: tradeResult?.shares,
          notional,
        },
      })
      .eq("id", queueId);

    return {
      ok: true as const,
      rejected: false as const,
      queueId,
      orderId: tradeResult?.order_id,
      shares: tradeResult?.shares,
      notional,
      status: tradeResult?.status,
    };
  });

async function markQueue(
  supabaseAdmin: any,
  id: string,
  status: "done" | "failed" | "cancelled",
  error?: string,
) {
  await supabaseAdmin
    .from("copy_queue")
    .update({
      status,
      completed_at: new Date().toISOString(),
      error: error ?? null,
      claimed_by: status === "failed" ? "in-app" : undefined,
    })
    .eq("id", id);
}

async function queueCopyTradeInternal(
  context: { supabase: any; userId: string },
  data: {
    targetId: string;
    sourceAddress: string;
    sourceTx: string;
    side: "BUY" | "SELL";
    size: number;
    price?: number | null;
    marketQuestion?: string;
    marketSlug?: string;
    assetId?: string | null;
    conditionId?: string | null;
    outcome?: string | null;
    sourceTs?: string;
  },
) {
  const { data: target } = await context.supabase
    .from("copy_targets")
    .select("id")
    .eq("id", data.targetId)
    .eq("user_id", context.userId)
    .maybeSingle();
  if (!target) throw new Error("Target not found");

  const { data: inserted, error } = await context.supabase
    .from("copy_queue")
    .insert({
      user_id: context.userId,
      target_id: data.targetId,
      source_address: normalizeAddr(data.sourceAddress),
      source_tx: data.sourceTx,
      side: data.side,
      size: data.size,
      price: data.price ?? null,
      market_question: data.marketQuestion ?? null,
      market_slug: data.marketSlug ?? null,
      asset_id: data.assetId ?? null,
      source_ts: data.sourceTs ?? null,
      status: "pending",
      payload: {
        conditionId: data.conditionId ?? null,
        outcome: data.outcome ?? null,
      },
    })
    .select("id")
    .single();
  if (error) {
    if (/duplicate key/i.test(error.message)) {
      const { data: existing } = await context.supabase
        .from("copy_queue")
        .select("id,status")
        .eq("user_id", context.userId)
        .eq("source_tx", data.sourceTx)
        .eq("side", data.side)
        .maybeSingle();
      return { id: existing?.id as string | null, duplicate: true };
    }
    throw new Error(error.message);
  }
  return { id: inserted.id as string, duplicate: false };
}

/** Internal placeTrade call without going through HTTP server-fn client. */
async function placeTradeViaInternal(params: {
  userId: string;
  marketId: string;
  marketQuestion?: string;
  outcome: string;
  tokenId: string;
  side: "BUY" | "SELL";
  price: number;
  amountUsdc: number;
}) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { createLiveClobClient, providerErrorMessage, reconcileLiveOrder } = await import(
    "./polymarket-live.server"
  );
  const { randomUUID } = await import("crypto");

  const { data: market, error: mErr } = await supabaseAdmin
    .from("markets")
    .select("id,status,condition_id,neg_risk")
    .eq("id", params.marketId)
    .maybeSingle();
  if (mErr) throw new Error(mErr.message);
  if (!market) throw new Error("Market not resolved");
  if (market.status && market.status !== "Active") {
    throw new Error(`Market is ${market.status}`);
  }

  let wQ = supabaseAdmin
    .from("wallets")
    .select(
      "id,label,address,balance_usdc,encrypted_private_key,funder_address,signature_type",
    )
    .eq("user_id", params.userId)
    .eq("paper_mode", false)
    .eq("status", "active")
    .not("encrypted_private_key", "is", null)
    .order("balance_usdc", { ascending: false })
    .limit(1);
  const { data: wallets, error: wErr } = await wQ;
  if (wErr) throw new Error(wErr.message);
  const wallet = wallets?.[0];
  if (!wallet) {
    throw new Error(
      "No live trading wallet with a private key. Import a wallet on /wallets first.",
    );
  }
  const bal = Number(wallet.balance_usdc ?? 0);
  if (params.side === "BUY" && bal + 1e-9 < params.amountUsdc) {
    throw new Error(
      `Insufficient pUSD: wallet has $${bal.toFixed(2)}, need $${params.amountUsdc.toFixed(2)}.`,
    );
  }

  const size = +(params.amountUsdc / params.price).toFixed(4);
  if (!(size > 0)) throw new Error("Order size must be > 0");

  if (params.side === "SELL") {
    const { data: posRows } = await supabaseAdmin
      .from("positions")
      .select("quantity,status")
      .eq("wallet_id", wallet.id)
      .eq("market_id", params.marketId)
      .eq("token_id", params.tokenId)
      .eq("side", "BUY");
    const held = (posRows ?? [])
      .filter((p) => !p.status || p.status === "open")
      .reduce((s, p) => s + Number(p.quantity ?? 0), 0);
    if (held + 1e-9 < size) {
      throw new Error(
        `Not enough shares to sell (have ${held.toFixed(2)}, need ${size.toFixed(2)}).`,
      );
    }
  }

  const clientOrderId = randomUUID();
  const { data: orderRow, error: oErr } = await supabaseAdmin
    .from("orders")
    .upsert(
      {
        wallet_id: wallet.id,
        market_id: params.marketId,
        side: params.side,
        price: params.price,
        size,
        filled: 0,
        status: "Pending",
        paper: false,
        token_id: params.tokenId,
        outcome: params.outcome,
        amount_usdc: params.amountUsdc,
        client_order_id: clientOrderId,
      },
      { onConflict: "wallet_id,client_order_id" },
    )
    .select("id,external_id,status")
    .single();
  if (oErr || !orderRow) throw new Error(oErr?.message ?? "Could not record order");

  if (orderRow.external_id) {
    return {
      ok: true,
      order_id: orderRow.external_id,
      shares: size,
      status: orderRow.status,
    };
  }

  const { client: authed } = await createLiveClobClient(
    wallet.encrypted_private_key as string,
    {
      funderAddress: (wallet as any).funder_address,
      signatureType: (wallet as any).signature_type,
    },
  );
  const { Side, AssetType, OrderType } = await import("@polymarket/clob-client-v2");

  try {
    try {
      await authed.updateBalanceAllowance({ asset_type: AssetType.COLLATERAL });
      await authed.updateBalanceAllowance({
        asset_type: AssetType.CONDITIONAL,
        token_id: params.tokenId,
      });
    } catch {
      /* non-fatal */
    }
    const signed = await authed.createOrder(
      {
        tokenID: params.tokenId,
        price: params.price,
        side: params.side === "BUY" ? Side.BUY : Side.SELL,
        size,
      },
      { negRisk: !!market.neg_risk } as any,
    );
    const posted: any = await authed.postOrder(signed, OrderType.GTC, true, false);
    if (!posted?.success) {
      const msg = providerErrorMessage(posted, "Polymarket rejected the order");
      await supabaseAdmin.rpc("cancel_pending_order", {
        _order_id: orderRow.id,
        _reason: msg,
      });
      return { rejected: true, error: msg, order_id: orderRow.id, shares: 0 };
    }
    const acceptedStatus = posted.status === "matched" ? "PartiallyFilled" : "Open";
    await supabaseAdmin
      .from("orders")
      .update({ external_id: posted.orderID, status: acceptedStatus })
      .eq("id", orderRow.id);

    await reconcileLiveOrder({
      supabaseAdmin,
      client: authed,
      order: {
        id: orderRow.id,
        wallet_id: wallet.id,
        market_id: params.marketId,
        external_id: posted.orderID,
        side: params.side,
        price: params.price,
        size,
        filled: 0,
        status: acceptedStatus,
        token_id: params.tokenId,
        outcome: params.outcome,
      },
    }).catch(() => undefined);

    return {
      ok: true,
      order_id: posted.orderID as string,
      shares: size,
      status: acceptedStatus,
    };
  } catch (e) {
    const msg = providerErrorMessage(e, "Order failed");
    await supabaseAdmin.rpc("cancel_pending_order", {
      _order_id: orderRow.id,
      _reason: msg,
    });
    return { rejected: true, error: msg, order_id: orderRow.id, shares: 0 };
  }
}

export const queueTestCopyTrade = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: targets, error: tErr } = await context.supabase
      .from("copy_targets")
      .select("id,address")
      .eq("user_id", context.userId)
      .eq("enabled", true)
      .order("created_at", { ascending: true })
      .limit(1);
    if (tErr) throw new Error(tErr.message);
    if (!targets || targets.length === 0) {
      throw new Error("No enabled target. Add a trader and keep them ON first.");
    }
    const t = targets[0];
    const sourceTx = `test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const { data: inserted, error } = await context.supabase
      .from("copy_queue")
      .insert({
        user_id: context.userId,
        target_id: t.id,
        source_address: t.address,
        source_tx: sourceTx,
        side: "BUY",
        size: 1,
        price: 0.5,
        market_question: "TEST — queue only (not a real CLOB order)",
        market_slug: null,
        asset_id: null,
        source_ts: new Date().toISOString(),
        status: "pending",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { ok: true as const, id: inserted.id as string, sourceTx };
  });

export const cancelCopyQueueItem = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("copy_queue")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", data.id)
      .eq("user_id", context.userId)
      .eq("status", "pending");
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

/** Setup checklist for the UI (no secrets returned). */
export const getCopyTradingStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ count: targets }, { count: enabled }, { count: pending }, { data: wallets }] =
      await Promise.all([
        context.supabase
          .from("copy_targets")
          .select("id", { count: "exact", head: true })
          .eq("user_id", context.userId),
        context.supabase
          .from("copy_targets")
          .select("id", { count: "exact", head: true })
          .eq("user_id", context.userId)
          .eq("enabled", true),
        context.supabase
          .from("copy_queue")
          .select("id", { count: "exact", head: true })
          .eq("user_id", context.userId)
          .in("status", ["pending", "claimed"]),
        supabaseAdmin
          .from("wallets")
          .select("id,balance_usdc")
          .eq("user_id", context.userId)
          .eq("paper_mode", false)
          .eq("status", "active")
          .not("encrypted_private_key", "is", null)
          .limit(5),
      ]);

    const liveKeyed = wallets?.length ?? 0;
    const bestBal = Math.max(0, ...(wallets ?? []).map((w) => Number(w.balance_usdc ?? 0)));
    const workerSecret = !!process.env.POLYMARKET_WORKER_SECRET;

    return {
      targets: targets ?? 0,
      enabled: enabled ?? 0,
      pending: pending ?? 0,
      liveKeyed,
      bestBal,
      workerSecret,
      canCopyInApp: liveKeyed > 0 && bestBal >= 0.5,
    };
  });
