// Real Polymarket CLOB buy/sell.
// Requires a wallet row with `address` + `encrypted_private_key` and the wallet
// must already have pUSD + CTF approvals to the Polymarket Exchange on Polygon.
//
// Flow:
//  1. Validate input + load funded wallet.
//  2. Insert a local orders row with status='Pending' and a client_order_id
//     (idempotency key) BEFORE we sign anything. Duplicate clicks are no-ops.
//  3. Sign + post the CLOB order. On rejection, mark the order Cancelled.
//  4. On acceptance, persist the CLOB orderID as external_id; the reconcile
//     worker takes over from there (status updates, balance, position).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { randomUUID } from "crypto";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logBotActivity } from "./bot-log.server";

const CLOB_HOST = "https://clob.polymarket.com";
const POLYGON_CHAIN_ID = 137;

export const placeTrade = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z.object({
      market_id: z.string().uuid("market_id must be a known market"),
      market_question: z.string().optional(),
      outcome: z.string().min(1),
      token_id: z.string().min(1, "Missing Polymarket token id (clobTokenIds)"),
      neg_risk: z.boolean().optional(),
      side: z.enum(["BUY", "SELL"]),
      price: z.number().positive().max(1),
      amount_usdc: z.number().positive().max(100_000),
      order_type: z.enum(["GTC", "FOK"]).optional(),
      client_order_id: z.string().min(8).max(64).optional(),
      wallet_id: z.string().uuid().optional(),
    }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const sb = context.supabase;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { createLiveClobClient, providerErrorMessage, reconcileLiveOrder } = await import("./polymarket-live.server");

    // 0) Preflight: market must already be resolved into our `markets` table.
    //    (event.$slug.tsx calls `ensureMarket` first; this guards direct/stale callers.)
    const { data: market, error: mErr } = await supabaseAdmin
      .from("markets")
      .select("id, status, condition_id, neg_risk")
      .eq("id", data.market_id)
      .maybeSingle();
    if (mErr) throw new Error(`Market lookup failed: ${mErr.message}`);
    if (!market) throw new Error("Market not resolved yet — refresh the page and try again.");
    if (market.status && market.status !== "Active") {
      throw new Error(`Market is ${market.status}; trading is closed.`);
    }

    // 1) Load wallet via service role — authenticated cannot SELECT encrypted_private_key.
    // Prefer full row (funder_address / signature_type when columns exist).
    let wallet: any = null;
    {
      let wQ = supabaseAdmin
        .from("wallets")
        .select(
          "id,label,address,balance_usdc,encrypted_private_key,user_id,paper_mode,status,funder_address,signature_type",
        )
        .eq("user_id", context.userId)
        .eq("paper_mode", false)
        .eq("status", "active")
        .not("encrypted_private_key", "is", null);
      if (data.wallet_id) wQ = wQ.eq("id", data.wallet_id);
      else wQ = wQ.order("balance_usdc", { ascending: false });
      const full = await wQ.limit(1);
      if (full.error && /funder_address|signature_type|column/i.test(full.error.message)) {
        let wQ2 = supabaseAdmin
          .from("wallets")
          .select("id,label,address,balance_usdc,encrypted_private_key,user_id,paper_mode,status")
          .eq("user_id", context.userId)
          .eq("paper_mode", false)
          .eq("status", "active")
          .not("encrypted_private_key", "is", null);
        if (data.wallet_id) wQ2 = wQ2.eq("id", data.wallet_id);
        else wQ2 = wQ2.order("balance_usdc", { ascending: false });
        const fb = await wQ2.limit(1);
        if (fb.error) throw new Error(fb.error.message);
        wallet = fb.data?.[0] ?? null;
      } else if (full.error) {
        throw new Error(full.error.message);
      } else {
        wallet = full.data?.[0] ?? null;
      }
    }
    if (!wallet) {
      throw new Error(
        data.wallet_id
          ? "Selected wallet not found or has no private key on file."
          : "No funded wallet — link a Polygon wallet with a private key before trading.",
      );
    }
    const onchainBalance = Number(wallet.balance_usdc ?? 0);
    if (data.side === "BUY" && onchainBalance + 1e-9 < data.amount_usdc) {
      throw new Error(
        `Insufficient balance: "${wallet.label}" has $${onchainBalance.toFixed(2)} pUSD, trade needs $${data.amount_usdc.toFixed(2)}.`,
      );
    }

    // Size in shares (BUY notional → shares; SELL uses same amount_usdc as notional at limit price)
    const size = +(data.amount_usdc / data.price).toFixed(4);
    if (!(size > 0)) throw new Error("Order size must be greater than zero.");

    // SELL guard: need open long shares on this token (service role — RLS-safe).
    if (data.side === "SELL") {
      const { data: posRows } = await supabaseAdmin
        .from("positions")
        .select("quantity,status")
        .eq("wallet_id", wallet.id)
        .eq("market_id", data.market_id)
        .eq("token_id", data.token_id)
        .eq("side", "BUY");
      const held = (posRows ?? [])
        .filter((p) => !p.status || p.status === "open")
        .reduce((s, p) => s + Number(p.quantity ?? 0), 0);
      if (held + 1e-9 < size) {
        throw new Error(
          `Not enough shares to sell (have ${held.toFixed(2)}, need ${size.toFixed(2)}). Buy first or lower size.`,
        );
      }
    }

    // 2) Idempotent local order row (Pending) BEFORE we sign.
    const clientOrderId = data.client_order_id ?? randomUUID();
    const { data: orderRow, error: oErr } = await supabaseAdmin
      .from("orders")
      .upsert(
        {
          wallet_id: wallet.id,
          market_id: data.market_id,
          side: data.side,
          price: data.price,
          size,
          filled: 0,
          status: "Pending",
          paper: false,
          token_id: data.token_id,
          outcome: data.outcome,
          amount_usdc: data.amount_usdc,
          client_order_id: clientOrderId,
        },
        { onConflict: "wallet_id,client_order_id", ignoreDuplicates: false },
      )
      .select("id, external_id, status")
      .single();
    if (oErr) throw new Error(`Could not record order: ${oErr.message}`);

    // If a previous call already submitted this client_order_id, return early.
    if (orderRow.external_id) {
      return {
        ok: true, order_id: orderRow.external_id, local_order_id: orderRow.id,
        status: orderRow.status, side: data.side, outcome: data.outcome,
        shares: size, wallet_label: wallet.label, wallet_address: wallet.address,
        deduped: true,
      };
    }

    // 3) Build a CLOB client signed by the wallet's key (respect deposit funder when set).
    const { client: authed } = await createLiveClobClient(wallet.encrypted_private_key as string, {
      funderAddress: wallet.funder_address,
      signatureType: wallet.signature_type,
    });
    // CLOB V2: fees are operator-set at match time — do not embed feeRateBps.
    const { Side, AssetType, OrderType } = await import("@polymarket/clob-client-v2");

    let acceptingOrders: boolean | null = null;
    let marketClosed = false;
    let clobError: string | null = null;
    let tickSize: "0.1" | "0.01" | "0.001" | "0.0001" | null = null;
    let negRiskFromMarket: boolean | null = null;
    try {
      const r = await fetch(`${CLOB_HOST}/markets/${market.condition_id}`);
      if (r.ok) {
        const j: any = await r.json();
        acceptingOrders = j?.accepting_orders ?? null;
        const ts = j?.minimum_tick_size ?? j?.tick_size;
        if (ts != null) {
          const tsStr = String(ts);
          if (["0.1", "0.01", "0.001", "0.0001"].includes(tsStr)) tickSize = tsStr as any;
        }
        if (typeof j?.neg_risk === "boolean") negRiskFromMarket = j.neg_risk;
        if (j?.active === false || j?.accepting_orders === false || j?.closed === true) {
          marketClosed = true;
        }
      } else {
        clobError = `CLOB ${r.status}`;
      }
    } catch (e: any) {
      clobError = e?.message ?? "CLOB fetch failed";
    }

    if (marketClosed) {
      await supabaseAdmin.rpc("cancel_pending_order", {
        _order_id: orderRow.id, _reason: "market_closed",
      });
      throw new Error(
        `Market is not accepting orders right now${clobError ? ` (${clobError})` : ""}.`,
      );
    }
    void acceptingOrders;

    // Fetch tickSize / negRisk via SDK if the market endpoint didn't provide them.
    if (!tickSize) {
      try {
        const ts = await (authed as any).getTickSize?.(data.token_id);
        if (ts && ["0.1", "0.01", "0.001", "0.0001"].includes(String(ts))) {
          tickSize = String(ts) as any;
        }
      } catch {}
    }
    let useNegRisk = !!data.neg_risk;
    if (negRiskFromMarket != null) useNegRisk = negRiskFromMarket;
    else {
      try {
        const nr = await (authed as any).getNegRisk?.(data.token_id);
        if (typeof nr === "boolean") useNegRisk = nr;
      } catch {}
    }

    const orderArgs: {
      tokenID: string;
      price: number;
      side: any;
      size: number;
    } = {
      tokenID: data.token_id,
      price: data.price,
      side: data.side === "BUY" ? Side.BUY : Side.SELL,
      size,
    };

    // 4) Sign + post (CLOB V2). On failure mark Cancelled (no balance impact yet).
    // postOrder(order, orderType, postOnly, deferExec) — arg order changed in V2.
    let posted: any;
    try {
      try {
        await authed.updateBalanceAllowance({ asset_type: AssetType.COLLATERAL });
        await authed.updateBalanceAllowance({
          asset_type: AssetType.CONDITIONAL,
          token_id: data.token_id,
        });
      } catch { /* non-fatal */ }
      const signed = await authed.createOrder(orderArgs, {
        tickSize: tickSize ?? undefined,
        negRisk: useNegRisk,
      } as any);
      const ot = data.order_type === "FOK" ? OrderType.FOK : OrderType.GTC;
      const postOnly = data.order_type !== "FOK";
      posted = await authed.postOrder(signed, ot, postOnly, false);
      // Log the full CLOB response so failed orders can be debugged.
      try { console.log("[polymarket] postOrder response:", JSON.stringify(posted)); } catch {}
      if (!posted?.success) {
        // Surface the exact provider reason; providerErrorMessage humanizes it.
        throw Object.assign(new Error(posted?.errorMsg || posted?.error || "Polymarket did not accept the order"), {
          errorMsg: posted?.errorMsg,
          error: posted?.error,
          response: { data: posted },
        });
      }
    } catch (e: any) {
      const msg = providerErrorMessage(e, "Polymarket rejected the order");
      await supabaseAdmin.rpc("cancel_pending_order", {
        _order_id: orderRow.id,
        _reason: msg,
      });
      await logBotActivity(supabaseAdmin, {
        component: "live-trade",
        level: "warn",
        message: `Order rejected — ${data.side} ${data.outcome} @ $${data.price.toFixed(3)}: ${msg}`,
        metadata: { market_id: data.market_id, side: data.side, price: data.price },
      });
      // Return a structured rejection (HTTP 200) instead of throwing so the
      // client gets a clean toast instead of a runtime-error overlay.
      return {
        ok: false as const,
        rejected: true as const,
        error: msg,
        side: data.side,
        status: "Cancelled" as const,
        shares: 0,
        outcome: data.outcome,
        order_id: orderRow.id,
      };
    }



    // 5) Persist the CLOB orderID; reconciler now owns the lifecycle.
    const acceptedStatus = posted.status === "matched" ? "PartiallyFilled" : "Open";
    await supabaseAdmin
      .from("orders")
      .update({
        external_id: posted.orderID,
        status: acceptedStatus,
      })
      .eq("id", orderRow.id);

    const live = await reconcileLiveOrder({
      supabaseAdmin,
      client: authed,
      order: {
        id: orderRow.id,
        wallet_id: wallet.id,
        market_id: data.market_id,
        external_id: posted.orderID,
        side: data.side,
        price: data.price,
        size,
        filled: 0,
        status: acceptedStatus,
        token_id: data.token_id,
        outcome: data.outcome,
      },
    }).catch((e) => ({ status: acceptedStatus, settled: 0, errors: [providerErrorMessage(e)] }));

    await sb.from("wallet_activity").insert({
      wallet_id: wallet.id,
      user_id: context.userId,
      actor_id: context.userId,
      action: data.side === "BUY" ? "trade.buy" : "trade.sell",
      details: {
        venue: "polymarket-clob",
        market_id: data.market_id,
        market: data.market_question ?? null,
        outcome: data.outcome,
        token_id: data.token_id,
        price: data.price,
        size,
        amount_usdc: data.amount_usdc,
        order_id: posted.orderID ?? null,
        local_order_id: orderRow.id,
        status: live.status ?? posted.status ?? "live",
      },
    });

    await logBotActivity(supabaseAdmin, {
      component: "live-trade",
      message: `${data.side} filled ${size} shares of ${data.outcome} @ $${data.price.toFixed(3)} — ${data.market_question ?? data.market_id} (live)`,
      metadata: { market_id: data.market_id, side: data.side, price: data.price, size, wallet_id: wallet.id },
    });

    return {
      ok: true,
      order_id: posted.orderID as string,
      local_order_id: orderRow.id,
      status: (live.status as string) ?? (posted.status as string) ?? "live",
      side: data.side,
      outcome: data.outcome,
      shares: size,
      wallet_label: wallet.label,
      wallet_address: wallet.address,
    };
  });

/**
 * Best wallet for market tickets.
 * - mode=live  → active live wallet with signing key (CLOB)
 * - mode=paper → active paper wallet with highest cash (sim book fill)
 * - mode omitted → live if available, else paper (so trade UI never dead-ends)
 */
export type TradingWalletRow = {
  id: string;
  label: string;
  address: string | null;
  balance_usdc: number;
  balance: number;
  paper_mode: boolean;
  /** Live wallets need a stored key to sign CLOB orders. */
  can_trade: boolean;
};

/** All active wallets (paper + live) with the same cash field everywhere: balance_usdc. */
export const listMyTradingWallets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<TradingWalletRow[]> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("wallets")
      .select("id,label,address,balance_usdc,paper_mode,encrypted_private_key")
      .eq("user_id", context.userId)
      .eq("status", "active")
      .order("paper_mode", { ascending: false }) // paper first
      .order("balance_usdc", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => {
      const paper = !!row.paper_mode;
      const hasKey = !!row.encrypted_private_key;
      return {
        id: row.id as string,
        label: (row.label as string) || (paper ? "Paper" : "Live"),
        address: (row.address as string | null) ?? null,
        balance_usdc: Number(row.balance_usdc ?? 0),
        balance: Number(row.balance_usdc ?? 0),
        paper_mode: paper,
        can_trade: paper || hasKey,
      };
    });
  });

export const getMyTradingWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        mode: z.enum(["paper", "live"]).optional(),
        wallet_id: z.string().uuid().optional(),
      })
      .parse(d == null || typeof d !== "object" ? {} : d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const mode = data.mode;

    // Explicit wallet pick — same balance field as list (balance_usdc only)
    if (data.wallet_id) {
      const { data: row } = await supabaseAdmin
        .from("wallets")
        .select("id,label,address,balance_usdc,paper_mode,encrypted_private_key")
        .eq("user_id", context.userId)
        .eq("id", data.wallet_id)
        .eq("status", "active")
        .maybeSingle();
      if (!row) return null;
      const paper = !!row.paper_mode;
      return {
        id: row.id as string,
        label: row.label as string,
        address: row.address as string | null,
        balance_usdc: Number(row.balance_usdc ?? 0),
        balance: Number(row.balance_usdc ?? 0),
        paper_mode: paper,
        can_trade: paper || !!row.encrypted_private_key,
      };
    }

    async function pickLive() {
      const { data: row } = await supabaseAdmin
        .from("wallets")
        .select("id,label,address,balance_usdc,paper_mode,encrypted_private_key")
        .eq("user_id", context.userId)
        .eq("paper_mode", false)
        .eq("status", "active")
        .not("encrypted_private_key", "is", null)
        .order("balance_usdc", { ascending: false })
        .limit(1)
        .maybeSingle();
      return row;
    }
    async function pickPaper() {
      const { data: row } = await supabaseAdmin
        .from("wallets")
        .select("id,label,address,balance_usdc,paper_mode,encrypted_private_key")
        .eq("user_id", context.userId)
        .eq("paper_mode", true)
        .eq("status", "active")
        .order("balance_usdc", { ascending: false })
        .limit(1)
        .maybeSingle();
      return row;
    }

    let row =
      mode === "paper"
        ? await pickPaper()
        : mode === "live"
          ? await pickLive()
          : (await pickLive()) ?? (await pickPaper());

    if (!row) return null;
    const paper = !!row.paper_mode;
    return {
      id: row.id as string,
      label: row.label as string,
      address: row.address as string | null,
      balance_usdc: Number(row.balance_usdc ?? 0),
      balance: Number(row.balance_usdc ?? 0),
      paper_mode: paper,
      can_trade: paper || !!row.encrypted_private_key,
    };
  });

/**
 * Paper market Buy/Sell for Markets + Event pages (when Trading Mode = Paper).
 * Matches against the REAL Polymarket book and settles via fill_trade_and_settle.
 * Live mode uses `placeTrade` (CLOB V2) from the same UI.
 */
export const placePaperMarketOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({
        market_id: z.string().uuid(),
        market_question: z.string().optional(),
        outcome: z.string().min(1),
        token_id: z.string().min(1),
        side: z.enum(["BUY", "SELL"]),
        price: z.number().positive().max(1),
        amount_usdc: z.number().positive().max(100_000),
        /** FOK/market → cross the book; GTC/limit → respect price */
        order_type: z.enum(["GTC", "FOK"]).optional().default("FOK"),
        wallet_id: z.string().uuid().optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let walletId = data.wallet_id;
    if (!walletId) {
      const { data: w } = await supabaseAdmin
        .from("wallets")
        .select("id")
        .eq("user_id", context.userId)
        .eq("paper_mode", true)
        .eq("status", "active")
        .order("balance_usdc", { ascending: false })
        .limit(1)
        .maybeSingle();
      walletId = w?.id;
    }
    if (!walletId) {
      throw new Error("No paper wallet — open Wallets or use Live mode with a funded key wallet.");
    }
    const o = data.outcome.trim().toUpperCase();
    const outcome: "YES" | "NO" = o === "NO" || o.startsWith("NO ") || o === "N" ? "NO" : "YES";
    const isMarket = data.order_type !== "GTC";

    // Load live book first so market size uses best ask/bid (real sim)
    const { getLiveBook } = await import("./market-data.server");
    const { simulateFill } = await import("./paper-matcher.server");
    const bookRes = await getLiveBook(data.token_id);
    const book = bookRes.ok ? bookRes.data : null;
    const bestAsk = book?.asks?.[0]?.price ?? book?.bestAsk ?? 0;
    const bestBid = book?.bids?.[0]?.price ?? book?.bestBid ?? 0;
    const mid =
      book?.midpoint && book.midpoint > 0
        ? book.midpoint
        : data.price > 0
          ? data.price
          : 0.5;

    // Reference price for share count: market uses touch; limit uses user price
    const refPx = (() => {
      if (isMarket) {
        if (data.side === "BUY") {
          return bestAsk > 0 ? bestAsk : Math.min(0.99, Math.max(0.02, mid));
        }
        return bestBid > 0 ? bestBid : Math.max(0.01, Math.min(0.98, mid));
      }
      return data.price > 0 ? data.price : mid;
    })();
    const size = +(data.amount_usdc / Math.max(refPx, 0.01)).toFixed(4);
    if (!(size > 0)) throw new Error("Order size must be greater than zero.");

    const { data: wallet, error: wErr } = await supabaseAdmin
      .from("wallets")
      .select("id,user_id,status,paper_mode,balance_usdc,label")
      .eq("id", walletId)
      .single();
    if (wErr || !wallet) throw new Error("Paper wallet not found");
    if (wallet.user_id !== context.userId) throw new Error("Forbidden");
    if (wallet.status !== "active") throw new Error(`Wallet ${wallet.status}`);
    if (!wallet.paper_mode) throw new Error("Selected wallet is not paper — switch to Live for CLOB trades.");

    // Market must exist
    const { data: market } = await supabaseAdmin
      .from("markets")
      .select("id,status")
      .eq("id", data.market_id)
      .maybeSingle();
    if (!market) throw new Error("Market not resolved yet — refresh and try again.");
    if (market.status && market.status !== "Active") {
      throw new Error(`Market is ${market.status}; trading is closed.`);
    }

    if (data.side === "BUY") {
      // Reserve up to amount_usdc (+ small buffer for worse asks when market)
      const need = isMarket
        ? +(data.amount_usdc * 1.02).toFixed(4)
        : +(data.price * size).toFixed(4);
      const have = Number(wallet.balance_usdc ?? 0);
      if (have < Math.min(need, data.amount_usdc)) {
        throw new Error(
          `Insufficient paper balance: need ~$${data.amount_usdc.toFixed(2)}, have $${have.toFixed(2)}`,
        );
      }
    } else {
      const { data: posRows } = await supabaseAdmin
        .from("positions")
        .select("quantity,status,outcome,token_id")
        .eq("wallet_id", walletId)
        .eq("market_id", data.market_id)
        .eq("side", "BUY");
      const held = (posRows ?? [])
        .filter((p) => {
          if (p.status && p.status !== "open") return false;
          if (p.token_id && p.token_id !== data.token_id) return false;
          return true;
        })
        .reduce((s, p) => s + Number(p.quantity ?? 0), 0);
      if (held + 1e-9 < size) {
        throw new Error(
          `Not enough shares to sell (have ${held.toFixed(2)}, need ${size.toFixed(2)}). Buy first.`,
        );
      }
    }

    const limitForMatch = isMarket
      ? data.side === "BUY"
        ? 0.99
        : 0.01
      : data.price;

    const externalId = `paper-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const { data: order, error: oErr } = await supabaseAdmin
      .from("orders")
      .insert({
        wallet_id: walletId,
        market_id: data.market_id,
        side: data.side,
        price: isMarket ? refPx : data.price,
        size,
        status: "Open",
        external_id: externalId,
        paper: true,
        token_id: data.token_id,
        outcome,
        amount_usdc: data.amount_usdc,
      })
      .select("id,status,filled,size")
      .single();
    if (oErr || !order) throw new Error(oErr?.message ?? "Failed to create paper order");

    type Slice = { price: number; size: number };
    let useSlices: Slice[] = [];
    let fillVenue: "live-book" | "sim-mid" = "live-book";

    if (book) {
      let { slices } = simulateFill({
        side: data.side,
        limitPrice: limitForMatch,
        size,
        book,
      });
      // Market: if still empty, try mid-aggressive once more at user price band
      if (slices.length === 0 && isMarket) {
        slices = simulateFill({
          side: data.side,
          limitPrice: data.side === "BUY" ? Math.max(limitForMatch, mid + 0.05) : Math.min(limitForMatch, mid - 0.05),
          size,
          book,
        }).slices;
      }
      useSlices = slices;
    }

    // Real-time paper sim fallback: still fill at mid so Buy/Sell always feels real
    // when CLOB book is empty/unreachable (practice desk never dead-ends).
    if (useSlices.length === 0 && isMarket) {
      fillVenue = "sim-mid";
      const px = +Math.min(0.99, Math.max(0.01, refPx)).toFixed(4);
      useSlices = [{ price: px, size }];
    }

    let finalStatus = "Open";
    let filled = 0;
    let vwapNotional = 0;
    for (const s of useSlices) {
      // Cap cumulative spend near amount_usdc for market buys
      let take = s.size;
      if (data.side === "BUY" && isMarket && filled > 0) {
        const spent = vwapNotional;
        const room = data.amount_usdc - spent;
        if (room <= 0.01) break;
        const maxSh = room / Math.max(s.price, 0.01);
        take = +Math.min(take, maxSh).toFixed(4);
        if (take <= 0) break;
      }
      filled = +(filled + take).toFixed(4);
      vwapNotional += s.price * take;
      const nextStatus = filled >= size - 1e-6 ? "Filled" : "PartiallyFilled";
      const { error: rpcErr } = await supabaseAdmin.rpc("fill_trade_and_settle", {
        _order_id: order.id,
        _external_trade_id: `${externalId}-${filled}`,
        _side: data.side,
        _price: s.price,
        _size: take,
        _fee_usdc: 0,
        _token_id: data.token_id,
        _new_filled: filled,
        _new_status: nextStatus,
      });
      if (rpcErr) {
        console.error("[placePaperMarketOrder] settle", rpcErr.message);
        throw new Error(`Paper settle failed: ${rpcErr.message}`);
      }
      finalStatus = nextStatus;
    }

    // Limit with no cross: leave Open (realistic rest) only for GTC; market always errors if empty
    if (filled <= 0) {
      if (!isMarket) {
        // Resting limit — realistic sim (cash not spent until fill)
        return {
          id: order.id,
          status: "Open" as const,
          side: data.side,
          outcome,
          shares: size,
          filled: 0,
          price: data.price,
          paper: true as const,
          resting: true as const,
          message:
            "Paper limit resting Open — price does not cross the live book yet. Cash moves when it fills.",
        };
      }
      await supabaseAdmin.from("orders").update({ status: "Cancelled" }).eq("id", order.id);
      throw new Error(
        "Paper market could not fill (empty book). Try again in a few seconds or pick another outcome.",
      );
    }

    const avgPx = filled > 0 ? +(vwapNotional / filled).toFixed(4) : refPx;
    const cost = +(avgPx * filled).toFixed(4);

    // Tag trades as paper (legacy RPC may insert paper=false)
    await supabaseAdmin.from("trades").update({ paper: true }).eq("order_id", order.id);

    const { data: walletAfter } = await supabaseAdmin
      .from("wallets")
      .select("balance_usdc,label")
      .eq("id", walletId)
      .single();
    const cashAfter = Number(walletAfter?.balance_usdc ?? wallet.balance_usdc ?? 0);
    const cashBefore = Number(wallet.balance_usdc ?? 0);

    try {
      await context.supabase.from("wallet_activity").insert({
        wallet_id: walletId,
        user_id: context.userId,
        actor_id: context.userId,
        action: data.side === "BUY" ? "trade.buy" : "trade.sell",
        details: {
          venue: fillVenue === "live-book" ? "paper-book" : "paper-sim-mid",
          market_id: data.market_id,
          market: data.market_question ?? null,
          outcome,
          token_id: data.token_id,
          price: avgPx,
          size,
          amount_usdc: data.amount_usdc,
          local_order_id: order.id,
          status: finalStatus,
          filled,
          cash_before: cashBefore,
          cash_after: cashAfter,
        },
      });
    } catch {
      /* activity is non-fatal */
    }

    await logBotActivity(supabaseAdmin, {
      component: "manual-trade",
      message: `${data.side} filled ${filled.toFixed(4)} shares of ${outcome} @ $${avgPx.toFixed(3)} — ${data.market_question ?? data.market_id} (paper ${fillVenue}) · cash $${cashBefore.toFixed(2)}→$${cashAfter.toFixed(2)}`,
      metadata: {
        market_id: data.market_id,
        side: data.side,
        price: avgPx,
        filled,
        wallet_id: walletId,
        cash_before: cashBefore,
        cash_after: cashAfter,
      },
    });

    return {
      ok: true as const,
      order_id: order.id as string,
      local_order_id: order.id as string,
      status: finalStatus,
      side: data.side,
      outcome,
      shares: filled,
      filled,
      price: avgPx,
      cost,
      paper: true as const,
      venue: fillVenue,
      cash_before: cashBefore,
      cash_after: cashAfter,
      wallet_id: walletId,
      wallet_label: String(walletAfter?.label ?? wallet.label ?? "Paper"),
      wallet_address: null as string | null,
    };
  });
