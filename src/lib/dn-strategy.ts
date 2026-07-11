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
};

type LegInputs = {
  book: LiveBook;
  tick: number;
  maxSpread: number;
};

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

  // Layer-4 offset: half the tighter of the rewards-max-spread and the
  // current top-of-book spread. Guarantees a non-zero buffer below mid.
  const offset = Math.min(maxSpread, bookSpread) / 2;
  if (offset <= 0) return null;

  const rawBuyPrice = book.midpoint - offset;
  let buyPrice = floorToTick(rawBuyPrice, tick);

  // Price improvement: if our passive price sits BEHIND the best bid, bump
  // it up to join the top of the queue. Without this we sit behind the
  // queue forever on thin books and never get filled.
  if (buyPrice < book.bestBid) {
    buyPrice = floorToTick(book.bestBid, tick);
  }

  // If computed price drifted above bestBid (common with 0.001 tick size when
  // live midpoint shifts up slightly), cap at bestBid rather than refusing to
  // quote entirely — silencing ALL quotes for a market is far worse for the
  // delta-neutral LP strategy than sitting one tick behind the best bid.
  if (buyPrice > book.bestBid) {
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
  } = input;

  if (!yesTokenId || !noTokenId) return [];
  if (yesTokenId === noTokenId) return []; // sanity: never same token

  const pYes = computeDnLegPrice({ book: bookYes, tick: tickYes, maxSpread });
  const pNo = computeDnLegPrice({ book: bookNo, tick: tickNo, maxSpread });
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
