// Post-fill markout — the MEASUREMENT layer beneath every tuning knob.
//
// WHY THIS EXISTS
// ---------------
// The engine's risk knobs (worstFlattenLossPerShare, hardMaxSetLossPerShare,
// maxWaitMs, the stop-loss width) are all HAND-SET guesses. Nothing in the
// codebase measures the bot's ACTUAL adverse selection, so nothing can tell
// whether those guesses are right, or which fill CONDITIONS are toxic.
//
// A "markout" is how the filled token's own midpoint moved AFTER our fill,
// signed so that:
//     negative ⇒ we were picked off   (adverse selection / toxic fill)
//     positive ⇒ the move went our way (favourable)
// Averaged over many fills, the mean markout IS the bot's realized toxicity —
// a number, not a feeling. Sliced by context (spread, sigma, book) it tells you
// which fills to stop taking. It is the substrate the sweep-vs-trend signal and
// every future auto-tune must be validated against.
//
// This file is PURE: no I/O, no clock, no Supabase. The server wrapper
// (markout.server.ts) supplies mids and persistence; here is only arithmetic,
// and it is fully unit-tested.

/** Horizons (seconds after the fill) at which we resample the mid. Chosen for a
 *  ~5s tick cadence: 6, 24 and 60 ticks. Sub-second markouts are unobservable
 *  at this cadence and are deliberately omitted. Must match the column set in
 *  migration *_fill_markouts.sql (mid_h1..h3 / markout_h1..h3). */
export const MARKOUT_HORIZONS_SEC = [30, 120, 300] as const;

/**
 * Signed markout for ONE fill measured at ONE later moment.
 *
 * The mid is the FILLED TOKEN's own midpoint. A resting BUY gains when that mid
 * rises, so its markout is (midNow − midAtFill). A SELL (an exit) gains when the
 * mid falls, so its sign is flipped. In both cases the convention holds:
 * negative ⇒ adverse, positive ⇒ favourable.
 */
export function signedMarkout(opts: {
  side: "BUY" | "SELL";
  midAtFill: number;
  midNow: number;
}): number {
  const raw = opts.midNow - opts.midAtFill;
  return opts.side === "SELL" ? -raw : raw;
}

/** Which horizon indices are due to sample NOW: elapsed past the horizon AND
 *  not already recorded. Pure — the caller passes age and the sampled flags. */
export function dueHorizons(ageSec: number, sampled: boolean[]): number[] {
  const due: number[] = [];
  for (let i = 0; i < MARKOUT_HORIZONS_SEC.length; i++) {
    if (!sampled[i] && ageSec >= MARKOUT_HORIZONS_SEC[i]) due.push(i);
  }
  return due;
}

/** True once every horizon has a recorded sample. */
export function allSampled(sampled: boolean[]): boolean {
  return sampled.length >= MARKOUT_HORIZONS_SEC.length &&
    MARKOUT_HORIZONS_SEC.every((_, i) => sampled[i]);
}

// ── Aggregation: "what is my toxicity?" ─────────────────────────────────────

export type MarkoutSample = { markout: number };

export type MarkoutSummary = {
  /** Number of finite samples. */
  n: number;
  /** Mean signed markout ($/share). Negative ⇒ fills are toxic on average. */
  meanMarkout: number;
  /** Fraction of fills worse than −threshold — the toxic-fill RATE. */
  toxicRate: number;
  /** Mean of ONLY the adverse fills — the size of a typical bad fill. */
  meanAdverse: number;
};

/**
 * Reduce a set of realized markouts to the three numbers that describe
 * toxicity. `toxicThreshold` is how far below zero counts as "picked off";
 * default is half a cent — half a tick on Polymarket's $0.01 grid.
 */
export function summarizeMarkouts(
  samples: MarkoutSample[],
  toxicThreshold = 0.005,
): MarkoutSummary {
  const vals = samples.map((s) => s.markout).filter((x) => Number.isFinite(x));
  const n = vals.length;
  if (n === 0) return { n: 0, meanMarkout: 0, toxicRate: 0, meanAdverse: 0 };
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  const adverse = vals.filter((x) => x < -toxicThreshold);
  const meanAdverse = adverse.length
    ? adverse.reduce((a, b) => a + b, 0) / adverse.length
    : 0;
  return {
    n,
    meanMarkout: +mean.toFixed(6),
    toxicRate: +(adverse.length / n).toFixed(4),
    meanAdverse: +meanAdverse.toFixed(6),
  };
}
