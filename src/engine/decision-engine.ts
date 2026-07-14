// Decision Engine — KEEP / REPLACE / RETREAT as pure data-in, data-out logic.
//
// These are the exact production rules the paper tick enforces, consolidated
// into one reusable module so research code, live trading and tests all reason
// with the SAME brain. Defaults are the tick's production values; every
// threshold is injectable for experiments.
//
// Design rule: this module never touches a database, a socket, or a clock — the
// caller measures the world and passes numbers in. That is what makes it
// trivially testable and reusable in a backtester.
import type { DecisionEngine, OrderDecision, PairDecision } from "./types";

export type DecisionConfig = {
  /** Re-centre when an order drifts past this fraction of the reward band.
   *  At 0.8 the official quadratic score has decayed to (1−0.8)² = 4% of max —
   *  effectively dead — while pulling any earlier burns queue priority. */
  bandExitFraction: number;
  /** Predictive retreat: one leg expected to fill within this many minutes… */
  retreatHotEtaMin: number;
  /** …while the other is at least this far away (or unreachable) = predicted
   *  ONE-SIDED (adverse) fill → pull the pair before the orphan exists. */
  retreatSafeEtaMin: number;
};

export const DEFAULT_DECISION_CONFIG: DecisionConfig = {
  bandExitFraction: 0.8,
  retreatHotEtaMin: 10,
  retreatSafeEtaMin: 60,
};

export function createDecisionEngine(
  cfg: DecisionConfig = DEFAULT_DECISION_CONFIG,
): DecisionEngine {
  return {
    decideOrder({ ageMs, ttlMs, priceDistFromMid, rewardBand }): OrderDecision {
      // Eligibility first: an order outside the reward band earns ~nothing and
      // must be re-centred no matter how young it is.
      if (rewardBand > 0 && priceDistFromMid > rewardBand * cfg.bandExitFraction) {
        return {
          action: "REPLACE",
          reason: `drifted out of reward band (${(priceDistFromMid * 100).toFixed(1)}c > ${(
            rewardBand * cfg.bandExitFraction * 100
          ).toFixed(1)}c) — earning ~0`,
        };
      }
      // Then staleness. TTL is hours, not minutes: median time-to-fill at the
      // touch was measured at ~9h, and every cancel forfeits queue priority.
      if (ageMs > ttlMs) {
        return { action: "REPLACE", reason: "TTL expired" };
      }
      return { action: "KEEP", reason: "in band, earning" };
    },

    decidePair({ etaYesMin, etaNoMin }): PairDecision {
      const hot = Math.min(etaYesMin, etaNoMin);
      const cold = Math.max(etaYesMin, etaNoMin);
      const oneSided =
        hot < cfg.retreatHotEtaMin &&
        (!Number.isFinite(cold) || cold > cfg.retreatSafeEtaMin);
      if (oneSided) {
        return {
          action: "RETREAT",
          reason: `predicted one-sided fill in ~${hot.toFixed(1)}min (other leg ${
            Number.isFinite(cold) ? `${cold.toFixed(0)}min` : "∞"
          })`,
          etaHotMin: hot,
        };
      }
      // Both legs imminent is NOT one-sided — that's a paired fill at < $1/set,
      // which is the profitable outcome. Never retreat from it.
      return { action: "KEEP", reason: "no one-sided fill predicted", etaHotMin: hot };
    },
  };
}
