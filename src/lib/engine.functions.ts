// Real end-to-end trading engine server functions.
// PAPER and LIVE trading share the same code path. The only branch is
// `wallets.paper_mode`:
//   • paper → quotes are matched against the REAL Polymarket order book
//             via `simulateFill`, fills are settled with the same DB RPC
//             (`fill_trade_and_settle`) the live path uses, and
//             `wallets.balance_usdc` is debited/credited exactly like real money.
//   • live  → submits to the Polymarket CLOB through `trade.functions`.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logBotActivity } from "./bot-log.server";

const uuid = z.string().uuid();

export const placeOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      wallet_id: uuid,
      market_id: uuid,
      side: z.enum(["BUY", "SELL"]),
      price: z.number().min(0.0001).max(0.9999),
      size: z.number().positive().max(1_000_000),
      outcome: z.enum(["YES", "NO"]).default("YES"),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Ownership + status check
    const { data: wallet, error: wErr } = await supabase
      .from("wallets").select("id,user_id,status,paper_mode,balance_usdc")
      .eq("id", data.wallet_id).single();
    if (wErr || !wallet) throw new Error("Wallet not found");
    if (wallet.user_id !== userId) throw new Error("Forbidden");
    if (wallet.status !== "active") throw new Error(`Wallet ${wallet.status}`);

    // Market must exist + resolve the CLOB token for the requested outcome
    const { data: market, error: mErr } = await supabase
      .from("markets")
      .select("id,clob_token_id_yes,clob_token_id_no,rewards_min_size")
      .eq("id", data.market_id).single();
    if (mErr || !market) throw new Error("Market not found");
    const tokenId = data.outcome === "YES" ? market.clob_token_id_yes : market.clob_token_id_no;

    // Manual tickets are always allowed when wallet is active.
    // Caps (order_cap / exposure) still apply when strategy_settings exist.
    // engine_running only gates the *autopilot bot* — never manual Buy/Sell.
    const { data: settings } = await supabase
      .from("strategy_settings")
      .select("engine_running,exposure_limit,order_cap")
      .eq("wallet_id", data.wallet_id).maybeSingle();
    if (settings) {
      const { data: open } = await supabase
        .from("orders").select("price,size")
        .eq("wallet_id", data.wallet_id).in("status", ["Open", "PartiallyFilled"]);
      const openCount = open?.length ?? 0;
      const cap = Number(settings.order_cap);
      if (Number.isFinite(cap) && cap > 0 && openCount >= cap) {
        throw new Error(`Order cap reached (${openCount}/${cap})`);
      }
      const exposure = (open ?? []).reduce((s, o) => s + Number(o.price) * Number(o.size), 0);
      const notional = data.price * data.size;
      const expLim = Number(settings.exposure_limit);
      if (Number.isFinite(expLim) && expLim > 0 && exposure + notional > expLim) {
        throw new Error(`Exposure cap exceeded: $${(exposure + notional).toFixed(0)} > $${expLim}`);
      }
    }

    // Balance check for BUYs (paper or live): we must be able to fund the notional.
    if (data.side === "BUY") {
      const need = +(data.price * data.size).toFixed(4);
      const have = Number(wallet.balance_usdc ?? 0);
      if (have < need) throw new Error(`Insufficient balance: need $${need.toFixed(2)}, have $${have.toFixed(2)}`);
    }

    // SELL guard: need open long shares on this market/outcome
    if (data.side === "SELL") {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: posRows } = await supabaseAdmin
        .from("positions")
        .select("quantity,status,outcome,token_id")
        .eq("wallet_id", data.wallet_id)
        .eq("market_id", data.market_id)
        .eq("side", "BUY");
      const held = (posRows ?? [])
        .filter((p) => {
          if (p.status && p.status !== "open") return false;
          if (tokenId && p.token_id && p.token_id !== tokenId) return false;
          if (p.outcome && String(p.outcome).toUpperCase() !== data.outcome) return false;
          return true;
        })
        .reduce((s, p) => s + Number(p.quantity ?? 0), 0);
      if (held + 1e-9 < data.size) {
        throw new Error(
          `Not enough shares to sell (have ${held.toFixed(2)}, need ${data.size.toFixed(2)}). Buy first or lower size.`,
        );
      }
    }

    // ── PAPER PATH ────────────────────────────────────────────────────────
    // Match against the REAL Polymarket order book and settle via the same
    // DB function the live reconciler uses.
    // Insert via service role (same as placePaperMarketOrder) so RLS insert
    // grants never block the Order Ticket; ownership already checked above.
    if (wallet.paper_mode) {
      if (!tokenId) throw new Error("Market missing CLOB token for paper matching");
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const externalId = `paper-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      const { data: order, error: oErr } = await supabaseAdmin
        .from("orders")
        .insert({
          wallet_id: data.wallet_id,
          market_id: data.market_id,
          side: data.side,
          price: data.price,
          size: data.size,
          status: "Open",
          external_id: externalId,
          paper: true,
          token_id: tokenId,
          outcome: data.outcome,
          amount_usdc: +(data.price * data.size).toFixed(4),
        })
        .select("*, markets(name)")
        .single();
      if (oErr || !order) throw new Error(oErr?.message ?? "Failed to create paper order");

      // Match against REAL Polymarket book (fake money, real prices).
      // Cash (balance_usdc) moves only inside fill_trade_and_settle on each fill slice.
      const { getLiveBook } = await import("./market-data.server");
      const { simulateFill } = await import("./paper-matcher.server");
      const bookRes = await getLiveBook(tokenId);
      type Slice = { price: number; size: number };
      let slices: Slice[] = [];
      if (bookRes.ok) {
        const book = bookRes.data;
        // Try user limit first; if BUY and no fill, try marketable (0.99) for sim feel when near touch
        const primary = simulateFill({
          side: data.side,
          limitPrice: data.price,
          size: data.size,
          book,
        }).slices;
        slices = primary;
        if (slices.length === 0 && data.side === "BUY" && data.price + 1e-9 >= (book.bestAsk || book.asks[0]?.price || 1)) {
          slices = simulateFill({
            side: "BUY",
            limitPrice: 0.99,
            size: data.size,
            book,
          }).slices;
        }
        if (slices.length === 0 && data.side === "SELL" && data.price - 1e-9 <= (book.bestBid || book.bids[0]?.price || 0)) {
          slices = simulateFill({
            side: "SELL",
            limitPrice: 0.01,
            size: data.size,
            book,
          }).slices;
        }
      } else {
        // Book down — still allow paper practice fill at ticket price (real-time sim)
        console.warn("[paper] book unavailable, sim fill at ticket price:", bookRes.error);
        slices = [{ price: data.price, size: data.size }];
      }

      let cumFilled = 0;
      let settleError: string | null = null;
      for (const s of slices) {
        cumFilled = +(cumFilled + s.size).toFixed(4);
        const nextStatus = cumFilled >= data.size - 1e-6 ? "Filled" : "PartiallyFilled";
        const { error: rpcErr } = await supabaseAdmin.rpc("fill_trade_and_settle", {
          _order_id: order.id,
          _external_trade_id: `${externalId}-${cumFilled}`,
          _side: data.side,
          _price: s.price,
          _size: s.size,
          _fee_usdc: 0,
          _token_id: tokenId,
          _new_filled: cumFilled,
          _new_status: nextStatus,
        });
        if (rpcErr) {
          settleError = rpcErr.message;
          console.error("[paper] fill_trade_and_settle failed", rpcErr.message);
          break;
        }
      }

      // Re-read so callers see updated status/filled + cash already settled
      const { data: fresh } = await supabaseAdmin
        .from("orders")
        .select("*, markets(name)")
        .eq("id", order.id)
        .single();
      const settled = fresh ?? order;

      // Tag trades as paper (legacy RPC may insert paper=false)
      if (cumFilled > 0) {
        await supabaseAdmin.from("trades").update({ paper: true }).eq("order_id", order.id);
      }

      const { data: walletAfter } = await supabaseAdmin
        .from("wallets")
        .select("balance_usdc,label")
        .eq("id", data.wallet_id)
        .single();
      const cashBefore = Number(wallet.balance_usdc ?? 0);
      const cashAfter = Number(walletAfter?.balance_usdc ?? wallet.balance_usdc ?? 0);

      const bestAsk = bookRes.ok
        ? bookRes.data.bestAsk || bookRes.data.asks[0]?.price || null
        : null;
      const bestBid = bookRes.ok
        ? bookRes.data.bestBid || bookRes.data.bids[0]?.price || null
        : null;
      const cashMoved = cumFilled > 0 && Math.abs(cashAfter - cashBefore) > 1e-6;

      await logBotActivity(supabaseAdmin, {
        component: "engine-manual",
        message: `${data.side} ${settled.status === "Filled" || settled.status === "PartiallyFilled" ? "filled" : "placed"} ${Number(settled.filled ?? 0).toFixed(4)}/${data.size} shares of ${data.outcome} @ $${data.price.toFixed(3)} — ${(settled as { markets?: { name?: string } }).markets?.name ?? data.market_id} (paper)${cashMoved ? ` · cash $${cashBefore.toFixed(2)}→$${cashAfter.toFixed(2)}` : " · resting (no cash yet)"}`,
        metadata: {
          market_id: data.market_id,
          side: data.side,
          price: data.price,
          size: data.size,
          wallet_id: data.wallet_id,
          status: settled.status,
          filled: cumFilled,
          cash_moved: cashMoved,
          cash_before: cashBefore,
          cash_after: cashAfter,
          best_ask: bestAsk,
          best_bid: bestBid,
          settle_error: settleError,
        },
      });

      if (settleError && cumFilled <= 0) {
        throw new Error(`Paper fill failed: ${settleError}`);
      }

      // Tag so UI toasts correctly
      return {
        ...settled,
        paper: true as const,
        cash_moved: cashMoved || cumFilled > 0,
        filled_size: cumFilled,
        cash_before: cashBefore,
        cash_after: cashAfter,
        wallet_label: String(walletAfter?.label ?? "Paper"),
        best_ask: bestAsk,
        best_bid: bestBid,
        book_hint:
          cumFilled <= 0
            ? data.side === "BUY"
              ? `No fill — your limit $${data.price.toFixed(3)} is below best ask $${(bestAsk ?? 0).toFixed(3)}. Raise price to fill & deduct fake cash.`
              : `No fill — your limit $${data.price.toFixed(3)} is above best bid $${(bestBid ?? 0).toFixed(3)}. Lower price to fill.`
            : null,
      };
    }

    // ── LIVE PATH ─────────────────────────────────────────────────────────
    // For non-paper wallets, use the dedicated live trading route which
    // signs and posts to the Polymarket CLOB. The strategy engine should
    // only be flipped to a live wallet once that wallet is funded.
    throw new Error("Live wallets must place orders via the live trade route");
  });

export const cancelOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ order_id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: order, error } = await supabase
      .from("orders")
      .select("id,status,external_id,wallet_id,paper,wallets!inner(user_id)")
      .eq("id", data.order_id).single();
    if (error || !order) throw new Error("Order not found");
    if ((order as any).wallets?.user_id !== userId) throw new Error("Forbidden");
    if (!["Open", "PartiallyFilled"].includes(order.status)) {
      throw new Error(`Cannot cancel order in status ${order.status}`);
    }

    // Paper orders: skip the CLOB call, just mark cancelled.
    if (!order.paper && order.external_id) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { cancelLiveClobOrder, createLiveClobClient, providerErrorMessage } = await import("./polymarket-live.server");
      const { data: wallet, error: wErr } = await supabaseAdmin
        .from("wallets")
        .select("encrypted_private_key")
        .eq("id", order.wallet_id)
        .single();
      if (wErr || !wallet?.encrypted_private_key) throw new Error("Wallet private key not available for live cancellation");
      try {
        const { client } = await createLiveClobClient(wallet.encrypted_private_key);
        await cancelLiveClobOrder(client, order.external_id);
      } catch (e) {
        throw new Error(providerErrorMessage(e, "Polymarket rejected the cancellation"));
      }
    }

    const { error: uErr } = await supabase
      .from("orders").update({ status: "Cancelled" }).eq("id", data.order_id);
    if (uErr) throw new Error(uErr.message);
    return { ok: true };
  });
