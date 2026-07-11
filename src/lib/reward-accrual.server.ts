/**
 * Shared reward-farming accrual for Paper + Live.
 *
 * Both modes write the same shape:
 *   • `rewards` tick row (score + $ total, paper flag)
 *   • `wallets.rewards_usdc` ledger bucket (unclaimed farming credit)
 *
 * $ amount ≈ market.rewards_daily_rate × (tick seconds / day) × quality score R
 * so operators see earnings grow while bots quote reward markets — same UI for paper/live.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeReward } from "@/lib/reward-engine";

export type AccrueInput = {
  walletId: string;
  marketId: string;
  /** Polymarket condition / external id when available */
  externalMarketId?: string | null;
  paper: boolean;
  /** CLOB rewards daily rate (USD/day) */
  ratePerDay: number;
  /** Seconds this quote is assumed to rest until next tick */
  intervalSec: number;
  midpoint: number;
  bestBid: number;
  bestAsk: number;
  bidSize: number;
  askSize: number;
  rewardsMaxSpread: number;
  rewardsMinSize: number;
  mode?: "delta_neutral" | "directional";
};

export type AccrueResult = {
  ok: boolean;
  usd: number;
  score: number;
  eligible: boolean;
  error?: string;
};

/**
 * Record one farming tick and credit the wallet rewards bucket.
 * Safe to call frequently; zero/negative amounts no-op.
 */
export async function accrueFarmingReward(
  sb: SupabaseClient,
  input: AccrueInput,
): Promise<AccrueResult> {
  const rate = Number(input.ratePerDay) || 0;
  const interval = Math.max(5, Number(input.intervalSec) || 60);
  const sMax = Math.max(0.001, Number(input.rewardsMaxSpread) || 0.03);
  const qMin = Math.max(1, Number(input.rewardsMinSize) || 5);
  const mid = Number(input.midpoint);
  const bid = Number(input.bestBid);
  const ask = Number(input.bestAsk);
  if (!(mid > 0 && mid < 1) || !(bid > 0) || !(ask > 0)) {
    return { ok: false, usd: 0, score: 0, eligible: false, error: "bad book" };
  }

  const breakdown = computeReward({
    p: mid,
    b: bid,
    a: ask,
    q_b: Math.max(0, Number(input.bidSize) || 0),
    q_a: Math.max(0, Number(input.askSize) || 0),
    w: 0.5, // DN pair quotes
    s_max: sMax,
    q_min: qMin,
    mode: input.mode ?? "delta_neutral",
    lambda_dir: 1,
    sigma: 0,
  });

  // Pro-rate daily rate over this tick, scaled by quality score R (0..1+)
  const dayFrac = interval / 86_400;
  const quality = Math.max(0, Math.min(1.5, breakdown.R));
  let usd = rate > 0 ? rate * dayFrac * quality : breakdown.R * dayFrac * 10;
  // Floor tiny visible credits so UI moves when bots quote (paper demo)
  if (breakdown.eligible && usd > 0 && usd < 0.0001) usd = 0.0001;
  usd = +usd.toFixed(6);
  if (!(usd > 0) || !breakdown.eligible) {
    return {
      ok: true,
      usd: 0,
      score: breakdown.R,
      eligible: breakdown.eligible,
    };
  }

  const { error: insErr } = await sb.from("rewards").insert({
    wallet_id: input.walletId,
    market_id: input.marketId,
    external_market_id: input.externalMarketId ?? input.marketId,
    spread_score: breakdown.S,
    size_score: breakdown.Q,
    mid_score: breakdown.M,
    inv_score: breakdown.I,
    lambda: breakdown.lambda,
    total: usd,
    objective: breakdown.objective,
    loss: breakdown.L,
    midpoint: mid,
    mode: breakdown.effectiveMode,
    paper: input.paper,
    sigma: 0,
  });
  if (insErr) {
    return {
      ok: false,
      usd: 0,
      score: breakdown.R,
      eligible: breakdown.eligible,
      error: insErr.message,
    };
  }

  // Increment rewards_usdc bucket (service role / admin client preferred)
  const { data: w } = await sb
    .from("wallets")
    .select("rewards_usdc")
    .eq("id", input.walletId)
    .maybeSingle();
  const prev = Number(w?.rewards_usdc ?? 0) || 0;
  const { error: upErr } = await sb
    .from("wallets")
    .update({ rewards_usdc: +(prev + usd).toFixed(6) })
    .eq("id", input.walletId);
  if (upErr) {
    console.warn("[reward-accrual] rewards_usdc update failed:", upErr.message);
  }

  return {
    ok: true,
    usd,
    score: breakdown.R,
    eligible: true,
  };
}
