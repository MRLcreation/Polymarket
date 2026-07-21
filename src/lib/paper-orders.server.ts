// Paper order writer — the ONE code path that creates resting paper orders.
//
// Lives in its own module (not inside the tick) so the engine's OrderService
// can delegate here without dragging the entire tick orchestrator — and its
// dynamic imports — into every consumer's module graph.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { encodeQueueTag } from "./paper-matcher.server";

/** POST a resting maker order — INSERT only, NO settlement. Cash moves on fill.
 *  `queueAhead` = displayed depth ahead of us at OUR price at PLACEMENT; it is
 *  embedded in client_order_id so the fill model can enforce true FIFO instead
 *  of trusting today's churn-refreshed book (see paper-matcher). */
export async function postRestingLeg(
  sb: SupabaseClient<Database>,
  args: {
    walletId: string;
    marketId: string;
    tokenId: string;
    outcome: "YES" | "NO";
    price: number;
    size: number;
    tag: string;
    queueAhead?: number;
    /** Maker side. Defaults to BUY (entry/hedge quotes). A resting SELL is a
     *  maker EXIT: it lets an orphan leg leave at ≥ cost without crossing the
     *  spread, instead of a taker dump at the bid. */
    side?: "BUY" | "SELL";
  },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const { walletId, marketId, tokenId, outcome, price, size, tag, queueAhead } = args;
  const side = args.side ?? "BUY";
  const qaTag = queueAhead != null ? `-${encodeQueueTag(queueAhead)}` : "";
  const { data: order, error: oErr } = await sb
    .from("orders")
    .insert({
      wallet_id: walletId,
      market_id: marketId,
      side,
      price,
      size,
      filled: 0,
      status: "Open",
      paper: true,
      token_id: tokenId,
      outcome,
      strategy: "delta_neutral",
      client_order_id: `simple-quote-${tag}${qaTag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    })
    .select("id")
    .single();
  if (oErr || !order) return { ok: false, error: oErr?.message ?? "order insert failed" };
  return { ok: true, id: order.id };
}
