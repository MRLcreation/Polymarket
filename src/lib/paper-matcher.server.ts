// Deterministic paper-trading matcher. Walks a REAL Polymarket order book
// snapshot — no randomness.
//
// THREE models, because a taker and a maker are not the same trade:
//
//   simulateFill()            — TAKER. We cross the spread and lift resting
//                               liquidity, paying the book's prices (vwap).
//                               Used for exits, re-hedges and flattens.
//                               (strictCross kept for legacy callers.)
//
//   simulateMakerFill()       — MAKER, price-only approximation. Fills at OUR
//                               OWN limit when the market trades through it.
//
//   simulateMakerFillFromTrades() — MAKER, driven by the REAL TRADE TAPE. The
//                               model the cron engine uses.
//
// Why the tape: a resting order is filled by a TAKER crossing the spread. The
// taker REMOVES liquidity — they never appear in the book. On an uncrossed book
// `ask > bid` by definition, so any model that looks for opposing liquidity in
// the book snapshot can never fill (measured: 0 of 55 live books). The tape is
// the only honest fill signal.
//
// Two rules both maker models share:
//   1. A maker fills at HIS OWN LIMIT, never at the book's price. Booking the
//      book's better price hands us free improvement on every fill — the exact
//      phantom edge that once made paper look never-lose.
//   2. We join the BACK of the queue at our price; displayed depth fills first.
import type { LiveBook, TradePrint } from "./market-data.server";

export type FillSlice = { price: number; size: number };

const EPS = 1e-9;

export function simulateFill(opts: {
  side: "BUY" | "SELL";
  limitPrice: number;
  size: number;
  book: LiveBook;
  strictCross?: boolean;
}): { slices: FillSlice[]; filledSize: number; vwap: number } {
  const slices: FillSlice[] = [];
  let remaining = opts.size;
  const levels = opts.side === "BUY" ? opts.book.asks : opts.book.bids;
  for (const level of levels) {
    if (remaining <= EPS) break;
    const crosses = opts.strictCross
      ? (opts.side === "BUY" ? level.price < opts.limitPrice : level.price > opts.limitPrice)
      : (opts.side === "BUY" ? level.price <= opts.limitPrice : level.price >= opts.limitPrice);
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

/** MAKER fill, price-only approximation. Fills the whole remainder at OUR OWN
 *  limit when the market has traded through it (bestBid below a resting BUY's
 *  limit means every order at that level was consumed on the way down). At the
 *  touch we conservatively assume we are behind the queue and do not fill. */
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
    if (book.bestAsk <= limitPrice + EPS) return fill("crossed");
    if (book.bestBid < limitPrice - EPS) return fill("traded-through");
    if (Math.abs(book.bestBid - limitPrice) <= EPS) return none("at-touch-queued");
    return none("market-away");
  }

  // SELL — mirror image.
  if (book.bestBid >= limitPrice - EPS) return fill("crossed");
  if (book.bestAsk > limitPrice + EPS) return fill("traded-through");
  if (Math.abs(book.bestAsk - limitPrice) <= EPS) return none("at-touch-queued");
  return none("market-away");
}

/**
 * TRADE-DRIVEN maker fill — the honest model, and the one the engine uses.
 *
 *   A resting BUY  at L fills when a SELL prints at price <= L.
 *   A resting SELL at L fills when a BUY  prints at price >= L.
 *
 * (Prints are taker-side. A SELL taker walks the bids from the top down, so to
 * print at price P it must have consumed every bid above P — ours included.)
 *
 * QUEUE: incoming flow has to eat everything already resting at our price before
 * it reaches us. `queueAhead` is that depth.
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
/**
 * Queue-at-PLACEMENT, embedded in client_order_id (the schema has no column).
 *
 * FIFO protection must be the queue at the moment we JOINED the line — refills
 * join BEHIND us. Measuring the queue from the CURRENT book instead lets the
 * barrier evaporate whenever other makers churn (cancel/replace): the instant a
 * bot pulls its wall to reprice, the displayed queue collapses and a naive model
 * fills us on ALL volume since placement — which is exactly how paper orders
 * were filling in minutes on markets whose true time-to-fill is hours.
 */
export function encodeQueueTag(queueAhead: number): string {
  return `qa${Math.max(0, Math.round(queueAhead))}`;
}
export function parseQueueTag(clientOrderId: string | null | undefined): number | null {
  const m = /(?:^|-)qa(\d+)(?:-|$)/.exec(clientOrderId ?? "");
  return m ? Number(m[1]) : null;
}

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
