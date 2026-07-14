/**
 * Shared reward-farming accrual for Paper + Live.
 *
 * Implements Polymarket's OFFICIAL liquidity rewards program end to end. All the
 * maths lives in `reward-engine.ts`, which is written straight from the spec:
 *   https://docs.polymarket.com/market-makers/liquidity-rewards
 *
 * What actually happens on Polymarket:
 *   1. Every order is scored S(v,s) = ((v−s)/v)² × size, measured from the
 *      size-cutoff-adjusted midpoint. Beyond `max_spread`, the score is zero.
 *   2. A BUY on NO counts as an ASK on YES, so our delta-neutral pair
 *      (BUY YES + BUY NO) is genuinely TWO-SIDED and earns the full rate.
 *   3. Q_min collapses the two sides (c = 3.0 penalty for one-sided).
 *   4. The market's daily pool is split PRO-RATA: our Q_min over everyone's.
 *   5. A day that earns under $1.00 pays NOTHING and does not roll over.
 *
 * Because the public CLOB book has no per-maker attribution, the pro-rata
 * denominator is necessarily an ESTIMATE — see `competingQMin()`. It is
 * deliberately conservative: it understates our share rather than overstating it.
 *
 * The PREVIOUS version paid `rate × dayFrac × quality` with NO denominator — as
 * if we were the only maker in the market — then hid the absurdity behind flat
 * caps ($0.05/tick, $15/wallet/day). $15/day on a $500 wallet is 3% PER DAY,
 * over 1,000% APY. Caps are not a model; that is how paper showed free money.
 *
 * Both modes write the same shape:
 *   • a `rewards` tick row (score breakdown + $ accrued, paper flag)
 *   • `wallets.rewards_usdc` — the ACCRUING bucket for the current UTC day
 *
 * IMPORTANT: `rewards_usdc` is an accrual, not cash. Polymarket only pays it out
 * if the day closes at or above $1.00. `settleDailyRewards()` applies that floor.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  accrueReward,
  adjustedMidpoint,
  competingQMin,
  computeQScores,
  qNormal,
  MIN_DAILY_PAYOUT_USD,
  type BookLevel,
  type QuoteSet,
  type RewardParams,
} from "@/lib/reward-engine";

export type AccrueBook = { bids: BookLevel[]; asks: BookLevel[] };

export type AccrueInput = {
  walletId: string;
  marketId: string;
  externalMarketId?: string | null;
  paper: boolean;
  /** The market's whole daily reward pool (`rewards_daily_rate`, USD/day). */
  ratePerDay: number;
  /** Seconds this quote rests until the next sample. */
  intervalSec: number;
  /** Our resting quotes. Pass price 0 (or size 0) for an absent leg — the
   *  official spec still pays ONE-SIDED liquidity at 1/c (c=3) in-range, and
   *  refusing to score it (as an earlier version did) understates real
   *  earnings whenever one leg of a pair has filled and the other still rests. */
  yesPrice: number;
  noPrice: number;
  /** Pair quantity; per-leg overrides below win when provided. */
  size: number;
  sizeYes?: number;
  sizeNo?: number;
  /** Live books for BOTH outcomes — needed for the midpoint and the denominator. */
  bookYes: AccrueBook;
  bookNo: AccrueBook;
  /** Market's `rewards_max_spread` (v) and `rewards_min_size`. */
  rewardsMaxSpread: number;
  rewardsMinSize: number;
  mode?: "delta_neutral" | "directional";
};

export type AccrueResult = {
  ok: boolean;
  /** USD accrued this tick (before the $1/day floor is applied at settlement). */
  usd: number;
  qOne: number;
  qTwo: number;
  qMin: number;
  /** Our modelled pro-rata share of the pool, 0..1. */
  share: number;
  eligible: boolean;
  violations: string[];
  error?: string;
};

const ZERO = (violations: string[] = [], error?: string): AccrueResult => ({
  ok: !error,
  usd: 0,
  qOne: 0,
  qTwo: 0,
  qMin: 0,
  share: 0,
  eligible: false,
  violations,
  error,
});

/**
 * Score one resting DN pair for one sample and credit the accrual bucket.
 * Safe to call every tick; zero/ineligible amounts no-op.
 */
export async function accrueFarmingReward(
  sb: SupabaseClient,
  input: AccrueInput,
): Promise<AccrueResult> {
  const rate = Math.max(0, Number(input.ratePerDay) || 0);
  if (rate <= 0) return ZERO(["market has no reward pool"]);

  const interval = Math.max(5, Math.min(Number(input.intervalSec) || 60, 300));
  const maxSpread = Number(input.rewardsMaxSpread);
  const minSize = Math.max(0, Number(input.rewardsMinSize) || 0);
  if (!(maxSpread > 0)) return ZERO(["market has no max_spread"]);

  // The spec measures every spread from the SIZE-CUTOFF-ADJUSTED midpoint: the
  // book's midpoint after dust below min_incentive_size is discarded.
  const midYes = adjustedMidpoint(input.bookYes.bids, input.bookYes.asks, minSize);
  if (midYes == null) return ZERO(["no adjusted midpoint (book too thin)"]);

  const params: RewardParams = { midYes, maxSpread, minSize };

  // Build the quote set leg by leg so a lone surviving leg still scores —
  // computeQScores applies the official one-sided treatment (÷3 in-range,
  // zero in the tails) by itself.
  const sizeYes = Math.max(0, input.sizeYes ?? input.size);
  const sizeNo = Math.max(0, input.sizeNo ?? input.size);
  const quoteSet: QuoteSet = {
    bidsYes: input.yesPrice > 0 && sizeYes > 0 ? [{ price: input.yesPrice, size: sizeYes }] : [],
    asksYes: [],
    bidsNo: input.noPrice > 0 && sizeNo > 0 ? [{ price: input.noPrice, size: sizeNo }] : [],
    asksNo: [],
  };
  const ours = computeQScores(quoteSet, params);
  if (!ours.eligible) {
    return {
      ...ZERO(ours.violations),
      qOne: ours.qOne,
      qTwo: ours.qTwo,
      qMin: ours.qMin,
      ok: true,
    };
  }

  // Pro-rata denominator: everyone else's qualifying liquidity, from the books.
  const competing = competingQMin(input.bookYes, input.bookNo, params);
  const share = qNormal(ours.qMin, competing);
  const usd = +accrueReward(rate, share, interval).toFixed(8);

  if (!(usd > 0)) {
    return {
      ok: true,
      usd: 0,
      qOne: ours.qOne,
      qTwo: ours.qTwo,
      qMin: ours.qMin,
      share,
      eligible: true,
      violations: ours.violations,
    };
  }

  // Persist the sample. Legacy `rewards` columns are reused for the spec's terms:
  //   spread_score → Q_one, size_score → Q_two, mid_score → Q_min, inv_score → share.
  const { error: insErr } = await sb.from("rewards").insert({
    wallet_id: input.walletId,
    market_id: input.marketId,
    external_market_id: input.externalMarketId ?? input.marketId,
    spread_score: +ours.qOne.toFixed(6),
    size_score: +ours.qTwo.toFixed(6),
    mid_score: +ours.qMin.toFixed(6),
    inv_score: +share.toFixed(8),
    lambda: 1,
    total: usd,
    objective: usd,
    loss: 0,
    midpoint: midYes,
    mode: input.mode ?? "delta_neutral",
    paper: input.paper,
    sigma: 0,
  });
  if (insErr) {
    return { ...ZERO(ours.violations, insErr.message), qMin: ours.qMin, share };
  }

  // Accrue into today's bucket. 8dp: honest per-sample rewards are routinely
  // sub-microdollar, and 6dp would floor them to zero.
  const { data: w } = await sb
    .from("wallets")
    .select("rewards_usdc")
    .eq("id", input.walletId)
    .maybeSingle();
  const prev = Number(w?.rewards_usdc ?? 0) || 0;
  const { error: upErr } = await sb
    .from("wallets")
    .update({ rewards_usdc: +(prev + usd).toFixed(8) })
    .eq("id", input.walletId);
  if (upErr) console.warn("[reward-accrual] rewards_usdc update failed:", upErr.message);

  return {
    ok: true,
    usd,
    qOne: ours.qOne,
    qTwo: ours.qTwo,
    qMin: ours.qMin,
    share,
    eligible: true,
    violations: ours.violations,
  };
}

export type DailySettlement = {
  walletId: string;
  accrued: number;
  paid: number;
  forfeited: number;
};

/**
 * Apply Polymarket's $1.00 daily minimum at the UTC day boundary.
 *
 * Polymarket tallies your earnings per day and pays at ~midnight UTC — but only
 * if the day reached $1.00. Below that you are paid NOTHING, and the balance is
 * NOT carried into tomorrow.
 *
 * This is the single most consequential rule for a small wallet, and modelling it
 * is the difference between an honest projection and a fantasy: a wallet honestly
 * earning $0.04/day does not slowly accumulate $14.60 a year. It earns exactly
 * $0.00, forever. Any engine that quietly accrues sub-$1 days is inventing money.
 *
 * Call this once per wallet per UTC day rollover.
 */
export async function settleDailyRewards(
  sb: SupabaseClient,
  walletIds: string[],
): Promise<DailySettlement[]> {
  if (walletIds.length === 0) return [];

  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);

  const { data: wallets } = await sb
    .from("wallets")
    .select("id,rewards_usdc,balance_usdc")
    .in("id", walletIds);

  const out: DailySettlement[] = [];

  for (const w of wallets ?? []) {
    const accrued = Number(w.rewards_usdc ?? 0) || 0;
    if (accrued <= 0) continue;

    // Only settle a day that has actually CLOSED. `rewards_usdc` accrues in step
    // with the `rewards` sample rows, so if the newest sample is still from today,
    // the bucket is today's running total and it is far too early to judge it
    // against the $1 floor. This keeps the check stateless — no extra column, and
    // no risk of forfeiting a day that was still in progress.
    const { data: last } = await sb
      .from("rewards")
      .select("computed_at")
      .eq("wallet_id", w.id)
      .order("computed_at", { ascending: false })
      .limit(1);

    const lastAt = last?.[0]?.computed_at ? new Date(last[0].computed_at as string) : null;
    if (!lastAt || lastAt >= todayStart) continue; // still accruing today

    const paid = accrued >= MIN_DAILY_PAYOUT_USD ? accrued : 0;
    const forfeited = accrued - paid;

    // Either way the bucket resets — earnings do not roll over.
    const balance = Number(w.balance_usdc ?? 0) || 0;
    const { error } = await sb
      .from("wallets")
      .update({
        rewards_usdc: 0,
        balance_usdc: +(balance + paid).toFixed(6),
        updated_at: new Date().toISOString(),
      })
      .eq("id", w.id);

    if (error) {
      console.warn("[reward-accrual] daily settle failed:", error.message);
      continue;
    }

    out.push({ walletId: w.id, accrued, paid, forfeited });
    console.log(
      paid > 0
        ? `[rewards] PAID $${paid.toFixed(4)} to wallet ${w.id.slice(0, 8)}`
        : `[rewards] FORFEITED $${forfeited.toFixed(4)} — wallet ${w.id.slice(0, 8)} ` +
            `did not reach the $${MIN_DAILY_PAYOUT_USD} daily minimum`,
    );
  }

  return out;
}
