// Strategy Engine — the delta-neutral inventory policy as a pure planner.
//
// One question, answered deterministically: "I hold a one-sided position;
// what is the single best next action?" The priority order is exactly the
// production policy the paper tick enforces, extracted so backtests, live
// trading and tests share one brain:
//
//   1. TAKER_HEAL  — complete the set NOW if it still costs < $1.00 total.
//                    The only exit that LOCKS a profit; always preferred.
//   2. REST_HEDGE  — otherwise keep a resting bid on the missing side, capped
//                    so a fill still completes the set under $1.00. Fills on
//                    mean reversion — profit again.
//   3. HOLD        — inside the grace window with the hedge resting. Measured
//                    median time-to-fill is hours; zero grace made the hedge
//                    mathematically impossible and turned every fill into a
//                    guaranteed same-tick loss.
//   4. FLATTEN     — grace expired or the hard stop hit. Realize the BOUNDED
//                    loss. "Never lose" on a single leg does not exist; bounded
//                    is the strongest promise market physics allow.
//
// Pure data-in, data-out: no DB, no fetch, no clock.
import { floorToTick } from "@/lib/market-data.server";
import type { OrphanPlan, StrategyEngine } from "./types";

export type StrategyConfig = {
  /** A completed set must cost strictly less than this (never-lose ceiling). */
  setNeverLoseMax: number;
  /** How long to nurse an orphan while the resting hedge waits. */
  orphanGraceMs: number;
  /** Flatten immediately if the orphan's bid falls this far below cost. */
  orphanStopLoss: number;
};

export const DEFAULT_STRATEGY_CONFIG: StrategyConfig = {
  setNeverLoseMax: 0.999,
  orphanGraceMs: 45 * 60_000,
  orphanStopLoss: 0.04,
};

export function createStrategyEngine(
  cfg: StrategyConfig = DEFAULT_STRATEGY_CONFIG,
): StrategyEngine {
  return {
    planOrphan(a): OrphanPlan {
      const avg = a.orphanAvgPrice;

      // 1) Heal at market if the completed set is still strictly under $1.
      if (a.missingAsk != null && a.missingAsk > 0 && a.missingAsk < 0.99) {
        const setCost = avg + a.missingAsk;
        const cashNeeded = a.missingAsk * a.orphanQty;
        if (setCost < cfg.setNeverLoseMax && cashNeeded <= a.cashAvailable + 1e-9) {
          return { action: "TAKER_HEAL", price: a.missingAsk, qty: a.orphanQty };
        }
      }

      // 2) Make sure the resting hedge exists, priced so healing stays a win.
      const needQty = +(a.orphanQty - a.restingHedgeQty).toFixed(2);
      if (needQty >= 1 && a.missingBid != null && a.missingBid > 0 && a.tick > 0) {
        const cap = cfg.setNeverLoseMax - avg - a.tick;
        const target = floorToTick(Math.min(a.missingBid, cap), a.tick);
        if (cap > 0 && target >= a.tick) {
          return { action: "REST_HEDGE", price: target, qty: needQty };
        }
      }

      // 3/4) Hold inside the grace window unless the stop is hit.
      if (a.orphanBid == null || !(a.orphanBid > 0)) {
        // No bid: cannot flatten honestly; do not pretend otherwise.
        return { action: "HOLD", reason: "no bid to flatten into — stuck, monitoring" };
      }
      const stopHit = a.orphanBid <= avg - cfg.orphanStopLoss + 1e-9;
      if (stopHit) return { action: "FLATTEN", reason: "stop-loss" };
      if (a.orphanAgeMs < cfg.orphanGraceMs) {
        return { action: "HOLD", reason: "hedge resting; inside grace window" };
      }
      return { action: "FLATTEN", reason: "grace-expired" };
    },
  };
}
