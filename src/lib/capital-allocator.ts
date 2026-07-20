// Adaptive capital allocation — pure math, no I/O.
//
// WHY THIS EXISTS
// ---------------
// Everything else in this engine decides by measurement: chooseQuoteDepth picks
// a price by EV, scoreMarket vetoes by measured competition and flow, and
// decideHedge chooses a repair by comparing dollar outcomes. Capital allocation
// was the last place still using flat constants — every pair got 10% of cash
// capped at a fixed dollar amount, and every wallet stopped at a fixed exposure
// number, regardless of how good or bad the opportunity was.
//
// Measured live: 230 reward markets available, 28 quoted, and 7.8% of capital
// deployed — while wallets sat on idle cash they were not allowed to use. A flat
// cap cannot tell a $2,000/day pool with thin competition apart from a $40/day
// pool with heavy competition, so it under-deploys into the good ones and
// over-deploys into the bad ones.
//
// WHAT DRIVES THE DECISION
// -----------------------
//   1. YIELD      — est. reward $/day per $ deployed, at OUR size, after the
//                   pro-rata dilution scoreMarket already computes. This is the
//                   only honest measure of whether capital belongs here.
//   2. HURDLE     — the yield below which the position is not worth its repair
//                   risk. Anchored to the same 25% APY reference scoreMarket
//                   already uses for its efficiency component.
//   3. INVENTORY  — assessInventory's NORMAL / WARN / EMERGENCY. This implements
//                   the spec directly: >5% of equity unhedged stops NEW exposure,
//                   >10% means hedge only.
//
// WHAT IS NOT NEGOTIABLE
// ----------------------
// The wallet's configured `exposure_limit` remains an ABSOLUTE ceiling. This
// module allocates adaptively *inside* the operator's stated risk envelope; it
// never widens it. Concentration and utilization bounds are hard-clamped too, so
// a mis-measured yield can shift capital between markets but can never breach
// the risk envelope.
import type { InventoryState } from "./adnre";

export type AllocatorConfig = {
  /** Reference APY at which a market earns full-size allocation. Matches the
   *  `efficiency` anchor in scoreMarket (apy / 0.25). */
  referenceApy: number;
  /** Minimum acceptable APY. Below this, capital stays out. */
  hurdleApy: number;
  /** Baseline share of equity per pair before quality scaling. */
  basePairFrac: number;
  /** Hard concentration cap: no single market may exceed this share of equity. */
  maxSinglePairFrac: number;
  /** Hard utilization cap: total deployed may never exceed this share of equity. */
  maxUtilization: number;
  /** Quality multiplier bounds applied to the baseline pair size. */
  minQualityMult: number;
  maxQualityMult: number;
  /** Utilization ceiling while inventory is WARN (freeze, don't unwind). */
  warnUtilization: number;
};

export const DEFAULT_ALLOCATOR_CONFIG: AllocatorConfig = {
  referenceApy: 0.25,
  hurdleApy: 0.05,
  basePairFrac: 0.1,
  maxSinglePairFrac: 0.2,
  maxUtilization: 0.85,
  minQualityMult: 0.5,
  maxQualityMult: 3,
  warnUtilization: 0,
};

export type AllocationDecision = {
  /** May we open a NEW pair in this market right now? */
  allow: boolean;
  /** Notional to deploy for this pair, in dollars. 0 when !allow. */
  pairNotionalUsd: number;
  /** Measured return on capital for this market, $/day per $ deployed. */
  yieldPerDollarDay: number;
  /** Annualized, for legibility in logs. */
  apy: number;
  /** Effective utilization ceiling right now (fraction of equity). */
  utilizationCap: number;
  /** Utilization already in use. */
  utilization: number;
  reason: string;
};

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/**
 * Decide whether — and how much — capital to deploy into one candidate market.
 *
 * `estDailyRewardUsd` must already be the honest, competition-diluted figure at
 * our planned size (scoreMarket.estDailyUsd / chooseQuoteDepth.estDailyUsd), not
 * the market's headline pool. Passing the raw pool would make every market look
 * infinitely attractive and defeat the entire point of this module.
 */
export function decideAllocation(opts: {
  equityUsd: number;
  cashAvailableUsd: number;
  /** Inventory at cost + cash reserved by resting orders. */
  deployedUsd: number;
  /** The operator's configured hard ceiling. Never exceeded. */
  exposureLimitUsd: number;
  inventoryState: InventoryState;
  /** Competition-diluted reward estimate at `referenceNotionalUsd`. */
  estDailyRewardUsd: number;
  /** The notional `estDailyRewardUsd` was estimated at. */
  referenceNotionalUsd: number;
  /** Venue minimum for one pair, in dollars. */
  minPairNotionalUsd: number;
  cfg?: Partial<AllocatorConfig>;
}): AllocationDecision {
  const cfg: AllocatorConfig = { ...DEFAULT_ALLOCATOR_CONFIG, ...opts.cfg };
  const equity = Math.max(0, opts.equityUsd);
  const deployed = Math.max(0, opts.deployedUsd);
  const utilization = equity > 0 ? deployed / equity : 1;

  // Yield at the size the estimate was made for.
  const refNotional = Math.max(1e-9, opts.referenceNotionalUsd);
  const yieldPerDollarDay = Math.max(0, opts.estDailyRewardUsd) / refNotional;
  const apy = yieldPerDollarDay * 365;

  const deny = (reason: string, utilizationCap: number): AllocationDecision => ({
    allow: false,
    pairNotionalUsd: 0,
    yieldPerDollarDay,
    apy,
    utilizationCap,
    utilization,
    reason,
  });

  // ── Inventory governor (spec: >5% WARN stop adding, >10% EMERGENCY hedge only)
  if (opts.inventoryState === "EMERGENCY") {
    return deny("EMERGENCY inventory — hedge only, no new capital", 0);
  }
  if (opts.inventoryState === "WARN") {
    return deny("WARN inventory — freeze new exposure until rebalanced", cfg.warnUtilization);
  }

  // ── Hurdle: capital must earn its keep, or it stays out.
  if (!(apy >= cfg.hurdleApy)) {
    return deny(
      `yield ${(apy * 100).toFixed(1)}% APY below the ${(cfg.hurdleApy * 100).toFixed(0)}% hurdle`,
      cfg.maxUtilization,
    );
  }

  // ── Utilization ceiling: the tighter of the adaptive cap and the operator's
  //    configured exposure_limit. The configured limit ALWAYS wins.
  const limitFrac = equity > 0 ? opts.exposureLimitUsd / equity : 0;
  const utilizationCap = Math.min(cfg.maxUtilization, limitFrac);
  if (utilization >= utilizationCap) {
    return deny(
      `utilization ${(utilization * 100).toFixed(0)}% at cap ` +
        `${(utilizationCap * 100).toFixed(0)}%` +
        (limitFrac < cfg.maxUtilization ? " (exposure_limit binding)" : ""),
      utilizationCap,
    );
  }

  // ── Size by quality: better yield earns more capital, up to hard bounds.
  const qualityMult = clamp(
    apy / Math.max(cfg.referenceApy, 1e-9),
    cfg.minQualityMult,
    cfg.maxQualityMult,
  );

  const headroomByUtilization = Math.max(0, utilizationCap * equity - deployed);
  const headroomByLimit = Math.max(0, opts.exposureLimitUsd - deployed);
  const concentrationCap = cfg.maxSinglePairFrac * equity;

  const pairNotionalUsd = Math.min(
    equity * cfg.basePairFrac * qualityMult,
    concentrationCap,
    headroomByUtilization,
    headroomByLimit,
    Math.max(0, opts.cashAvailableUsd),
  );

  if (!(pairNotionalUsd >= opts.minPairNotionalUsd)) {
    return deny(
      `room $${pairNotionalUsd.toFixed(0)} below venue minimum ` +
        `$${opts.minPairNotionalUsd.toFixed(0)}`,
      utilizationCap,
    );
  }

  return {
    allow: true,
    pairNotionalUsd: +pairNotionalUsd.toFixed(2),
    yieldPerDollarDay,
    apy,
    utilizationCap,
    utilization,
    reason:
      `${(apy * 100).toFixed(0)}% APY (×${qualityMult.toFixed(2)} quality) — ` +
      `deploy $${pairNotionalUsd.toFixed(0)}, utilization ` +
      `${(utilization * 100).toFixed(0)}%→${(((deployed + pairNotionalUsd) / Math.max(equity, 1e-9)) * 100).toFixed(0)}% ` +
      `of ${(utilizationCap * 100).toFixed(0)}% cap`,
  };
}
