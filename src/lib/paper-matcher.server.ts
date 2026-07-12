// Deterministic paper-trading matcher. Walks a REAL Polymarket order book
// snapshot — no randomness.
//
// TWO models, because a maker and a taker are not the same trade:
//
//   simulateFill()      — TAKER. We cross the spread and lift resting liquidity,
//                         so we pay the book's price (vwap across levels). Used
//                         for exits, re-hedges and flattens.
//
//   simulateMakerFill() — MAKER. Our order RESTS. Two rules that the taker model
//                         gets wrong, and that together are the difference
//                         between an honest simulator and a fantasy:
//
//     1. A maker fills at HIS OWN LIMIT, never at the book's price. We are the
//        passive side: a seller crosses the spread and hits our bid. If our bid
//        is $0.55 we pay $0.55 — we never get the $0.52 the ask happens to show.
//        Booking the ask price hands us free price improvement on every fill,
//        which is exactly the phantom edge that made paper look never-lose.
//
//     2. A maker stands in a QUEUE. Every bid resting at or above our price is
//        ahead of us and absorbs incoming sell flow first. We only fill once
//        that queue is exhausted. Ignoring this fills us instantly and in full
//        on books where a real order would sit for hours and never trade.
//
// Both rules make fills RARER and WORSE than the naive model. That is the point:
// one-sided fills and adverse selection are the real risk of this strategy, and
// a simulator that hides them is worse than no simulator at all.
import type { LiveBook } from "./market-data.server";

export type FillSlice = { price: number; size: number };

const EPS = 1e-9;

/** TAKER fill: we cross the spread and lift resting liquidity, paying the
 *  book's prices. BUY consumes asks at <= limit; SELL consumes bids at >= limit.
 *  The vwap we return is what we PAY, because we are the aggressor. */
export function simulateFill(opts: {
  side: "BUY" | "SELL";
  limitPrice: number;
  size: number;
  book: LiveBook;
}): { slices: FillSlice[]; filledSize: number; vwap: number } {
  const slices: FillSlice[] = [];
  let remaining = opts.size;
  const levels = opts.side === "BUY" ? opts.book.asks : opts.book.bids;
  for (const level of levels) {
    if (remaining <= EPS) break;
    const crosses =
      opts.side === "BUY"
        ? level.price <= opts.limitPrice + EPS
        : level.price >= opts.limitPrice - EPS;
    if (!crosses) break;
    const take = Math.min(remaining, level.size);
    if (take <= 0) continue;
    slices.push({ price: +level.price.toFixed(4), size: +take.toFixed(4) });
    remaining -= take;
  }
  const filledSize = +(opts.size - remaining).toFixed(4);
  const notional = slices.reduce((s, x) => s + x.price * x.size, 0);
  const vwap = filledSize > 0 ? +(notional / filledSize).toFixed(4) : 0;
  return { slices, filledSize, vwap };
}

/** Opposing flow willing to trade AT OUR PRICE — the liquidity that would
 *  actually hit us. A resting BUY is hit by sellers offering at or below our
 *  bid; a resting SELL is lifted by buyers bidding at or above our ask. If
 *  nothing is offered at our price the market has not come to us, and we do not
 *  fill however long we rest. */
export function opposingFlowInto(
  book: LiveBook,
  side: "BUY" | "SELL",
  limitPrice: number,
): number {
  let flow = 0;
  if (side === "BUY") {
    for (const level of book.asks) {
      if (level.price > limitPrice + EPS) break; // asks ascend — done
      flow += level.size;
    }
  } else {
    for (const level of book.bids) {
      if (level.price < limitPrice - EPS) break; // bids descend — done
      flow += level.size;
    }
  }
  return flow;
}

/** Size resting AHEAD of us in the queue: every order on OUR side of the book at
 *  a better price (price priority) plus everything at our price (time priority —
 *  they were there before us). Our paper order is not in the real Polymarket
 *  book, so all of this depth is genuinely in front of us. */
export function queueAheadOf(
  book: LiveBook,
  side: "BUY" | "SELL",
  limitPrice: number,
): number {
  let ahead = 0;
  if (side === "BUY") {
    for (const level of book.bids) {
      if (level.price < limitPrice - EPS) break; // bids descend — done
      ahead += level.size;
    }
  } else {
    for (const level of book.asks) {
      if (level.price > limitPrice + EPS) break; // asks ascend — done
      ahead += level.size;
    }
  }
  return ahead;
}

/** MAKER fill for a resting order. Returns the size filled and the price we
 *  trade at — which is ALWAYS our own limit, because we are the passive side.
 *
 *  We fill only the opposing flow that survives the queue ahead of us:
 *      fillable = opposingFlow(at our price) − queueAhead(at or better)
 *
 *  Conservative by construction. A real order might do better if the queue in
 *  front cancels, but we would rather understate fills than invent them. */
export function simulateMakerFill(opts: {
  side: "BUY" | "SELL";
  limitPrice: number;
  /** Unfilled remainder of the resting order. */
  remaining: number;
  book: LiveBook;
}): { filledSize: number; price: number; flow: number; queueAhead: number } {
  const { side, limitPrice, remaining, book } = opts;
  const flow = opposingFlowInto(book, side, limitPrice);
  const queueAhead = queueAheadOf(book, side, limitPrice);

  // The queue in front of us eats the incoming flow first.
  const fillable = flow - queueAhead;
  const filledSize = fillable <= EPS ? 0 : +Math.min(remaining, fillable).toFixed(4);

  return {
    filledSize,
    price: limitPrice, // a maker NEVER gets price improvement
    flow,
    queueAhead,
  };
}
