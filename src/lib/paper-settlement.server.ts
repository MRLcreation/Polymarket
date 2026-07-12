// Market RESOLUTION settlement — the moment of truth for paper trading.
//
// Without this, a paper engine can hold a losing position forever and never book
// the loss: the leg just sits there marked at whatever the book says, and the
// equity curve only ever goes up. Resolution is the event that decides whether
// the strategy actually made money.
//
// On Polymarket a binary market resolves and its outcome tokens redeem at their
// terminal value:
//
//   • The WINNING token  → $1.00
//   • The LOSING token   → $0.00      ← this is the loss the model was hiding
//
// A HEDGED complete set (equal qty YES + NO) therefore always redeems for
// exactly $1.00/set, whichever side wins — that part of the delta-neutral thesis
// is genuinely sound. But an ORPHANED leg (one side filled, the other never did)
// redeems at $1.00 or ZERO. Orphans are the normal outcome of resting two
// anti-correlated bids, so this is where the strategy's real P&L is decided.
//
// Redemption is an on-chain CTF transaction on Polygon, so it costs gas. Small,
// but not free — and "free" is how paper lies.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/** Polygon gas for one CTF redeem/merge transaction, charged once per wallet per
 *  resolved market. Cheap, but a paper engine that books it as $0 is pretending
 *  settlement is free. */
export const REDEEM_GAS_USD = 0.01;

export type SettlementResult = {
  settled: number;
  wins: number;
  losses: number;
  realizedPnl: number;
  gasPaid: number;
  marketsResolved: number;
};

const EMPTY: SettlementResult = {
  settled: 0,
  wins: 0,
  losses: 0,
  realizedPnl: 0,
  gasPaid: 0,
  marketsResolved: 0,
};

/** Resolve `raw` (Gamma's outcomePrices entry) to a terminal redemption value.
 *  Only 1.00 and 0.00 are terminal — anything in between means the market has
 *  not definitively resolved yet, so we leave the position open. */
function terminalValue(raw: number): 1 | 0 | null {
  if (!Number.isFinite(raw)) return null;
  if (raw >= 0.99) return 1;
  if (raw <= 0.01) return 0;
  return null;
}

/**
 * Settle every open paper position whose market has RESOLVED on Polymarket.
 * Winners redeem at $1.00, losers at $0.00, and the realized P&L hits the ledger
 * as a SELL trade so wins and losses both become real.
 *
 * Safe to call every tick: it is idempotent per (wallet, market, token) via the
 * trade `external_id`, and it re-reads each position before consuming it so a
 * concurrent fill/merge can never be settled from a stale snapshot.
 */
export async function settleResolvedPositions(
  sb: SupabaseClient<Database>,
  walletIds: string[],
): Promise<SettlementResult> {
  if (walletIds.length === 0) return { ...EMPTY };
  const result: SettlementResult = { ...EMPTY };

  const { data: openPositions } = await sb
    .from("positions")
    .select("id,wallet_id,market_id,token_id,quantity,avg_price")
    .in("wallet_id", walletIds)
    .eq("status", "open")
    .eq("side", "BUY")
    .gt("quantity", 0);

  if (!openPositions || openPositions.length === 0) return result;

  const marketIds = [...new Set(openPositions.map((p) => p.market_id))];
  const { data: mkRows } = await sb
    .from("markets")
    .select("id,condition_id,clob_token_id_yes,clob_token_id_no")
    .in("id", marketIds)
    .not("condition_id", "is", null);

  const byCondition = new Map((mkRows ?? []).map((m) => [m.condition_id as string, m]));
  const conditionIds = [...byCondition.keys()];
  if (conditionIds.length === 0) return result;

  // Gas is charged once per wallet per resolved market, not per leg.
  const gasCharged = new Set<string>();

  for (let i = 0; i < conditionIds.length; i += 20) {
    const batch = conditionIds.slice(i, i + 20);
    const qs = batch.map((c) => `condition_ids=${encodeURIComponent(c)}`).join("&");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    let gamma: Array<Record<string, unknown>> = [];
    try {
      const res = await fetch(`https://gamma-api.polymarket.com/markets?${qs}`, {
        headers: { accept: "application/json" },
        signal: ctrl.signal,
      });
      if (res.ok) {
        const body: unknown = await res.json();
        if (Array.isArray(body)) gamma = body;
      }
    } catch {
      /* network — retry next tick */
    } finally {
      clearTimeout(timer);
    }

    for (const gm of gamma) {
      if (!gm.closed) continue;
      const mk = byCondition.get(String(gm.conditionId));
      if (!mk) continue;

      let prices: number[] = [];
      try {
        prices = JSON.parse(String(gm.outcomePrices ?? "[]")).map(Number);
      } catch {
        continue;
      }
      if (prices.length < 2) continue;

      const valueOf = (tokenId: string): 1 | 0 | null => {
        const raw =
          tokenId === mk.clob_token_id_yes
            ? prices[0]
            : tokenId === mk.clob_token_id_no
              ? prices[1]
              : null;
        return raw == null ? null : terminalValue(raw);
      };

      result.marketsResolved++;

      for (const p of openPositions.filter((x) => x.market_id === mk.id)) {
        if (!p.token_id) continue;
        const settlePrice = valueOf(p.token_id);
        if (settlePrice == null) continue; // not definitively resolved

        // Re-read before consuming: fills/merges since the snapshot may have
        // changed the quantity, and settling a stale figure would mint money.
        const { data: freshRows } = await sb
          .from("positions")
          .select("id,quantity,avg_price")
          .eq("id", p.id)
          .eq("status", "open")
          .gt("quantity", 0)
          .limit(1);
        const fresh = freshRows?.[0];
        if (!fresh) continue;

        const qty = Number(fresh.quantity);
        const avg = Number(fresh.avg_price);
        const pnl = +((settlePrice - avg) * qty).toFixed(6);

        // 1) Consume the inventory first (by row id, guarded on quantity > 0).
        const { data: upd, error: uErr } = await sb
          .from("positions")
          .update({
            quantity: 0,
            status: "closed",
            closed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", fresh.id)
          .gt("quantity", 0)
          .select("id");
        if (uErr || !upd || upd.length === 0) continue; // concurrent change

        // 2) Ledger the realized trade — losses included.
        const { error: stErr } = await sb.from("trades").insert({
          wallet_id: p.wallet_id,
          market_id: p.market_id,
          side: "SELL" as const,
          price: settlePrice,
          size: qty,
          pnl,
          paper: true,
          external_id: `settle-${p.wallet_id}-${p.market_id}-${p.token_id}`,
          token_id: p.token_id,
          fee_usdc: 0,
        });
        if (stErr) console.error("[settlement] trade insert failed:", stErr.message);

        // 3) Credit redemption proceeds, and pay gas once per wallet+market.
        const gasKey = `${p.wallet_id}:${p.market_id}`;
        const gas = gasCharged.has(gasKey) ? 0 : REDEEM_GAS_USD;
        gasCharged.add(gasKey);

        const credit = qty * settlePrice - gas;

        const { data: wRow } = await sb
          .from("wallets")
          .select("balance_usdc,pnl_24h")
          .eq("id", p.wallet_id)
          .single();
        const freshCash = Number(wRow?.balance_usdc ?? 0);
        const netPnl = +(pnl - gas).toFixed(6);

        const { data: wUpd } = await sb
          .from("wallets")
          .update({
            balance_usdc: +(freshCash + credit).toFixed(6),
            pnl_24h: +(Number(wRow?.pnl_24h ?? 0) + netPnl).toFixed(6),
            updated_at: new Date().toISOString(),
          })
          .eq("id", p.wallet_id)
          .eq("balance_usdc", wRow?.balance_usdc ?? 0)
          .select("id");

        if (!wUpd || wUpd.length === 0) {
          // CAS lost — re-read and apply the delta to the current value.
          const { data: w2 } = await sb
            .from("wallets")
            .select("balance_usdc,pnl_24h")
            .eq("id", p.wallet_id)
            .single();
          await sb
            .from("wallets")
            .update({
              balance_usdc: +(Number(w2?.balance_usdc ?? 0) + credit).toFixed(6),
              pnl_24h: +(Number(w2?.pnl_24h ?? 0) + netPnl).toFixed(6),
              updated_at: new Date().toISOString(),
            })
            .eq("id", p.wallet_id);
        }

        result.settled++;
        result.realizedPnl = +(result.realizedPnl + netPnl).toFixed(6);
        result.gasPaid = +(result.gasPaid + gas).toFixed(6);
        if (settlePrice === 1) result.wins++;
        else result.losses++;

        console.log(
          `[settlement] ${settlePrice === 1 ? "WIN " : "LOSS"} ${qty} @ $${settlePrice} ` +
            `avg=$${avg.toFixed(4)} pnl=${netPnl.toFixed(4)} (gas $${gas.toFixed(2)}) ` +
            `market=${mk.id.slice(0, 8)}`,
        );
      }
    }
  }

  if (result.settled > 0) {
    console.log(
      `[settlement] settled=${result.settled} wins=${result.wins} losses=${result.losses} ` +
        `realizedPnl=$${result.realizedPnl.toFixed(4)} gas=$${result.gasPaid.toFixed(2)}`,
    );
  }
  return result;
}
