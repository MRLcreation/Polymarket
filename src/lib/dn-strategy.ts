// Layer 3 — Delta-Neutral paired-outcome quote builder.
//
// Polymarket binary markets have two independent ERC-1155 outcome tokens
// (YES + NO) whose midpoints sum to ~1.00. A true delta-neutral maker quotes
// BOTH outcomes with BUY orders — never BUY+SELL on the same token, which
// would just round-trip the same asset at a guaranteed -1 tick loss.
//
// This module is pure (no DB, no fetch) so it is trivially unit-testable.

import { floorToTick } from "./market-data.server";
import type { LiveBook } from "./market-data.server";

export type DnQuote = {
  side: "BUY";
  outcome: "YES" | "NO";
  token_id: string;
  price: number;
  size: number;
};

export type DnInputs = {
  yesTokenId: string;
  noTokenId: string;
  bookYes: LiveBook;
  bookNo: LiveBook;
  tickYes: number;
  tickNo: number;
  /** Rewards max spread (in probability dollars, e.g. 0.045). */
  maxSpread: number;
  /** Total notional budget for the DN pair. The same quantity is bought on
   *  both legs so the position is perfectly balanced at resolution. */
  perSideNotional: number;
  /** Floor for per-leg order size, defaults to 5. */
  minSize?: number;
  /** Maximum allowed pair price (pYes + pNo). Below this the set merges for
   *  $1.00 at a profit; defaults to 0.995 (≥ $0.005/set). The live paper
   *  engine passes 0.999 so tight real books (bids sum ≈ 0.999) still qualify
   *  at ≥ $0.001/set — thin but strictly never-lose. */
  maxPairPrice?: number;
  /** Where inside the reward band BOTH legs rest, as a fraction of maxSpread.
   *  Higher = deeper = more cushion + fewer fills + less reward. Defaults to
   *  REWARD_BAND_TARGET_FRAC. Set per-market by toxicity (market-toxicity.ts). */
  bandTargetFrac?: number;
};

type LegInputs = {
  book: LiveBook;
  tick: number;
  maxSpread: number;
  /** Where inside the reward band to rest, as a fraction of `maxSpread`.
   *  0 = at the midpoint (max score, max fill risk), 1 = the band edge (zero
   *  score). Defaults to REWARD_BAND_TARGET_FRAC. */
  bandTargetFrac?: number;
};

/**
 * Target distance from the midpoint, as a fraction of the rewards max spread.
 *
 * Polymarket scores each order S(v,s) = ((v − s)/v)², so the score decays
 * QUADRATICALLY with distance from the (size-adjusted) midpoint and hits zero
 * at the band edge. 0.4 keeps S ≈ 0.36 — a real score — while still leaving
 * 60% of the band as a buffer before the order stops earning entirely.
 *
 * This is the single most consequential number in the farming strategy: the
 * previous implementation effectively rested every quote at the best bid, which
 * on any book wider than the band scores EXACTLY ZERO. Sitting at the bid is
 * optimal for avoiding fills and worthless for earning rewards.
 */
export const REWARD_BAND_TARGET_FRAC = 0.4;

/** Real liquidity available near the touch: Σ size of the top `levels` ask
 *  levels — "how many shares does the market actually have for sale here".
 *  Used to cap pair size at what the THINNER leg can genuinely support. */
export function nearTouchDepth(book: LiveBook, levels = 3): number {
  let depth = 0;
  for (let i = 0; i < Math.min(levels, book.asks.length); i++) depth += book.asks[i].size;
  return depth;
}

/** Compute a single passive BUY limit price for one outcome leg.
 *  Returns null if the leg fails any safety check (circuit breaker). */
export function computeDnLegPrice(leg: LegInputs): number | null {
  const { book, tick, maxSpread } = leg;
  if (!book) return null;
  if (book.bestBid <= 0 || book.bestAsk <= 0) return null;
  const bookSpread = book.bestAsk - book.bestBid;
  // Degenerate or crossed book — refuse to quote. Use a float tolerance so a
  // book whose spread is EXACTLY one tick (the tightest healthy market, e.g.
  // 0.026 − 0.025 = 0.000999… in IEEE-754) is NOT wrongly rejected — otherwise
  // the maker would refuse to quote every 1-tick market and make zero volume.
  if (tick <= 0) return null;
  if (bookSpread < tick - 1e-9) return null;

  // Anchor to the REWARD BAND, not to the book. The score depends on distance
  // from the midpoint; queue position does not enter the formula at all.
  //
  // (The previous implementation computed an offset here and then clamped the
  // result to bestBid in BOTH directions — `< bestBid` and `> bestBid` — so the
  // only surviving value was bestBid itself and the offset was dead code. On a
  // book wider than the band that scores exactly zero, which is why 34 of 37
  // live resting orders were measured outside their band earning nothing.)
  const frac = Math.max(0, Math.min(1, leg.bandTargetFrac ?? REWARD_BAND_TARGET_FRAC));
  if (!(maxSpread > 0)) return null;
  const targetOffset = maxSpread * frac;

  let buyPrice = floorToTick(book.midpoint - targetOffset, tick);

  // Never cross: stay strictly inside the ask.
  const maxPassive = floorToTick(book.bestAsk - tick, tick);
  if (buyPrice > maxPassive) buyPrice = maxPassive;

  // If the band target sits BEHIND the best bid, the book is tighter than the
  // reward band. Joining the bid is then both the best queue position AND a
  // near-maximal score (s is only half the book spread), so take it.
  if (buyPrice < book.bestBid) {
    buyPrice = floorToTick(book.bestBid, tick);
  }

  if (buyPrice <= 0) return null;
  if (buyPrice >= book.bestAsk) return null; // would cross the spread

  return buyPrice;
}

/** Build the two paired BUY quotes for a delta-neutral tick.
 *  Returns [] if either leg fails its circuit breaker — we never leave
 *  one side naked, since that breaks delta neutrality. */
export function buildDnQuotes(input: DnInputs): DnQuote[] {
  const {
    yesTokenId,
    noTokenId,
    bookYes,
    bookNo,
    tickYes,
    tickNo,
    maxSpread,
    perSideNotional,
    minSize = 5,
    maxPairPrice = 0.995,
    bandTargetFrac,
  } = input;

  if (!yesTokenId || !noTokenId) return [];
  if (yesTokenId === noTokenId) return []; // sanity: never same token

  const pYes = computeDnLegPrice({ book: bookYes, tick: tickYes, maxSpread, bandTargetFrac });
  const pNo = computeDnLegPrice({ book: bookNo, tick: tickNo, maxSpread, bandTargetFrac });
  if (pYes === null || pNo === null) return [];

  // Safety guard: block any pair whose cost reaches the ceiling. At/above it the
  // set can't merge for a profit, so we refuse to quote. Near-50/50 markets
  // (sum ≈ 0.98) are fine — equal-quantity sizing guarantees settlement profit
  // regardless of which side wins (see below). Default 0.995; the paper engine
  // relaxes to 0.999 for tight real books (still strictly never-lose).
  if (pYes + pNo >= maxPairPrice) return [];

  // TRUE DELTA-NEUTRAL sizing: EQUAL TOKEN QUANTITY on both legs.
  //
  // Proof of 100% safety at settlement:
  //   Total cost  = qty × pYes + qty × pNo = qty × (pYes + pNo)
  //   If YES wins: receive qty × $1.00
  //   If NO  wins: receive qty × $1.00
  //   Profit (either outcome) = qty × (1 - pYes - pNo) > 0  ✔
  //                          (entry guard ensures pYes+pNo < 0.995)
  //
  // 50/50 capital was NOT safe: for a 70/30 market, if the favoured (70%)
  // side wins, 50/50 capital produces a loss because you spent 2×halfBudget
  // but received only halfBudget/pFavoured < 2×halfBudget back.
  const budgetQty = Math.round(perSideNotional / Math.max(pYes + pNo, 0.001));

  // DEPTH CAP (realism): the pair can only ever be as big as the THINNER leg's
  // real liquidity. If YES has 100 available and NO has 150, the pair is 100 —
  // never a lopsided or oversized pair. Markets too thin to support even
  // `minSize` are skipped entirely rather than partially entered.
  const depthCap = Math.floor(Math.min(nearTouchDepth(bookYes), nearTouchDepth(bookNo)));
  const qty = +Math.min(budgetQty, depthCap).toFixed(2);
  if (qty < minSize) return [];

  return [
    { side: "BUY", outcome: "YES", token_id: yesTokenId, price: pYes, size: qty },
    { side: "BUY", outcome: "NO", token_id: noTokenId, price: pNo, size: qty },
  ];
}
