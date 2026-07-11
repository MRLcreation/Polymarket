"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.simulateFill = simulateFill;
function simulateFill(opts) {
    const slices = [];
    let remaining = opts.size;
    const levels = opts.side === "BUY" ? opts.book.asks : opts.book.bids;
    for (const level of levels) {
        if (remaining <= 1e-9)
            break;
        const crosses = opts.strictCross
            ? (opts.side === "BUY" ? level.price < opts.limitPrice : level.price > opts.limitPrice)
            : (opts.side === "BUY" ? level.price <= opts.limitPrice : level.price >= opts.limitPrice);
        if (!crosses)
            break;
        const take = Math.min(remaining, level.size);
        if (take <= 0)
            continue;
        slices.push({ price: +level.price.toFixed(4), size: +take.toFixed(4) });
        remaining -= take;
    }
    const filledSize = +(opts.size - remaining).toFixed(4);
    const notional = slices.reduce((s, x) => s + x.price * x.size, 0);
    const vwap = filledSize > 0 ? +(notional / filledSize).toFixed(4) : 0;
    return { slices, filledSize, vwap };
}
