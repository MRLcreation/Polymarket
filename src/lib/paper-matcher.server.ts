// Deterministic paper-trading matcher. Walks a REAL Polymarket order book
// snapshot — no randomness.
//
// TWO models, because a maker and a taker are not the same trade:
//
//   simulateFill()      — TAKER. We cross the spread and lift resting liquidity,
//                         so we pay the book's price (vwap across levels). Used
//                         for exits, re-hedges and flattens.
//
//   simulateMakerFill() — MAKER. Our order RESTS and is hit by someone else.
//                         Two rules the taker model gets wrong:
//
//     1. A maker fills at HIS OWN LIMIT, never at the book's price. We are the
//        passive side: a seller crosses the spread and hits our bid. If our bid
//        is $0.55 we pay $0.55 — we never get the $0.52 the ask happens to show.
//        Booking the ask price hands us free price improvement on every fill,
//        which is exactly the phantom edge that made paper look never-lose.
//
//     2. A maker fills only when the market TRADES THROUGH its price. Not when
//        liquidity appears on the opposite side of the book — the taker who hits
//        us never posts anything. Price movement is the signal; the ask ladder is
//        not. See simulateMakerFill for the full reasoning and the measurement
//        that proved the earlier model could never fill at all.
//
// Together these reproduce adverse selection: we are filled precisely when the
// price moves against us, which is why one leg of a delta-neutral pair fills and
// the other does not.
import type { LiveBook, TradePrint } from "./market-data.server";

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

/**
 * TRADE-DRIVEN maker fill — the honest model, and the one the engine uses.
 *
 * A resting order is filled by a TAKER crossing the spread. The taker REMOVES
 * liquidity, so they never show up in the book: a book snapshot carries no
 * information at all about what fills you. The trade tape does.
 *
 *   A resting BUY  at L fills when a SELL prints at price <= L.
 *   A resting SELL at L fills when a BUY  prints at price >= L.
 *
 * (Prints are taker-side. A SELL taker walks the bids from the top down, so to
 * print at price P it must have consumed every bid above P — ours included.)
 *
 * QUEUE: we join the BACK of the queue at our price, so incoming flow has to eat
 * everything already resting there before it reaches us. `queueAhead` is that
 * depth. It makes fills later and smaller than a naive model, which is right.
 *
 * IDEMPOTENT: the fill is recomputed from the order's whole life each tick
 * (cumulative qualifying volume, minus the queue, capped at order size) and then
 * `alreadyFilled` is subtracted. Re-running a tick cannot double-fill, and a
 * missed tick self-corrects on the next one.
 *
 * This counts BENIGN flow as well as adverse flow. That matters: a price-only
 * model fills you exclusively when the market moves against you, which makes
 * every fill a loser and slanders the strategy. Real makers are also filled by
 * people who simply want out, and those fills are the ones that pay.
 */
export function simulateMakerFillFromTrades(opts: {
  side: "BUY" | "SELL";
  limitPrice: number;
  /** Our token — the tape covers BOTH outcomes of the market. */
  tokenId: string;
  orderSize: number;
  alreadyFilled: number;
  /** When the order started resting. Only prints after this can fill it. */
  placedAtMs: number;
  trades: TradePrint[];
  /** Resting depth ahead of us at our price. Incoming flow eats this first. */
  queueAhead: number;
}): { filledSize: number; price: number; qualifyingVolume: number; prints: number } {
  const { side, limitPrice, tokenId, orderSize, alreadyFilled, placedAtMs, trades } = opts;
  const queueAhead = Math.max(0, opts.queueAhead);

  let volume = 0;
  let prints = 0;
  for (const t of trades) {
    if (t.asset !== tokenId) continue;
    if (t.timestampMs < placedAtMs) continue;
    const hitsUs =
      side === "BUY"
        ? t.side === "SELL" && t.price <= limitPrice + EPS
        : t.side === "BUY" && t.price >= limitPrice - EPS;
    if (!hitsUs) continue;
    volume += t.size;
    prints++;
  }

  // Everything ahead of us in the queue fills first.
  const cumulativeFillable = Math.max(0, Math.min(orderSize, volume - queueAhead));
  const filledSize = +Math.max(0, cumulativeFillable - alreadyFilled).toFixed(4);

  return {
    filledSize,
    price: limitPrice, // a maker NEVER gets price improvement
    qualifyingVolume: +volume.toFixed(4),
    prints,
  };
}

/** Depth resting AHEAD of us at our price. Our paper order is not in the real
 *  book, so every displayed order at our price or better is in front of us. */
export function queueAheadOf(
  book: LiveBook,
  side: "BUY" | "SELL",
  limitPrice: number,
): number {
  let ahead = 0;
  if (side === "BUY") {
    for (const l of book.bids) {
      if (l.price < limitPrice - EPS) break; // bids descend
      ahead += l.size;
    }
  } else {
    for (const l of book.asks) {
      if (l.price > limitPrice + EPS) break; // asks ascend
      ahead += l.size;
    }
  }
  return ahead;
}

export type MakerFillReason =
  | "traded-through" // the market traded past our price — we were consumed
  | "crossed" // the book crossed our order outright
  | "at-touch-queued" // we are at the touch, behind a queue — no fill
  | "market-away"; // the market never came to our price

/** MAKER fill for a resting order. Returns the size filled and the price we
 *  trade at — ALWAYS our own limit, because we are the passive side.
 *
 *  ── How a resting order actually fills, and the mistake this replaces ───────
 *  An earlier version of this function looked for ASKS priced at or below our
 *  BID and treated that as incoming sell flow. That is never right: the person
 *  who hits your bid is a TAKER crossing the spread — they REMOVE liquidity and
 *  never post an ask. On an uncrossed book `ask > bid` by definition, so that
 *  set is always empty. Measured against 55 live Polymarket books, it could fill
 *  0 of them. It froze paper trading completely.
 *
 *  A book snapshot carries NO information about incoming trade flow. What it does
 *  carry is PRICE — and price is enough:
 *
 *    BUY resting at L:
 *      bestBid <  L  → the market traded DOWN THROUGH our price. Every order at
 *                      L was consumed to get there, ours included → FILLED.
 *      bestAsk <= L  → the book crossed our order outright → FILLED.
 *      bestBid == L  → we are AT THE TOUCH, behind a queue we cannot see → no
 *                      fill. Conservative: a real order might fill here.
 *      bestBid >  L  → the market is above us and never came down → no fill.
 *
 *    SELL is the mirror image.
 *
 *  This is the standard limit-fill convention (a buy fills if the market trades
 *  at or below the limit), and it reproduces the real dynamic that matters: we
 *  are filled precisely WHEN THE PRICE MOVES AGAINST US. That is adverse
 *  selection, and it is exactly why one leg of a delta-neutral pair fills while
 *  the other does not. */
export function simulateMakerFill(opts: {
  side: "BUY" | "SELL";
  limitPrice: number;
  /** Unfilled remainder of the resting order. */
  remaining: number;
  book: LiveBook;
}): { filledSize: number; price: number; reason: MakerFillReason } {
  const { side, limitPrice, remaining, book } = opts;
  const none = (reason: MakerFillReason) => ({ filledSize: 0, price: limitPrice, reason });

  if (!(remaining > 0)) return none("market-away");
  if (!(book.bestBid > 0) || !(book.bestAsk > 0)) return none("market-away");

  const fill = (reason: MakerFillReason) => ({
    filledSize: +remaining.toFixed(4),
    price: limitPrice, // a maker NEVER gets price improvement
    reason,
  });

  if (side === "BUY") {
    // The book crossed us: someone is offering at or below our bid.
    if (book.bestAsk <= limitPrice + EPS) return fill("crossed");
    // The market traded down through our price — our level was cleared.
    if (book.bestBid < limitPrice - EPS) return fill("traded-through");
    // Sitting at the touch, behind an unknown queue.
    if (Math.abs(book.bestBid - limitPrice) <= EPS) return none("at-touch-queued");
    return none("market-away");
  }

  // SELL — mirror image.
  if (book.bestBid >= limitPrice - EPS) return fill("crossed");
  if (book.bestAsk > limitPrice + EPS) return fill("traded-through");
  if (Math.abs(book.bestAsk - limitPrice) <= EPS) return none("at-touch-queued");
  return none("market-away");
}
