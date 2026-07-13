// Engine tick cadence in seconds — single source of truth, client-safe.
// The server background worker fires paper ticks at exactly this interval and
// reward accrual pro-rates the market's daily rate over exactly this window,
// so anything displaying or scheduling the cadence must import it from here.
export const PAPER_TICK_INTERVAL_SEC = 5;
