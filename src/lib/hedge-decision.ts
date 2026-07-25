// Post-fill hedge brain — pure math, no I/O.
//
// WHY THIS EXISTS
// ---------------
// When one leg of a delta-neutral pair fills, the other leg is an orphan and the
// wallet is directional. The engine must decide, continuously: wait briefly for
// the opposite leg to fill, or hedge now — and it must stop deliberating entirely
// once inventory risk breaches its limits.
//
// The previous rule priced the hedge at `SET_NEVER_LOSE_MAX - avg - tick`, i.e.
// it insisted the COMPLETED SET still cost under $1.00. That invariant is only
// guaranteeable at ENTRY, while both legs are unfilled and we control both prices.
// Once a leg fills, `avg` is SUNK, and the constraint's feasible set can be empty:
// the orphan exists precisely BECAUSE the market moved, and that same move pushed
// the other leg above the cap. The hedge then rests below the entire book, matches
// zero taker prints, and never fills — which is the bug this module fixes.
//
// The right post-fill question is not "is completing the set profitable" (usually
// it is not) but "is completing the set CHEAPER THAN THE EXIT WE ALREADY ACCEPT".
//
// THE PARITY BOUND
// ----------------
// Hold `q` shares of the orphan at cost `a`; orphan best bid `bOrphan`.
//     FLATTEN   P&L = (bOrphan - a) * q
//     HEDGE @ p P&L = (1 - a - p) * q        (a complete set redeems for $1.00)
// These are equal at  p = 1 - bOrphan.
//
// For complementary binary tokens, buying the complement at its ask and selling
// the orphan at its bid are THE SAME TRADE. Parity is the no-arbitrage identity
// between the two books, not a heuristic. Any hedge at or below it is provably no
// worse than flattening — an action the engine already takes unconditionally at
// grace expiry — so it introduces ZERO new loss versus today's worst case, while
// additionally removing path risk, stop-loss exposure, the post-stop market
// cooldown, and the WARN/EMERGENCY state that blocks all new entries.
//
// The existing stop-loss budget also self-enforces here: the engine already exits
// when `bOrphan <= a - ORPHAN_STOP_LOSS`, so while it is still holding we have
// `1 - bOrphan < 1 - a + ORPHAN_STOP_LOSS`. The set therefore cannot cost more
// than $1.04 in normal operation — the same 4c/share the flatten path already
// spends. `hardMaxSetLossPerShare` is a backstop for BOOK GAPS only.
import { assessInventory, type InventoryAssessment } from "./adnre";
import { expectedFillMinutes, flowPerMinute, tapeDrift } from "./quote-strategy";
import { queueAheadOf } from "./paper-matcher.server";
import { fillProbabilities } from "@/engine/master-decision";
import { orderScore, qNormal, REWARD_SCALING_C } from "./reward-engine";
import { floorToTick } from "./market-data.server";
import type { LiveBook, LiveBookRow, TradePrint } from "./market-data.server";

export type HedgeAction = "WAIT" | "HEDGE_TAKER" | "HEDGE_RESTING" | "REDUCE" | "FLATTEN";

// ── Complete-set economics ──────────────────────────────────────────────────

/** What 1 YES + 1 NO is worth. A contract guarantee, not a market price: the CTF
 *  merge pays exactly this at any time, and resolution pays exactly this too. */
export const SET_REDEEM_VALUE = 1.0;

export type SetExit = "MERGE" | "SELL" | "HOLD";

/**
 * Decide what to do with a COMPLETE set (equal YES and NO quantity).
 *
 * The set is worth exactly $1.00 whichever way the market resolves, and can be
 * merged for exactly $1.00 at any moment. So the book is only relevant when it
 * pays MORE than that — otherwise selling is strictly worse than merging.
 *
 * This exists because the engine used to flatten any set costing >= $0.999 into
 * the bid "because it can lose at settlement". An equal-quantity set cannot lose
 * at settlement. That rule dumped break-even sets for a measured -$4.20 on a set
 * that cost exactly $1.000.
 *
 *   buyPerSet  — what we paid per set (yesAvg + noAvg). SUNK; it never affects
 *                which exit is best, only how much profit or loss is already
 *                locked in. A set bought above $1.00 still merges for $1.00.
 *   sellPerSet — what the book would pay per set right now (yesBid + noBid).
 */
export function decideSetExit(opts: {
  buyPerSet: number;
  sellPerSet: number;
  /** Per-leg taker fee rate; both legs are charged when selling. */
  feeRate?: number;
  /** Farm rewards while the set is young — it is not going anywhere. */
  holdYet?: boolean;
}): { action: SetExit; reason: string; netSell: number } {
  const feeRate = opts.feeRate ?? 0.001;
  const netSell = opts.sellPerSet * (1 - 2 * feeRate);

  if (netSell > SET_REDEEM_VALUE + 1e-9) {
    return {
      action: "SELL",
      netSell,
      reason:
        `book pays $${netSell.toFixed(4)}/set net of fees, above the ` +
        `$${SET_REDEEM_VALUE.toFixed(2)} merge value — genuine arbitrage`,
    };
  }
  if (opts.holdYet) {
    return {
      action: "HOLD",
      netSell,
      reason: "young pair — farm rewards; set value is fixed at $1.00 regardless",
    };
  }
  return {
    action: "MERGE",
    netSell,
    reason:
      `merge for $${SET_REDEEM_VALUE.toFixed(2)}/set — book only pays ` +
      `$${netSell.toFixed(4)} net (cost $${opts.buyPerSet.toFixed(3)})`,
  };
}

/**
 * Should a COMPLETE set keep sitting, or merge now?
 *
 * A complete set is worth exactly $1.00 and cannot appreciate, so "wait for a
 * better price" is not a reason to hold — there is no price. The ONLY defensible
 * reason is that the position still EARNS more than the capital would earn if it
 * were freed and redeployed.
 *
 * What it earns is the MARGINAL reward of continuing to hold, and on Polymarket
 * that is ZERO: rewards accrue to orders RESTING on the book with unfilled size
 * (see the PHASE 3 accrual, which selects side=BUY / status Open|PartiallyFilled
 * and skips anything with `size - filled ≈ 0`). A completed set has no such size.
 * Any other ladder rungs still resting in the same market keep earning whether or
 * not THIS set is merged, so they are not attributable to holding it.
 *
 * Hence the honest arithmetic below almost always says MERGE — which is the
 * point: it replaces a fixed timer that assumed a reward that never arrives. The
 * `rewardUsdPerDay` input stays explicit so the rule remains correct if that ever
 * changes (a venue that paid on inventory, say).
 */
export function shouldHoldSet(opts: {
  /** MARGINAL $/day this set earns by continuing to sit. Completed set ⇒ 0. */
  rewardUsdPerDay: number;
  /** Capital locked in the set (buyPerSet × sets). */
  capitalUsd: number;
  /** Opportunity cost of that capital, as a per-day fraction. */
  capitalCostPerDay: number;
  /** Edge the hold must beat before the exposure is worth it. Default $0. */
  marginUsdPerDay?: number;
}): { hold: boolean; carryUsdPerDay: number; reason: string } {
  const carry = Math.max(0, opts.capitalUsd) * Math.max(0, opts.capitalCostPerDay);
  const margin = opts.marginUsdPerDay ?? 0;
  const reward = Math.max(0, opts.rewardUsdPerDay);
  const hold = reward > carry + margin;
  return {
    hold,
    carryUsdPerDay: +carry.toFixed(6),
    reason: hold
      ? `hold: earns $${reward.toFixed(4)}/day vs $${carry.toFixed(4)}/day carry on ` +
        `$${opts.capitalUsd.toFixed(2)} locked`
      : `merge: earns $${reward.toFixed(4)}/day, below the $${carry.toFixed(4)}/day carry on ` +
        `$${opts.capitalUsd.toFixed(2)} locked — free the capital`,
  };
}

// ── Orphan exit: limit-sell, not market-dump ────────────────────────────────

export type OrphanExit = "LIMIT_SELL" | "HOLD_SELL" | "MARKET_FLATTEN" | "PROFIT_TAKE";

/**
 * Bounded-risk controls for a lone (orphan) leg.
 *
 * "Rest a sell at cost and wait" is the right FIRST answer, but it is not a
 * complete one: if the market never comes back, waiting forever converts a small
 * capped loss into an open-ended one while the capital earns nothing. Each field
 * below closes one of those escape hatches. All are optional — an omitted field
 * simply leaves that control inactive, so callers adopt them one at a time.
 */
export type OrphanRiskControls = {
  /** Shares held — required for the dollar-denominated loss cap. */
  qty?: number;
  /** How long this orphan has been open. */
  ageMs?: number;
  /** Force a bounded exit once the leg has been held this long. */
  maxHoldMs?: number;
  /** Force a bounded exit once unrealized loss reaches this many DOLLARS.
   *  Complements `hardStopUsd`, which is per-share and therefore size-blind. */
  maxUnrealizedLossUsd?: number;
  /** Time until the market resolves. Requires a market end-date, which the
   *  markets table does not store yet — leave undefined until it does. */
  msToResolution?: number;
  /** Exit when resolution is nearer than this. */
  resolutionExitMs?: number;
  /** Realized volatility (see getVolatility). Tightens the stop when elevated. */
  sigma?: number;
  /** Sigma at which the stop tightens by the full `volTightenMax`. */
  volRefSigma?: number;
  /** Largest fraction the stop may tighten under high vol (0..1). Default 0.5. */
  volTightenMax?: number;
};

/**
 * Decide HOW to exit a lone orphan leg when the hedge-into-a-set path has not
 * completed it.
 *
 * A market-sell at the bid realizes the spread as a certain loss on every exit —
 * that is what was dumping money right after each fill. Instead:
 *
 *   PROFIT_TAKE     the bid has risen a clear margin ABOVE cost — the orphan is
 *                   in profit. Sell INTO the bid now (taker) to LOCK the gain and
 *                   go flat, rather than resting at the ask and risking the market
 *                   reverting before the passive sell fills. A directional leg you
 *                   did not want, exited at a win, is a strict good.
 *   LIMIT_SELL      rest a MAKER sell at max(cost, ask). It crosses no spread and
 *                   can only fill at or above cost, so it NEVER realizes a loss.
 *   HOLD_SELL       such a sell is already resting — wait for it (or for the
 *                   parallel hedge to complete the set and merge for $1.00).
 *   MARKET_FLATTEN  LAST RESORT ONLY. The bid has fallen a hard-stop distance
 *                   below cost — the orphan is a runaway. Cap the loss now rather
 *                   than let a directional position ride toward zero.
 *
 * The irreducible tradeoff, stated honestly: a limit-sell at cost cannot
 * guarantee BOTH "never sell at a loss" AND "bounded loss". If the market runs
 * and never comes back, the limit never fills. `hardStopUsd` is the width of the
 * loss we are willing to eat before the circuit breaker converts the position to
 * a certain, capped loss. Wider = fewer realized losses but larger tails; this is
 * the knob, and in fast/trending markets it should be tighter.
 */
export function decideOrphanExit(opts: {
  costBasis: number;
  bestBid: number;
  bestAsk: number;
  tick: number;
  /** Circuit-breaker distance below cost. Beyond it, cap the loss with a market sell. */
  hardStopUsd: number;
  /** True when a maker SELL for this orphan is already resting on the book. */
  restingSellExists: boolean;
  /** Take profit into the bid once it sits at least this far ABOVE cost — clears
   *  the taker fee with margin, and only ever realizes a WIN. Default $0.005. */
  profitTakeBufferUsd?: number;
  /** The resting maker exit (LIMIT_SELL) floors at cost + this margin per share,
   *  so a passive fill is a real profit, not a break-even round trip. Default 0
   *  (rest exactly at cost — the historical behaviour). */
  minProfitPerShare?: number;
  /** Bounded-risk controls. Each is independent and inactive when omitted. */
  risk?: OrphanRiskControls;
}): { action: OrphanExit; price: number; reason: string } {
  const { costBasis, bestBid, bestAsk, tick, hardStopUsd, restingSellExists } = opts;
  const profitBuffer = opts.profitTakeBufferUsd ?? 0.005;
  const risk = opts.risk ?? {};

  // Volatility-tightened stop. A fast book can run straight THROUGH a wide stop
  // between two ticks, so the stop shrinks as realized vol rises — at or above
  // `volRefSigma` it tightens by the full `volTightenMax`. No sigma ⇒ unchanged.
  const volTightenMax = Math.max(0, Math.min(1, risk.volTightenMax ?? 0.5));
  const volFactor =
    risk.sigma != null && risk.volRefSigma != null && risk.volRefSigma > 0
      ? Math.min(1, Math.max(0, risk.sigma) / risk.volRefSigma)
      : 0;
  const effectiveStop = hardStopUsd * (1 - volTightenMax * volFactor);

  // ── 1. PROFIT first — a clear win is taken whatever else is true ───────────
  // (Any forced exit below would sell into this same bid anyway; taking it here
  // books it as the win it is.)
  if (bestBid >= costBasis + profitBuffer) {
    return {
      action: "PROFIT_TAKE",
      price: bestBid,
      reason:
        `bid $${bestBid.toFixed(3)} ≥ cost $${costBasis.toFixed(3)} + $${profitBuffer.toFixed(3)} ` +
        `— lock the profit into the bid and flatten (never reverts on us)`,
    };
  }

  // ── 2. FORCED EXITS — bound the damage of a leg that is not coming back ────
  // Holding forever is NOT a risk control: each rule below converts an open-ended
  // directional exposure into a certain, bounded one. All sell into the bid.
  const flatten = (reason: string) =>
    ({ action: "MARKET_FLATTEN" as const, price: bestBid, reason });

  // 2a. Runaway: the position moved a (vol-adjusted) stop-width against us. A
  //     limit-sell at cost cannot fill here — the market left it behind.
  if (bestBid > 0 && bestBid <= costBasis - effectiveStop + 1e-9) {
    return flatten(
      `runaway: bid $${bestBid.toFixed(3)} is ≥$${effectiveStop.toFixed(3)} below cost ` +
        `$${costBasis.toFixed(3)}` +
        (volFactor > 0 ? ` (stop tightened ${(volTightenMax * volFactor * 100).toFixed(0)}% by vol)` : "") +
        ` — cap the loss (circuit breaker)`,
    );
  }

  // 2b. Dollar loss cap. `hardStopUsd` is PER SHARE and so ignores size: a large
  //     leg can blow the per-event budget long before the per-share stop trips.
  if (risk.qty != null && risk.maxUnrealizedLossUsd != null && bestBid > 0) {
    const unrealized = (costBasis - bestBid) * risk.qty;
    if (unrealized >= risk.maxUnrealizedLossUsd) {
      return flatten(
        `unrealized loss $${unrealized.toFixed(2)} on ${risk.qty} sh reached the ` +
          `$${risk.maxUnrealizedLossUsd.toFixed(2)} per-event budget — cap it`,
      );
    }
  }

  // 2c. Resolution proximity. A lone leg that settles is a 0-or-1 gamble, which is
  //     the opposite of what a delta-neutral maker is here to do.
  if (
    risk.msToResolution != null &&
    risk.resolutionExitMs != null &&
    risk.msToResolution <= risk.resolutionExitMs
  ) {
    return flatten(
      `resolution in ${Math.round(risk.msToResolution / 60_000)}min — a lone leg must ` +
        `not ride into settlement (0-or-1 gamble)`,
    );
  }

  // 2d. Max hold. Capital parked in a directional leg earns nothing and its tail
  //     only fattens with time; past the budget, take the bounded exit.
  if (risk.ageMs != null && risk.maxHoldMs != null && risk.ageMs >= risk.maxHoldMs) {
    return flatten(
      `held ${Math.round(risk.ageMs / 60_000)}min ≥ max ${Math.round(risk.maxHoldMs / 60_000)}min ` +
        `— stop waiting for a recovery that has not come`,
    );
  }

  // ── 3. Otherwise rest a maker SELL that never realizes a loss ──────────────
  // at cost, or at the ask
  // if the ask is already above cost (free money). Must be a valid resting ask
  // (strictly above the current bid).
  const exitFloor = costBasis + Math.max(0, opts.minProfitPerShare ?? 0);
  const floorAsk = bestAsk > 0 ? bestAsk : exitFloor;
  let sellPrice = Math.max(exitFloor, floorAsk);
  if (sellPrice <= bestBid) sellPrice = bestBid + tick;

  if (restingSellExists) {
    return {
      action: "HOLD_SELL",
      price: sellPrice,
      reason: `limit-sell already resting ≥ cost $${costBasis.toFixed(3)} — wait (no loss taken)`,
    };
  }
  return {
    action: "LIMIT_SELL",
    price: sellPrice,
    reason:
      `rest maker SELL @ $${sellPrice.toFixed(3)} (≥ cost $${costBasis.toFixed(3)}) — ` +
      `never crosses the spread, only fills at break-even or better`,
  };
}

export type HedgeConfig = {
  /** Hard ceiling on deliberation. Past this the engine MUST act. */
  maxWaitMs: number;
  /** Gap backstop only — parity normally binds first. */
  hardMaxSetLossPerShare: number;
  /** Profit the completed set must still CLEAR, per share. The hedge may only
   *  complete a set for at most (1 − this). 0 ⇒ break-even completions allowed
   *  (a set landing at exactly $1.00 earns nothing); 0.02 ⇒ every completion must
   *  leave ≥2¢/set. Raising it turns marginal completions into orphans instead,
   *  which is only safe because the orphan path has its own bounded-risk controls. */
  minSetProfitPerShare: number;
  /** Stop + flatten slip, for modelling the no-fill outcome. */
  worstFlattenLossPerShare: number;
  /** ABSOLUTE $ cap on unhedged notional (strategy_settings.max_inventory_usdc). */
  maxInventoryUsd: number;
  warnFrac: number;
  emergencyFrac: number;
  /** Edge (as a fraction of worst-case flatten loss) WAIT must beat under WARN. */
  warnEdgeFrac: number;
  /** Weight on the unmeasured-gap carry charge, as a fraction of the stop budget. */
  inventoryCarryFraction: number;
  driftWindowMs: number;
  /** Tick improvements above bestBid to evaluate for the resting hedge. */
  restLadderTicks: number;
  snapshotsPerMinute: number;
};

export const DEFAULT_HEDGE_CONFIG: HedgeConfig = {
  // HEDGE CHECK ONLY — how long a one-sided fill may wait for the opposite leg
  // before the engine must take the cheaper of (cross now) / (sell back). This is
  // NOT the orphan's lifetime: once this expires the orphan path takes over with
  // its own budget (ORPHAN_MAX_HOLD_MS, rest-at-cost, profit-take).
  //
  // 5s = one tick (PAPER_TICK_INTERVAL_SEC), the floor this architecture can
  // actually honour — the engine cannot react faster than it wakes. The practical
  // effect is that passive resting hedges stop being viable (5s is far too short
  // to fill one), so the decision collapses to "cross or sell back, whichever is
  // cheaper", which is exactly the intent.
  maxWaitMs: 5_000,
  // SAFE BY DEFAULT: zero gap backstop ⇒ maxSetCost ≤ $1.00. The old default of
  // 0.1 let a hedge complete a set for up to $1.10, which is exactly how the
  // measured −$9.99 (set $1.065) and −$4.00 (set $1.020) losses were booked. A
  // caller that wants to overpay must now say so explicitly; nobody inherits it.
  hardMaxSetLossPerShare: 0,
  minSetProfitPerShare: 0,
  // Must match the REAL circuit breaker (ORPHAN_HARD_STOP = 0.10 in paper-tick).
  // At 0.05 the EV model priced the no-fill branch at half its true cost, so
  // "wait" always looked better than it was — a systematic bias toward holding a
  // leg that is running away. The model and the stop have to be the same number.
  worstFlattenLossPerShare: 0.1,
  maxInventoryUsd: 2000,
  warnFrac: 0.05,
  emergencyFrac: 0.1,
  warnEdgeFrac: 0.2,
  inventoryCarryFraction: 0.25,
  // The drift is divided by the window to get a per-minute rate, so a LONG window
  // dilutes exactly the moves that matter: a 10c adverse move over the last 2
  // minutes became 10/60 = 0.17c/min on the old 1h window — invisible to a
  // decision taken within 30 seconds. 10 minutes keeps recent, sharp moves sharp.
  // (Longer term this should be replaced by the 60s sweep-vs-trend flow features
  // once markout data has validated them — see sweep-vs-trend.ts.)
  driftWindowMs: 10 * 60_000,
  restLadderTicks: 3,
  snapshotsPerMinute: 1,
};

export type HedgeDecisionInput = {
  orphan: {
    outcome: "YES" | "NO";
    tokenId: string;
    qty: number;
    avgPrice: number;
    ageMs: number;
  };
  bookOrphan: LiveBook;
  bookMissing: LiveBook;
  missingTokenId: string;
  tick: number;
  trades: TradePrint[];
  /** Wallet-level totals, for assessInventory. */
  inventory: { yesValueUsd: number; noValueUsd: number; equityUsd: number };
  cashUsd: number;
  /** Omitted => rewardWhileWaiting = 0 (conservative). */
  reward?: {
    poolUsdPerDay: number;
    maxSpread: number;
    minSize: number;
    competingQMin: number;
  };
  /** True when a hedge is ALREADY resting at/near the chosen price. */
  hedgeAlreadyResting?: boolean;
  nowMs?: number;
};

export type RestCandidate = { price: number; pFill: number; ev: number };

export type HedgeDecision = {
  action: HedgeAction;
  /** HEDGE_*: buy price on the missing side. REDUCE/FLATTEN: the bid we sell into. */
  price?: number;
  /** HEDGE_*: shares to buy. REDUCE/FLATTEN: shares to sell. */
  qty?: number;
  /** Ceiling the caller MUST enforce on any hedge purchase. Replaces `cap`. */
  maxHedgePrice: number;
  /** avgPrice + maxHedgePrice. Replaces `setCap` in the taker-heal gate. */
  maxSetCost: number;
  reason: string;
  /** True when inventory limits or the wait ceiling short-circuited the EV compare. */
  forced: boolean;
  inventory: InventoryAssessment;
  ev: {
    taker: number;
    wait: number;
    flatten: number;
    best: number;
    pFill: number;
    expectedFillMinutes: number;
    queueAhead: number;
    flowPerMin: number;
    askVwap: number;
    rewardWhileWaitingUsd: number;
    adverseDriftPerShare: number;
    inventoryCarryUsd: number;
    restCandidates: RestCandidate[];
  };
};

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** VWAP to fill `qty` by walking book levels. Infinity when the side is too thin —
 *  the honest answer, and the one that stops the taker branch inventing a fill
 *  that the book cannot actually provide. */
export function vwapToFill(levels: LiveBookRow[], qty: number): number {
  if (!(qty > 0)) return Infinity;
  let remaining = qty;
  let cost = 0;
  for (const lvl of levels) {
    if (remaining <= 1e-9) break;
    const take = Math.min(remaining, lvl.size);
    cost += take * lvl.price;
    remaining -= take;
  }
  if (remaining > 1e-9) return Infinity; // not enough depth to complete the clip
  return cost / qty;
}

/**
 * Decide what to do with a one-sided (orphan) position.
 *
 * Implements, in order:
 *   1. Inventory assessment (continuous risk, plus the hard limits).
 *   2. SHORT-CIRCUIT on EMERGENCY or on the wait ceiling — no deliberation.
 *   3. Otherwise compare EV(wait) vs EV(cross now) vs EV(flatten) and take the max.
 *
 * Ties go to the CERTAIN branch over the uncertain one, mirroring
 * chooseQuoteDepth's "ties go deeper (safer)" convention.
 */
export function decideHedge(
  input: HedgeDecisionInput,
  cfgIn: Partial<HedgeConfig> = {},
): HedgeDecision {
  const cfg: HedgeConfig = { ...DEFAULT_HEDGE_CONFIG, ...cfgIn };
  const now = input.nowMs ?? Date.now();
  const { orphan, bookOrphan, bookMissing, tick } = input;

  const q = Math.max(0, orphan.qty);
  const a = Math.max(0, orphan.avgPrice);
  const bOrph = Math.max(0, bookOrphan.bestBid);

  // ── The ceiling (see the parity derivation in the module header) ───────────
  const parityCap = 1 - bOrph;
  const gapBackstop = 1 - a + cfg.hardMaxSetLossPerShare - cfg.minSetProfitPerShare;
  const maxHedgePrice = Math.min(parityCap, gapBackstop, 1 - tick);
  const maxSetCost = a + maxHedgePrice;

  // ── Inventory: continuous stress + the two hard limits ────────────────────
  const inventory = assessInventory({
    yesValueUsd: input.inventory.yesValueUsd,
    noValueUsd: input.inventory.noValueUsd,
    equityUsd: input.inventory.equityUsd,
    warnFrac: cfg.warnFrac,
    emergencyFrac: cfg.emergencyFrac,
  });
  const unhedgedUsd = q * a;
  const hardBreach = unhedgedUsd > cfg.maxInventoryUsd;

  // ── Branch 1: HEDGE_TAKER — cross the missing side now. Certain. ──────────
  const askVwap = vwapToFill(bookMissing.asks, q);
  const evTaker = Number.isFinite(askVwap) ? (1 - a - askVwap) * q : -Infinity;
  const takerAffordable = Number.isFinite(askVwap) && askVwap * q <= input.cashUsd + 1e-9;
  const takerAllowed = Number.isFinite(askVwap) && askVwap <= maxHedgePrice + 1e-9;
  const takerFeasible = takerAffordable && takerAllowed;

  // Partial hedge when cash is short — hedge what we can, flatten the rest.
  const affordableQty = Number.isFinite(askVwap)
    ? Math.floor(input.cashUsd / Math.max(askVwap, 1e-9))
    : 0;

  // ── Branch 3: FLATTEN — sell the orphan into its own bid. Certain. ────────
  const orphanBidVwap = vwapToFill(bookOrphan.bids, q);
  const flattenPrice = Number.isFinite(orphanBidVwap) ? orphanBidVwap : bOrph;
  const evFlatten = (flattenPrice - a) * q;

  // ── Branch 2: WAIT / HEDGE_RESTING — rest at r and hope it fills ──────────
  //
  // Horizon is the REMAINING wait budget, not the legacy grace window: the
  // engine has committed to acting within `maxWaitMs`, so that is the only
  // window in which a resting hedge can actually save us the spread.
  const waitBudgetMs = Math.max(0, cfg.maxWaitMs - orphan.ageMs);
  const waitMin = waitBudgetMs / 60_000;

  // Adverse drift on the ORPHAN leg over the horizon. Only adverse moves are
  // credited: a favourable move is the case where the hedge fills anyway, so
  // counting it in the no-fill branch would double-count. A null drift (tape too
  // thin to judge) contributes zero — silence is not evidence of a trend.
  const driftRaw = tapeDrift(input.trades, orphan.tokenId, cfg.driftWindowMs, now);
  const driftPerMin = driftRaw == null ? 0 : driftRaw / (cfg.driftWindowMs / 60_000);
  const adverseDriftPerShare = Math.max(
    Math.min(0, driftPerMin * waitMin),
    -cfg.worstFlattenLossPerShare,
  );
  // The stop-loss is the floor on how bad the no-fill exit can get.
  const bFuture = Math.max(a - cfg.worstFlattenLossPerShare, bOrph + adverseDriftPerShare);
  const evNoFill = Math.max((bFuture - a) * q, Number.isFinite(askVwap) ? evTaker : -Infinity);

  // Carry charge for unmeasured gap risk — the tape can be silent right up to a
  // jump, which the drift term structurally cannot see. Scales with how stressed
  // inventory already is, so risk bites CONTINUOUSLY rather than only at a
  // threshold. Deliberately modest; it overlaps mildly with the drift term.
  const invStress = 1 + inventory.fracOfEquity / Math.max(cfg.warnFrac, 1e-9);
  const carryPerShareMin =
    (cfg.inventoryCarryFraction * cfg.worstFlattenLossPerShare) /
    Math.max(cfg.maxWaitMs / 60_000, 1e-9);

  const restCandidates: RestCandidate[] = [];
  let bestRest: { price: number; ev: number; pFill: number; eta: number; queue: number; flow: number } | null =
    null;

  for (let k = 0; k <= cfg.restLadderTicks; k++) {
    const raw = Math.min(bookMissing.bestBid + k * tick, maxHedgePrice);
    const r = floorToTick(raw, tick);
    if (!(r > 0) || r >= bookMissing.bestAsk) continue; // never cross with a maker order
    if (r > maxHedgePrice + 1e-9) continue;
    if (r * q > input.cashUsd + 1e-9) continue; // cannot fund this hedge

    const queue = queueAheadOf(bookMissing, "BUY", r);
    const flow = flowPerMinute(input.trades, input.missingTokenId, "BUY", r, now);
    const eta = expectedFillMinutes(queue, flow);
    // fullWithinTtl, NOT partial: a partially filled hedge is still an orphan.
    const pFill = fillProbabilities({
      queueAhead: queue,
      sizeRemaining: q,
      flowPerMin: flow,
      ttlRemainingMin: waitMin,
      snapshotsPerMinute: cfg.snapshotsPerMinute,
    }).fullWithinTtl;

    // Reward earned while the hedge rests. A lone hedge is ONE-SIDED liquidity,
    // so it scores at 1/c. Over a 30s horizon this is deliberately tiny — the
    // wait branch must be justified by price improvement, not by rewards.
    let rewardWait = 0;
    if (input.reward && q >= input.reward.minSize) {
      const dist = Math.abs(bookMissing.midpoint - r);
      const sHedge = (orderScore(input.reward.maxSpread, dist) * q) / REWARD_SCALING_C;
      const share = qNormal(sHedge, input.reward.competingQMin);
      const lifetimeMin = Math.min(waitMin, Number.isFinite(eta) ? eta : waitMin);
      rewardWait = input.reward.poolUsdPerDay * share * (lifetimeMin / 1440);
    }

    const lifetimeMin = Math.min(waitMin, Number.isFinite(eta) ? eta : waitMin);
    const carry = carryPerShareMin * q * lifetimeMin * invStress;
    const ev = pFill * (1 - a - r) * q + (1 - pFill) * evNoFill + rewardWait - carry;

    restCandidates.push({ price: r, pFill: +pFill.toFixed(4), ev: +ev.toFixed(4) });
    if (!bestRest || ev > bestRest.ev) {
      bestRest = { price: r, ev, pFill, eta, queue, flow };
    }
  }

  const evWait = bestRest ? bestRest.ev : -Infinity;

  // Reward/carry for the CHOSEN candidate, surfaced for the log line.
  let rewardWhileWaitingUsd = 0;
  let inventoryCarryUsd = 0;
  if (bestRest) {
    const lifetimeMin = Math.min(
      waitMin,
      Number.isFinite(bestRest.eta) ? bestRest.eta : waitMin,
    );
    inventoryCarryUsd = carryPerShareMin * q * lifetimeMin * invStress;
    if (input.reward && q >= input.reward.minSize) {
      const dist = Math.abs(bookMissing.midpoint - bestRest.price);
      const sHedge = (orderScore(input.reward.maxSpread, dist) * q) / REWARD_SCALING_C;
      rewardWhileWaitingUsd =
        input.reward.poolUsdPerDay *
        qNormal(sHedge, input.reward.competingQMin) *
        (lifetimeMin / 1440);
    }
  }

  const evBlock = {
    taker: +(Number.isFinite(evTaker) ? evTaker : -1e9).toFixed(4),
    wait: +(Number.isFinite(evWait) ? evWait : -1e9).toFixed(4),
    flatten: +evFlatten.toFixed(4),
    best: 0,
    pFill: bestRest ? +bestRest.pFill.toFixed(4) : 0,
    expectedFillMinutes: bestRest ? bestRest.eta : Infinity,
    queueAhead: bestRest ? bestRest.queue : 0,
    flowPerMin: bestRest ? +(bestRest.flow ?? 0).toFixed(4) : 0,
    askVwap: Number.isFinite(askVwap) ? +askVwap.toFixed(6) : Infinity,
    rewardWhileWaitingUsd: +rewardWhileWaitingUsd.toFixed(6),
    adverseDriftPerShare: +adverseDriftPerShare.toFixed(6),
    inventoryCarryUsd: +inventoryCarryUsd.toFixed(6),
    restCandidates,
  };

  const base = { maxHedgePrice, maxSetCost, inventory };

  /** Choose between the two CERTAIN branches; used by every forced path. */
  const certain = (reason: string, forced: boolean): HedgeDecision => {
    // Cash-short but partially hedgeable: hedge what we can, flatten the rest.
    if (takerAllowed && !takerAffordable && affordableQty >= 1 && affordableQty < q) {
      return {
        ...base,
        action: "REDUCE",
        price: flattenPrice,
        qty: +(q - affordableQty).toFixed(2),
        reason: `${reason}; cash covers only ${affordableQty}/${q} sh — hedge partial, flatten remainder`,
        forced,
        ev: { ...evBlock, best: +Math.max(evTaker, evFlatten).toFixed(4) },
      };
    }
    if (takerFeasible && evTaker >= evFlatten) {
      return {
        ...base,
        action: "HEDGE_TAKER",
        price: +askVwap.toFixed(6),
        qty: q,
        reason,
        forced,
        ev: { ...evBlock, best: +evTaker.toFixed(4) },
      };
    }
    return {
      ...base,
      action: "FLATTEN",
      price: flattenPrice,
      qty: q,
      reason: takerFeasible
        ? reason
        : `${reason}; taker infeasible (${!takerAllowed ? "above parity cap" : "insufficient cash"})`,
      forced,
      ev: { ...evBlock, best: +evFlatten.toFixed(4) },
    };
  };

  // ── 2. SHORT-CIRCUIT: inventory limits and the wait ceiling ───────────────
  // The requirement's second sentence: past these, EV does NOT get to argue for
  // waiting. Hedge or reduce, immediately.
  if (inventory.state === "EMERGENCY") {
    return certain(
      `EMERGENCY inventory ${(inventory.fracOfEquity * 100).toFixed(1)}% of equity ` +
        `(> ${(cfg.emergencyFrac * 100).toFixed(0)}%) — immediate hedge, no wait`,
      true,
    );
  }
  if (hardBreach) {
    return certain(
      `unhedged $${unhedgedUsd.toFixed(2)} > max_inventory_usdc $${cfg.maxInventoryUsd.toFixed(2)} ` +
        `— immediate hedge, no wait`,
      true,
    );
  }
  if (orphan.ageMs >= cfg.maxWaitMs) {
    return certain(
      `wait ceiling reached (${Math.round(orphan.ageMs / 1000)}s >= ` +
        `${Math.round(cfg.maxWaitMs / 1000)}s) — must act`,
      true,
    );
  }

  // ── 3. EV comparison ──────────────────────────────────────────────────────
  const restFeasible = bestRest !== null;

  // Under WARN, waiting must EARN its keep by a margin, not merely tie.
  const edgeRequired =
    inventory.state === "WARN" ? cfg.warnEdgeFrac * q * cfg.worstFlattenLossPerShare : 0;
  const bestCertain = Math.max(takerFeasible ? evTaker : -Infinity, evFlatten);

  if (restFeasible && evWait > bestCertain + edgeRequired) {
    const r = bestRest!;
    // A hedge already resting at this price needs no new order — just hold.
    if (input.hedgeAlreadyResting) {
      return {
        ...base,
        action: "WAIT",
        price: r.price,
        qty: q,
        reason:
          `hedge resting @ $${r.price.toFixed(3)}, pFill ${(r.pFill * 100).toFixed(0)}% ` +
          `within ${(waitBudgetMs / 1000).toFixed(0)}s — waiting beats crossing ` +
          `($${evWait.toFixed(2)} vs $${bestCertain.toFixed(2)})`,
        forced: false,
        ev: { ...evBlock, best: +evWait.toFixed(4) },
      };
    }
    return {
      ...base,
      action: "HEDGE_RESTING",
      price: r.price,
      qty: q,
      reason:
        `rest @ $${r.price.toFixed(3)} (bid $${bookMissing.bestBid.toFixed(3)}, ` +
        `queue ${r.queue.toFixed(0)}, flow ${r.flow.toFixed(1)}/min, ` +
        `pFill ${(r.pFill * 100).toFixed(0)}%) — beats crossing @ $${
          Number.isFinite(askVwap) ? askVwap.toFixed(3) : "n/a"
        } by $${(evWait - bestCertain).toFixed(2)}` +
        (edgeRequired > 0 ? ` (WARN edge $${edgeRequired.toFixed(2)} cleared)` : ""),
      forced: false,
      ev: { ...evBlock, best: +evWait.toFixed(4) },
    };
  }

  const why = !restFeasible
    ? "no fundable resting price under the parity cap"
    : inventory.state === "WARN"
      ? `WARN inventory — waiting ($${evWait.toFixed(2)}) did not clear certain ` +
        `($${bestCertain.toFixed(2)}) by the required $${edgeRequired.toFixed(2)}`
      : `crossing beats waiting ($${bestCertain.toFixed(2)} vs $${evWait.toFixed(2)})`;
  return certain(why, false);
}
