// Deterministic paper-trading matcher. Walks a REAL Polymarket order book
// snapshot and returns the slices that would have filled at each level —
// no randomness. BUY consumes asks at <= limit; SELL consumes bids at >= limit.
//
// strictCross: realism mode for MAKER order reconciliation — a resting order
// only fills when the market trades strictly THROUGH its price (BUY: ask <
// limit; SELL: bid > limit). At-touch does not fill, because a real maker
// order at the touch sits behind an unknown queue. Conservative: real fills
// would be >= what this model grants.
import type { LiveBook } from "./market-data.server";

export type FillSlice = { price: number; size: number };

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
    if (remaining <= 1e-9) break;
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
