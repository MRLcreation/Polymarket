// Polymarket Liquidity Rewards — implemented to the OFFICIAL specification.
// Source: https://docs.polymarket.com/market-makers/liquidity-rewards
//
// ── The official algorithm ────────────────────────────────────────────────────
//
//   (1) Order position score:      S(v, s) = ((v − s) / v)² · b
//
//         v = max spread from the midpoint (market's `rewards_max_spread`)
//         s = this order's spread from the size-cutoff-adjusted midpoint
//         b = multiplier (1.0 unless a market runs a promo)
//
//       An order's contribution is S × its size (in shares). Orders at or beyond
//       the max spread score ZERO — the band is a hard cutoff.
//
//   (2) Two-sided book scores. Crucially, Polymarket treats BUYING THE COMPLEMENT
//       as SELLING the market: a BUY on NO is an ASK on YES. So, with m = YES and
//       m' = NO:
//
//         Q_one = Σ S(bids on m)·size  +  Σ S(asks on m')·size
//         Q_two = Σ S(asks on m)·size  +  Σ S(bids on m')·size
//
//       This is why the delta-neutral strategy (BUY YES + BUY NO) qualifies as
//       genuinely TWO-SIDED liquidity: the BUY YES lands in Q_one and the BUY NO
//       lands in Q_two. That part of the strategy is sound and worth keeping.
//
//   (3) Qualifying score, with c = 3.0:
//
//         midpoint ∈ [0.10, 0.90]:  Q_min = max( min(Q_one, Q_two),
//                                                max(Q_one/c, Q_two/c) )
//         midpoint outside that:    Q_min = min(Q_one, Q_two)
//
//       In-range, one-sided liquidity still scores — but at only 1/3. In the
//       extreme tails, one-sided scores NOTHING: min(Q, 0) = 0.
//
//   (4) The book is sampled at a random moment each minute. Per sample your score
//       is normalised across all makers, and the epoch sums those samples:
//
//         Q_normal = Q_min / Σ_n (Q_min)_n          (Eq. 5)
//         Q_epoch  = Σ_{u=1..10080} (Q_normal)_u    (Eq. 6)
//         Q_final  = Q_epoch / Σ_n (Q_epoch)_n      (Eq. 7)
//
//       Since Σ_n Q_normal = 1 in every sample, Q_final reduces to the MEAN of
//       your per-sample share. Payout = pool × Q_final.
//
//   (5) The minimum daily payout is $1. Below that you are paid NOTHING, and it
//       does not roll over to the next day.
//
// ── What the previous implementation got wrong ────────────────────────────────
// It scored `1 − (s/v)²` where the spec says `((v − s)/v)²` — not the same
// function. At half the max spread the old one returned 0.75 where the spec
// returns 0.25, overstating the score by 3×. Worse, it fed `s` the BOOK's
// bid-ask spread, where the spec wants each of YOUR ORDERS' distance from the
// midpoint — a different quantity entirely. It also dropped the size weighting
// (capping it at 1 instead of scaling linearly), and invented `M` (mid distance)
// and `I` (inventory) terms that appear nowhere in Polymarket's program.
//
// Pure math, no I/O.

/** Scaling factor for one-sided liquidity. Polymarket: "currently 3.0 on all markets". */
export const REWARD_SCALING_C = 3.0;

/** Samples per epoch in the spec (10,080 = one per minute for 7 days). */
export const EPOCH_SAMPLES = 10_080;

/** Polymarket pays nothing for a day below this. It does NOT accumulate. */
export const MIN_DAILY_PAYOUT_USD = 1;

/** Below this midpoint, and above (1 − this), liquidity MUST be two-sided. */
export const EXTREME_LOW = 0.1;
export const EXTREME_HIGH = 0.9;

export type MakerOrder = { price: number; size: number };
export type BookLevel = { price: number; size: number };

/** Our resting orders, split by book and side. `m` is YES, `m'` (complement) is NO. */
export type QuoteSet = {
  bidsYes: MakerOrder[];
  asksYes: MakerOrder[];
  bidsNo: MakerOrder[];
  asksNo: MakerOrder[];
};

export type RewardParams = {
  /** Size-cutoff-adjusted midpoint of the YES book. */
  midYes: number;
  /** `v` — the market's rewards_max_spread, in price units (0.03 = 3¢). */
  maxSpread: number;
  /** `min_incentive_size` — orders smaller than this do not score. */
  minSize: number;
  /** `b` — promo multiplier. 1.0 in normal markets. */
  multiplier?: number;
};

export type QScores = {
  qOne: number;
  qTwo: number;
  qMin: number;
  /** True when the midpoint is in a tail, where one-sided liquidity scores zero. */
  twoSidedRequired: boolean;
  /** True when qMin > 0 — i.e. these quotes actually earn something. */
  eligible: boolean;
  violations: string[];
};

const emptyQuoteSet = (): QuoteSet => ({ bidsYes: [], asksYes: [], bidsNo: [], asksNo: [] });

/**
 * Eq. 1 — S(v, s) = ((v − s)/v)² · b
 * Zero at or beyond the max spread: the reward band is a hard cutoff, and the
 * square would otherwise make out-of-band orders score POSITIVELY again.
 */
export function orderScore(maxSpread: number, spread: number, multiplier = 1): number {
  if (!(maxSpread > 0)) return 0;
  if (!Number.isFinite(spread) || spread < 0) return 0;
  if (spread >= maxSpread) return 0; // outside the band → no score
  const r = (maxSpread - spread) / maxSpread;
  return r * r * multiplier;
}

/**
 * The "size-cutoff-adjusted midpoint": the midpoint of the book AFTER discarding
 * levels smaller than `min_incentive_size`. Dust orders must not be allowed to
 * drag the midpoint around, since the midpoint is what every score is measured
 * against.
 */
export function adjustedMidpoint(
  bids: BookLevel[],
  asks: BookLevel[],
  minSize: number,
): number | null {
  const bestBid = bids.find((l) => l.size >= minSize)?.price;
  const bestAsk = asks.find((l) => l.size >= minSize)?.price;
  if (bestBid == null || bestAsk == null) return null;
  if (!(bestBid > 0) || !(bestAsk > 0) || bestAsk < bestBid) return null;
  return (bestBid + bestAsk) / 2;
}

/** Σ S(v, s) × size over a set of orders on one side of one book. */
function scoreSide(
  orders: MakerOrder[],
  mid: number,
  isBid: boolean,
  p: RewardParams,
): number {
  const mult = p.multiplier ?? 1;
  let total = 0;
  for (const o of orders) {
    if (!(o.size >= p.minSize)) continue; // below min_incentive_size → no score
    // Distance from the midpoint. A bid sits below it, an ask above it.
    const spread = isBid ? mid - o.price : o.price - mid;
    total += orderScore(p.maxSpread, spread, mult) * o.size;
  }
  return total;
}

/**
 * Eqs. 2–4 — Q_one, Q_two and Q_min for one maker at one sample.
 * Remember: a BUY on NO counts as an ASK on YES (and vice-versa).
 */
export function computeQScores(quotes: QuoteSet, p: RewardParams): QScores {
  const violations: string[] = [];
  const midYes = p.midYes;
  const midNo = 1 - midYes;

  if (!(midYes > 0 && midYes < 1)) {
    return {
      qOne: 0,
      qTwo: 0,
      qMin: 0,
      twoSidedRequired: false,
      eligible: false,
      violations: ["invalid midpoint"],
    };
  }

  // Q_one: our YES bids + our NO asks.
  const qOne =
    scoreSide(quotes.bidsYes, midYes, true, p) + scoreSide(quotes.asksNo, midNo, false, p);

  // Q_two: our YES asks + our NO bids.  ← BUY NO lands here. This is what makes
  // the delta-neutral BUY YES + BUY NO pair count as two-sided liquidity.
  const qTwo =
    scoreSide(quotes.asksYes, midYes, false, p) + scoreSide(quotes.bidsNo, midNo, true, p);

  const twoSidedRequired = midYes < EXTREME_LOW || midYes > EXTREME_HIGH;
  const c = REWARD_SCALING_C;

  const qMin = twoSidedRequired
    ? Math.min(qOne, qTwo) // tails: one-sided earns exactly nothing
    : Math.max(Math.min(qOne, qTwo), Math.max(qOne / c, qTwo / c));

  if (qOne <= 0 && qTwo <= 0) violations.push("no orders inside the reward band");
  else if (twoSidedRequired && (qOne <= 0 || qTwo <= 0)) {
    violations.push(
      `midpoint ${midYes.toFixed(3)} is extreme — one-sided liquidity scores zero`,
    );
  } else if (qOne <= 0 || qTwo <= 0) {
    violations.push(`one-sided — scored at 1/${c}`);
  }

  return { qOne, qTwo, qMin, twoSidedRequired, eligible: qMin > 0, violations };
}

/** Convenience: the delta-neutral pair (BUY YES + BUY NO), which is the shape
 *  every quote this bot places actually takes. */
export function dnQuoteSet(pYes: number, pNo: number, size: number): QuoteSet {
  return {
    ...emptyQuoteSet(),
    bidsYes: [{ price: pYes, size }],
    bidsNo: [{ price: pNo, size }],
  };
}

/**
 * Estimate the COMPETING makers' aggregate Q_min from the public order books.
 *
 * Honesty note, and it matters: this is an ESTIMATE, and it cannot be anything
 * else. Polymarket computes Σ_n (Q_min)_n over each maker's own orders, but the
 * public CLOB book shows only aggregate depth per price level — there is no
 * per-maker attribution. So we score the whole book as if it were a single large
 * maker.
 *
 * That approximation runs in our favour: min(ΣQ_one, ΣQ_two) ≥ Σ min(Q_one, Q_two),
 * so treating the book as one maker OVERSTATES the competition and therefore
 * UNDERSTATES our share. The reward figure this produces is conservative — which
 * is the correct direction for a number that decides whether to risk real money.
 */
export function competingQMin(
  bookYes: { bids: BookLevel[]; asks: BookLevel[] },
  bookNo: { bids: BookLevel[]; asks: BookLevel[] },
  p: RewardParams,
): number {
  const quotes: QuoteSet = {
    bidsYes: bookYes.bids,
    asksYes: bookYes.asks,
    bidsNo: bookNo.bids,
    asksNo: bookNo.asks,
  };
  return computeQScores(quotes, p).qMin;
}

/**
 * Eq. 5 — Q_normal: our share of this sample's total score.
 * Our paper orders are not in the public book, so `competing` and `ours` do not
 * overlap and the denominator is simply their sum.
 */
export function qNormal(ourQMin: number, competingQMin: number): number {
  const denom = ourQMin + Math.max(0, competingQMin);
  if (!(denom > 0)) return 0;
  return Math.max(0, Math.min(1, ourQMin / denom));
}

/**
 * Reward earned over one interval.
 *
 * Eqs. 6–7 collapse neatly: because Σ_n Q_normal = 1 within every sample,
 * Q_final is just the MEAN of our per-sample share. So accruing
 * `pool × Q_normal × (interval / day)` each tick and summing over the day
 * reproduces `pool × mean(Q_normal)` exactly.
 */
export function accrueReward(dailyPool: number, share: number, intervalSec: number): number {
  if (!(dailyPool > 0) || !(share > 0) || !(intervalSec > 0)) return 0;
  const dayFraction = Math.min(intervalSec, 86_400) / 86_400;
  return dailyPool * share * dayFraction;
}

/**
 * Polymarket's $1 daily floor. A day that earns less than $1 pays ZERO, and the
 * balance does not carry forward.
 *
 * This is not a rounding detail — it is decisive for small wallets. A wallet
 * honestly earning $0.04/day earns nothing at all, forever. Any projection that
 * quietly accumulates sub-$1 days is fiction.
 */
export function payableToday(accruedTodayUsd: number): number {
  return accruedTodayUsd >= MIN_DAILY_PAYOUT_USD ? accruedTodayUsd : 0;
}

export type RewardBreakdown = {
  midpoint: number;
  /** S(v, s) for the bid leg — 0..1, quadratic in distance from the midpoint. */
  sBid: number;
  /** S(v, s) for the ask leg — 0..1. */
  sAsk: number;
  qOne: number;
  qTwo: number;
  qMin: number;
  /** Pro-rata share of the pool, when competing liquidity is known. */
  share: number | null;
  /** Estimated USD/day at this score, when a pool and share are known. */
  dailyUsd: number | null;
  /** False when `dailyUsd` is under Polymarket's $1 minimum — i.e. pays nothing. */
  clearsDailyMinimum: boolean;
  twoSidedRequired: boolean;
  eligible: boolean;
  violations: string[];
};

/**
 * Score a classic two-sided maker quote (a bid and an ask on the same book)
 * against the official program. This is the shape the /reward-engine page models.
 *
 * Pass `dailyPool` and `competing` to get the honest dollar figure and whether it
 * even clears the $1/day minimum — without those, a score is just a score.
 */
export function scoreTwoSidedQuote(opts: {
  midpoint: number;
  bidPrice: number;
  askPrice: number;
  bidSize: number;
  askSize: number;
  maxSpread: number;
  minSize: number;
  multiplier?: number;
  dailyPool?: number;
  competing?: number;
}): RewardBreakdown {
  const params: RewardParams = {
    midYes: opts.midpoint,
    maxSpread: opts.maxSpread,
    minSize: opts.minSize,
    multiplier: opts.multiplier,
  };

  const quotes: QuoteSet = {
    ...emptyQuoteSet(),
    bidsYes: [{ price: opts.bidPrice, size: opts.bidSize }],
    asksYes: [{ price: opts.askPrice, size: opts.askSize }],
  };

  const q = computeQScores(quotes, params);

  const sBid = orderScore(opts.maxSpread, opts.midpoint - opts.bidPrice, opts.multiplier ?? 1);
  const sAsk = orderScore(opts.maxSpread, opts.askPrice - opts.midpoint, opts.multiplier ?? 1);

  const share =
    opts.competing != null && q.qMin > 0 ? qNormal(q.qMin, opts.competing) : null;
  const dailyUsd =
    share != null && opts.dailyPool != null ? accrueReward(opts.dailyPool, share, 86_400) : null;

  return {
    midpoint: opts.midpoint,
    sBid,
    sAsk,
    qOne: q.qOne,
    qTwo: q.qTwo,
    qMin: q.qMin,
    share,
    dailyUsd,
    clearsDailyMinimum: dailyUsd != null && dailyUsd >= MIN_DAILY_PAYOUT_USD,
    twoSidedRequired: q.twoSidedRequired,
    eligible: q.eligible,
    violations: q.violations,
  };
}

/**
 * Suggest tight two-sided quotes around the midpoint. Both sides get the SAME
 * size: Q_min is driven by min(Q_one, Q_two), so a lopsided book is scored on its
 * weaker side and the extra size on the heavy side earns nothing.
 */
export function suggestQuotes(midpoint: number, halfSpread: number) {
  const half = Math.max(0.0005, halfSpread);
  return {
    bid: Math.max(0, Math.min(1, midpoint - half)),
    ask: Math.max(0, Math.min(1, midpoint + half)),
    twoSidedRequired: midpoint < EXTREME_LOW || midpoint > EXTREME_HIGH,
  };
}

/**
 * Cancel-and-replace trigger. Scores are measured from the CURRENT midpoint, so
 * once the mid drifts our resting orders decay quadratically — and past `v` they
 * score zero. Re-centre before that happens.
 */
export function shouldRebalance(
  currentMidpoint: number,
  orderCenter: number,
  halfSpread: number,
  toleranceMult = 1,
): boolean {
  return Math.abs(currentMidpoint - orderCenter) > halfSpread * toleranceMult;
}
