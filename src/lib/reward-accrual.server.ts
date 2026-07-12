/**
 * Shared reward-farming accrual for Paper + Live.
 *
 * Both modes write the same shape:
 *   • `rewards` tick row (score + $ total, paper flag)
 *   • `wallets.rewards_usdc` ledger bucket (unclaimed farming credit)
 *
 * USD is an ESTIMATED share of market rate_per_day (not Polymarket cash).
 * Caps keep paper demos trustworthy (no multi-$/tick spam).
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
  capped?: boolean;
};

/** Max ESTIMATED farming credit per wallet per UTC day (NOT venue USDC). */
const MAX_USD_PER_WALLET_PER_DAY = 15;
/** Cap how much of a market's daily rate one wallet can claim in one tick. */
const MAX_SHARE_OF_DAILY_RATE_PER_TICK = 0.005; // 0.5% of rate_per_day per tick max
/** Absolute per-tick ceiling — keep paper estimates conservative */
const MAX_USD_PER_TICK = 0.05;

/**
 * Record one farming tick and credit the wallet rewards bucket.
 * Safe to call frequently; zero/negative amounts no-op.
 */
export async function accrueFarmingReward(
  sb: SupabaseClient,
  input: AccrueInput,
): Promise<AccrueResult> {
  const rate = Math.min(Number(input.ratePerDay) || 0, 500); // ignore absurd rates
  const interval = Math.max(5, Math.min(Number(input.intervalSec) || 60, 120));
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

  // Pro-rate daily rate over this tick, scaled by quality score R (0..1)
  const dayFrac = interval / 86_400;
  const quality = Math.max(0, Math.min(1, breakdown.R));
  let usd = rate > 0 ? rate * dayFrac * quality : 0;

  // Hard caps so multi-wallet multi-market bots stay believable
  const rateCap = rate * MAX_SHARE_OF_DAILY_RATE_PER_TICK;
  usd = Math.min(usd, rateCap, MAX_USD_PER_TICK);
  usd = +usd.toFixed(6);

  if (!(usd > 0) || !breakdown.eligible) {
    return {
      ok: true,
      usd: 0,
      score: breakdown.R,
      eligible: breakdown.eligible,
    };
  }

  // Daily wallet cap (UTC day)
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const { data: dayRows } = await sb
    .from("rewards")
    .select("total")
    .eq("wallet_id", input.walletId)
    .gte("computed_at", dayStart.toISOString())
    .limit(5000);
  const daySum = (dayRows ?? []).reduce((s, r) => s + Number(r.total ?? 0), 0);
  if (daySum >= MAX_USD_PER_WALLET_PER_DAY) {
    return {
      ok: true,
      usd: 0,
      score: breakdown.R,
      eligible: true,
      capped: true,
    };
  }
  if (daySum + usd > MAX_USD_PER_WALLET_PER_DAY) {
    usd = +(MAX_USD_PER_WALLET_PER_DAY - daySum).toFixed(6);
  }
  if (!(usd > 0)) {
    return { ok: true, usd: 0, score: breakdown.R, eligible: true, capped: true };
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
