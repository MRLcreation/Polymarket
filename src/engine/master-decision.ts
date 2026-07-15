// Master Decision Engine — the per-order brain.
//
// Every ~5–10s, for EVERY active order, answer the twelve questions and decide
// KEEP / MODIFY / CANCEL. Pure data-in, data-out: the caller measures the world
// (book, tape, queue tag, inventory, alternatives) and this module judges.
//
// THE PROFESSIONAL PRINCIPLE, implemented as arithmetic:
//   "Never modify a quote simply because the market moved. Modify it only when
//    the expected long-term value of the new quote is demonstrably higher than
//    keeping the current one."
// Mechanically: the CURRENT quote is evaluated with its EARNED queue position
// (placement queue minus volume already consumed — FIFO). Every CANDIDATE
// reprice is evaluated with a FRESH queue at the BACK of the displayed book.
// Moving therefore has an explicit, measured cost; the engine only moves when
// the candidate's EV beats the incumbent's by a configurable margin. This is
// what kills order churn (Engines 3, 4 and the Snapshot Value Engine).
import { orderScore, qNormal } from "@/lib/reward-engine";
import { queueAheadOf } from "@/lib/paper-matcher.server";
import { flowPerMinute, expectedFillMinutes } from "@/lib/quote-strategy";
import type { LiveBook, TradePrint } from "@/lib/market-data.server";

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

// ── Configuration (nothing hardcoded in the logic) ──────────────────────────

export type MasterDecisionConfig = {
  /** Candidate EV must beat the incumbent by this fraction before MODIFY. */
  modifyAdvantageMin: number;
  /** EV below −(this × order notional) ⇒ CANCEL outright (EV << 0). */
  cancelFloorFrac: number;
  /** Inventory penalty per unhedged share (adverse move it must survive). */
  unhedgedPenaltyPerShare: number;
  /** Daily opportunity cost of locked capital (risk-free-ish alternative). */
  capitalCostPerDay: number;
  /** Risk penalty per point of composite risk (0–100), per $ locked, per day.
   *  0.0002 ⇒ a risk-30 market costs 0.6%/day of locked capital in penalty —
   *  material over a long rest without drowning every healthy quote. */
  riskPenaltyScale: number;
  /** A better market must beat this order's reward/$ by this multiple before
   *  we recommend reallocating (Opportunity Cost Engine). */
  opportunityCostMultiple: number;
  /** Snapshot cadence — Polymarket samples ~once a minute. */
  snapshotsPerMinute: number;
  /** ANTI-CHURN: a quote must rest at least this long before any EV-motivated
   *  move. Resting IS the product — a quote flapping every tick earns nothing
   *  and burns its queue priority twice a minute. */
  minRestBeforeModifyMs: number;
  /** Ineligible (out-of-band) re-centres bypass the rest gate but get their own
   *  short cooldown so a mid oscillating at the band edge cannot flap us. */
  recenterCooldownMs: number;
  /** EVIDENCE gate: improving TOWARD the mid is only considered when the tape
   *  actually shows this many prints. Zero observed flow is absence of data,
   *  not absence of risk — treating silence as safety is what marches quotes
   *  to the touch and gets them swept by the first burst. */
  minTapeEvidencePrints: number;
  /** Sign-safe advantage floor: a move must beat the incumbent's EV by
   *  max(|ev|×modifyAdvantageMin, this many dollars). (A pure multiplicative
   *  margin breaks when the incumbent EV is negative.) */
  minAbsAdvantageUsd: number;
  /** FARMING MODE (the mission posture): resting IS the product. When true,
   *  EV-motivated repricing and opportunity-cost reallocation are SUPPRESSED —
   *  a resting quote is touched only for defense: imminent-fill retreat (the
   *  pair-level pass), lost eligibility (re-centre), TTL, or EV-collapse
   *  cancel. Set false only for research into active-optimization strategies. */
  farmingMode: boolean;
};

export const DEFAULT_MASTER_CONFIG: MasterDecisionConfig = {
  modifyAdvantageMin: 0.15,
  cancelFloorFrac: 0.01,
  unhedgedPenaltyPerShare: 0.01,
  capitalCostPerDay: 0.05 / 365, // ~5% APY parked elsewhere
  riskPenaltyScale: 0.0002,
  opportunityCostMultiple: 2,
  snapshotsPerMinute: 1,
  minRestBeforeModifyMs: 10 * 60_000,
  recenterCooldownMs: 2 * 60_000,
  minTapeEvidencePrints: 10,
  minAbsAdvantageUsd: 0.02,
  farmingMode: true,
};

// ── Inputs: everything measured, nothing fetched ────────────────────────────

export type ActiveOrderInput = {
  orderId: string;
  side: "BUY";
  tokenId: string;
  price: number;
  size: number;
  filled: number;
  ageMs: number;
  ttlMs: number;
  /** FIFO barrier recorded at placement (parseQueueTag); null = legacy. */
  placedQueue: number | null;

  book: LiveBook;
  tape: TradePrint[];
  /** Size-cutoff-adjusted midpoint of THIS token's book. */
  mid: number;
  /** rewards_max_spread (price units) and min size for this market. */
  rewardBand: number;
  minSize: number;
  tick: number;

  /** Honest $/day THIS ORDER earns while resting (its slice of the pair). */
  orderRewardUsdPerDay: number;
  /** Market's daily pool + competing Q_min — for candidate reward scaling. */
  poolUsdPerDay: number;
  competingQMin: number;

  /** Wallet inventory in this market. */
  inventoryYes: number;
  inventoryNo: number;
  /** Taker flow (shares/min) into each side's touch — inventory forecast. */
  flowIntoYesPerMin: number;
  flowIntoNoPerMin: number;

  /** Best reward-per-dollar available elsewhere right now (from the market
   *  ranking pass). Null when unknown. */
  bestAlternativeRewardPerDollar: number | null;
  /** Composite market risk 0–100 from the intelligence engine (optional). */
  marketRiskScore?: number;

  /** Previous observation of this order (for competition growth tracking). */
  prev?: { displayedQueueAhead: number; competingQMin: number; atMs: number };
  nowMs?: number;
};

// ── Outputs ─────────────────────────────────────────────────────────────────

export type FillProbabilities = {
  in30s: number;
  in2min: number;
  in5min: number;
  beforeNextSnapshot: number;
  partialWithinTtl: number;
  fullWithinTtl: number;
};

export type CandidateEval = {
  label: "current" | "improve+1" | "retreat-1" | "recenter";
  price: number;
  /** Queue barrier used: earned FIFO for current, fresh back-of-book for moves. */
  queueAhead: number;
  etaFillMin: number;
  expectedLifetimeMin: number;
  expectedSnapshots: number;
  expectedRewardUsd: number;
  fillProbability: number;
  adverseLossUsd: number;
  ev: number;
  eligible: boolean;
};

export type MatrixRow = { metric: string; value: string; weight: "High" | "Medium" | "Critical" };

export type OrderEvaluation = {
  action: "KEEP" | "MODIFY" | "CANCEL";
  reason: string;
  /** Present when action = MODIFY. */
  newPrice?: number;
  ev: number;
  answers: {
    rewardEligible: boolean;          // Q1  (Engine 1)
    queueAhead: number;               // Q2  (Engine 2)
    myPosition: number;
    etaFillMin: number;
    snapshotsRemaining: number;       // Q3  (Engine 5)
    fill: FillProbabilities;          // Q4  (Engine 6)
    inventoryRisk: "low" | "medium" | "high"; // Q5/Q6 (Engine 7)
    inventoryBalanced: boolean;
    forecastYes15m: number;           // Engine 8
    forecastNo15m: number;
    forecastImbalanced: boolean;
    volatilityChanged: boolean;       // Q7 (needs prev; false when unknown)
    competitionIncreased: boolean;    // Q8 (Engine 9)
    queueGrowthPerMin: number;
    rewardExceedsLoss: boolean;       // Q9
    capitalEfficient: boolean;        // Q10 (Engine 10)
    rewardPerDollarPerDay: number;
    betterMarketAvailable: boolean;   // Q12 (Opportunity Cost Engine)
    expectedRemainingRewardUsd: number; // Snapshot Value Engine
  };
  candidates: CandidateEval[];        // Engines 3 & 4
  matrix: MatrixRow[];                // Final Decision Matrix
};

// ── Sub-engines (pure helpers, individually reusable) ───────────────────────

/** Engine 6 — statistical fill probabilities from queue + measured flow. */
export function fillProbabilities(args: {
  queueAhead: number;
  sizeRemaining: number;
  flowPerMin: number;
  ttlRemainingMin: number;
  snapshotsPerMinute: number;
}): FillProbabilities {
  const { queueAhead, sizeRemaining, flowPerMin, ttlRemainingMin } = args;
  const etaFirst = expectedFillMinutes(queueAhead, flowPerMin); // first share reached
  const etaFull = expectedFillMinutes(queueAhead + sizeRemaining, flowPerMin);
  const p = (horizonMin: number, eta: number) =>
    Number.isFinite(eta) ? clamp01(horizonMin / Math.max(0.01, eta)) : 0;
  const pAnyTtl = p(ttlRemainingMin, etaFirst);
  const pFullTtl = p(ttlRemainingMin, etaFull);
  return {
    in30s: +p(0.5, etaFirst).toFixed(4),
    in2min: +p(2, etaFirst).toFixed(4),
    in5min: +p(5, etaFirst).toFixed(4),
    beforeNextSnapshot: +p(1 / args.snapshotsPerMinute, etaFirst).toFixed(4),
    partialWithinTtl: +Math.max(0, pAnyTtl - pFullTtl).toFixed(4),
    fullWithinTtl: +pFullTtl.toFixed(4),
  };
}

/** Engine 12 — the EV formula, exactly as specified:
 *  EV = reward − trading loss − inventory cost − capital cost − risk penalty. */
export function expectedValue(args: {
  expectedRewardUsd: number;
  fillProbability: number;
  adverseLossUsd: number;
  unhedgedShares: number;
  unhedgedPenaltyPerShare: number;
  capitalLockedUsd: number;
  horizonDays: number;
  capitalCostPerDay: number;
  riskScore0to100: number;
  riskPenaltyScale: number;
}): number {
  const tradingLoss = args.fillProbability * args.adverseLossUsd;
  const inventoryCost = args.unhedgedShares * args.unhedgedPenaltyPerShare;
  const capitalCost = args.capitalLockedUsd * args.capitalCostPerDay * args.horizonDays;
  const riskPenalty =
    args.riskScore0to100 * args.riskPenaltyScale * args.capitalLockedUsd * args.horizonDays;
  return +(args.expectedRewardUsd - tradingLoss - inventoryCost - capitalCost - riskPenalty).toFixed(6);
}

/** Reward apportioning: a pair's honest $/day split across its resting orders
 *  in proportion to each order's official score contribution S(v,s)×size.
 *  `dist` is each order's distance from ITS OWN token's midpoint (YES orders
 *  vs the YES mid, NO orders vs the NO mid). */
export function apportionOrderReward(
  entries: { dist: number; size: number }[],
  band: number,
  pairRewardUsdPerDay: number,
): number[] {
  const weights = entries.map((e) => orderScore(band, e.dist) * e.size);
  const total = weights.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return entries.map(() => 0);
  return weights.map((w) => +((w / total) * pairRewardUsdPerDay).toFixed(6));
}

// ── The Master Engine ───────────────────────────────────────────────────────

export function evaluateOrder(
  input: ActiveOrderInput,
  cfg: MasterDecisionConfig = DEFAULT_MASTER_CONFIG,
): OrderEvaluation {
  const now = input.nowMs ?? Date.now();
  const remaining = Math.max(0, input.size - input.filled);
  const ttlRemainingMin = Math.max(0, (input.ttlMs - input.ageMs) / 60_000);
  const dist = Math.abs(input.mid - input.price);

  // Engine 1 — reward eligibility.
  const inBand = input.rewardBand > 0 && dist < input.rewardBand;
  const meetsSize = remaining >= input.minSize;
  const rewardEligible = inBand && meetsSize && input.poolUsdPerDay > 0;

  // Engine 2 — queue position. Current order keeps its EARNED FIFO position:
  // placement queue minus flow already consumed at/below our price.
  const volSincePlacement = input.tape
    .filter(
      (t) =>
        t.asset === input.tokenId &&
        t.side === "SELL" &&
        t.price <= input.price + 1e-9 &&
        t.timestampMs >= now - input.ageMs,
    )
    .reduce((a, t) => a + t.size, 0);
  const displayedQueue = queueAheadOf(input.book, "BUY", input.price);
  const earnedQueue =
    input.placedQueue != null
      ? Math.max(0, input.placedQueue - volSincePlacement)
      : displayedQueue;
  const flowHere = flowPerMinute(input.tape, input.tokenId, "BUY", input.price, now);

  // Engines 3/4/5 — evaluate incumbent + one tick up + one tick down.
  const mkCandidate = (
    label: CandidateEval["label"],
    price: number,
    queue: number,
  ): CandidateEval => {
    const d = Math.abs(input.mid - price);
    const eligible = input.rewardBand > 0 && d < input.rewardBand && price > 0;
    // Reward scales with the official quadratic score relative to the incumbent.
    const sNow = orderScore(input.rewardBand, dist);
    const sCand = orderScore(input.rewardBand, d);
    const rewardPerDay =
      sNow > 0 ? input.orderRewardUsdPerDay * (sCand / sNow) : input.orderRewardUsdPerDay;
    const flow = flowPerMinute(input.tape, input.tokenId, "BUY", price, now);
    const eta = expectedFillMinutes(queue, flow);
    const lifetime = Math.min(ttlRemainingMin, Number.isFinite(eta) ? eta : ttlRemainingMin);
    const snapshots = Math.floor(lifetime * cfg.snapshotsPerMinute);
    const reward = rewardPerDay * (lifetime / 1440);
    const pFill = Number.isFinite(eta) ? clamp01(ttlRemainingMin / Math.max(0.01, eta)) : 0;
    const adverseLoss = (input.book.spread / 2) * remaining;
    const unhedged = Math.abs(input.inventoryYes - input.inventoryNo);
    const ev = expectedValue({
      expectedRewardUsd: eligible ? reward : 0,
      fillProbability: pFill,
      adverseLossUsd: adverseLoss,
      unhedgedShares: unhedged,
      unhedgedPenaltyPerShare: cfg.unhedgedPenaltyPerShare,
      capitalLockedUsd: price * remaining,
      horizonDays: lifetime / 1440,
      capitalCostPerDay: cfg.capitalCostPerDay,
      riskScore0to100: input.marketRiskScore ?? 30,
      riskPenaltyScale: cfg.riskPenaltyScale,
    });
    return {
      label,
      price: +price.toFixed(6),
      queueAhead: Math.round(queue),
      etaFillMin: Number.isFinite(eta) ? +eta.toFixed(1) : Infinity,
      expectedLifetimeMin: +lifetime.toFixed(1),
      expectedSnapshots: snapshots,
      expectedRewardUsd: +reward.toFixed(4),
      fillProbability: +pFill.toFixed(4),
      adverseLossUsd: +adverseLoss.toFixed(4),
      ev,
      eligible,
    };
  };

  const current = mkCandidate("current", input.price, earnedQueue);
  const improvePrice = +(input.price + input.tick).toFixed(6);
  const retreatPrice = +(input.price - input.tick).toFixed(6);
  const candidates: CandidateEval[] = [current];
  if (improvePrice < input.book.bestAsk - 1e-9) {
    candidates.push(
      mkCandidate("improve+1", improvePrice, queueAheadOf(input.book, "BUY", improvePrice)),
    );
  }
  if (retreatPrice > input.tick) {
    candidates.push(
      mkCandidate("retreat-1", retreatPrice, queueAheadOf(input.book, "BUY", retreatPrice)),
    );
  }
  // When the order has drifted OUT of the reward band, ±1 tick usually cannot
  // reach back in — offer a true RE-CENTRE at the current touch (fresh queue).
  if (!rewardEligible) {
    const recenterPrice = Math.min(input.book.bestBid, +(input.mid - input.tick).toFixed(6));
    if (recenterPrice > input.tick && recenterPrice !== input.price) {
      candidates.push(
        mkCandidate("recenter", recenterPrice, queueAheadOf(input.book, "BUY", recenterPrice)),
      );
    }
  }

  // Engine 6 — fill probabilities for the incumbent.
  const fill = fillProbabilities({
    queueAhead: earnedQueue,
    sizeRemaining: remaining,
    flowPerMin: flowHere,
    ttlRemainingMin,
    snapshotsPerMinute: cfg.snapshotsPerMinute,
  });

  // Engines 7/8 — inventory now and forecast (15 minutes of measured flow,
  // bounded by what is actually resting to fill).
  const unhedged = Math.abs(input.inventoryYes - input.inventoryNo);
  const invTotal = input.inventoryYes + input.inventoryNo;
  const invRisk: "low" | "medium" | "high" =
    invTotal <= 0 || unhedged / Math.max(1, invTotal) < 0.1
      ? "low"
      : unhedged / Math.max(1, invTotal) < 0.4
        ? "medium"
        : "high";
  const forecastYes15m = input.inventoryYes + Math.min(remaining, input.flowIntoYesPerMin * 15);
  const forecastNo15m = input.inventoryNo + Math.min(remaining, input.flowIntoNoPerMin * 15);
  const fTotal = forecastYes15m + forecastNo15m;
  const forecastImbalanced =
    fTotal > 0 && Math.abs(forecastYes15m - forecastNo15m) / fTotal > 0.4;

  // Engine 9 — competition deltas vs the previous observation.
  const dtMin = input.prev ? Math.max(0.1, (now - input.prev.atMs) / 60_000) : null;
  const queueGrowthPerMin =
    input.prev && dtMin ? (displayedQueue - input.prev.displayedQueueAhead) / dtMin : 0;
  const competitionIncreased =
    input.prev != null && input.competingQMin > input.prev.competingQMin * 1.05;

  // Engine 10 — capital efficiency.
  const capitalLocked = input.price * remaining;
  const rewardPerDollarPerDay = capitalLocked > 0 ? input.orderRewardUsdPerDay / capitalLocked : 0;
  const capitalEfficient = rewardPerDollarPerDay * 365 >= 0.02; // ≥2% APY-equivalent

  // Opportunity Cost Engine — is the same capital demonstrably better elsewhere?
  const betterMarketAvailable =
    input.bestAlternativeRewardPerDollar != null &&
    input.bestAlternativeRewardPerDollar >
      rewardPerDollarPerDay * cfg.opportunityCostMultiple;

  // Snapshot Value Engine — expected remaining reward of the incumbent.
  const expectedRemainingRewardUsd = current.expectedRewardUsd;

  // ── Final decision ─────────────────────────────────────────────────────────
  let action: OrderEvaluation["action"] = "KEEP";
  let reason = "resting and earning; no move demonstrably beats the earned queue position";
  let newPrice: number | undefined;

  const best = [...candidates].sort((a, b) => b.ev - a.ev)[0];
  const cancelFloor = -cfg.cancelFloorFrac * Math.max(1, capitalLocked);
  const restedEnough = input.ageMs >= cfg.minRestBeforeModifyMs;
  const recenterCooled = input.ageMs >= cfg.recenterCooldownMs;
  const tapeEvidence = input.tape.filter((t) => t.asset === input.tokenId).length;
  const evidenceOk = tapeEvidence >= cfg.minTapeEvidencePrints;
  // Sign-safe demonstrable-advantage floor (multiplicative margins invert when
  // the incumbent EV is negative).
  const advantageFloor =
    current.ev + Math.max(Math.abs(current.ev) * cfg.modifyAdvantageMin, cfg.minAbsAdvantageUsd);

  if (ttlRemainingMin <= 0) {
    action = "CANCEL";
    reason = "TTL expired";
  } else if (!rewardEligible) {
    // Engine 1: not earning. Re-centre into the band — but behind a short
    // cooldown, so a mid oscillating at the band edge cannot flap the quote.
    if (!recenterCooled) {
      reason = "ineligible, but re-centre is cooling down (anti-flap)";
    } else {
      const eligibleBest = candidates.filter((c) => c.eligible).sort((a, b) => b.ev - a.ev)[0];
      if (eligibleBest && eligibleBest.label !== "current") {
        action = "MODIFY";
        newPrice = eligibleBest.price;
        reason = `not reward-eligible (${!inBand ? "outside band" : "below min size"}) — re-centre to ${eligibleBest.price}`;
      } else {
        action = "CANCEL";
        reason = `not reward-eligible (${!inBand ? "outside band" : "below min size"}) and no eligible reprice`;
      }
    }
  } else if (current.ev < cancelFloor && best.ev < cancelFloor) {
    action = "CANCEL";
    reason = `EV << 0 (${current.ev.toFixed(4)} < floor ${cancelFloor.toFixed(4)}) — no candidate rescues it`;
  } else if (!cfg.farmingMode && betterMarketAvailable && current.ev < 0 && restedEnough) {
    action = "CANCEL";
    reason = `EV negative AND capital earns ≥${cfg.opportunityCostMultiple}× more elsewhere — reallocate`;
  } else if (
    // FARMING MODE: EV-motivated repricing is suppressed entirely — resting is
    // the product; defense (retreat/recenter/TTL/collapse) is handled above
    // and by the pair-level retreat pass.
    !cfg.farmingMode &&
    best.label !== "current" &&
    best.eligible &&
    // THE PROFESSIONAL PRINCIPLE, with teeth:
    //  1. the quote has RESTED long enough to have earned its judgement;
    //  2. moving TOWARD the mid demands tape EVIDENCE — silence is not safety;
    //  3. the advantage is demonstrable (sign-safe floor), and
    //  4. the move never trades away remaining reward (Snapshot Value guard).
    restedEnough &&
    (best.label !== "improve+1" || evidenceOk) &&
    best.ev > advantageFloor + 1e-9 &&
    best.expectedRewardUsd >= expectedRemainingRewardUsd - 1e-9
  ) {
    action = "MODIFY";
    newPrice = best.price;
    reason = `${best.label} EV ${best.ev.toFixed(4)} demonstrably beats incumbent ${current.ev.toFixed(4)} after ${(
      input.ageMs / 60_000
    ).toFixed(0)}min of rest`;
  }
  // NOTE: there is deliberately NO automatic negative-EV retreat any more. If
  // retreating is genuinely better, the retreat candidate wins the unified gate
  // above; if it is not demonstrably better, moving is churn. Slightly negative
  // incumbents HOLD and are re-judged next tick; badly negative ones hit the
  // cancel floor.

  const matrix: MatrixRow[] = [
    { metric: "Reward Eligibility", value: rewardEligible ? "100" : "0", weight: "High" },
    { metric: "Queue Position", value: `${Math.round(earnedQueue)} ahead`, weight: "Medium" },
    { metric: "Fill Probability", value: `${(fill.fullWithinTtl * 100).toFixed(0)}%`, weight: "High" },
    { metric: "Expected Reward", value: `$${current.expectedRewardUsd.toFixed(2)}`, weight: "High" },
    { metric: "Expected Trading Loss", value: `$${(current.fillProbability * current.adverseLossUsd).toFixed(2)}`, weight: "High" },
    { metric: "Inventory Risk", value: invRisk, weight: "High" },
    { metric: "Capital Efficiency", value: capitalEfficient ? "Good" : "Poor", weight: "Medium" },
    { metric: "Competition", value: competitionIncreased ? "Rising" : "Stable", weight: "Medium" },
    { metric: "Quote Lifetime", value: `${current.expectedLifetimeMin.toFixed(0)} min`, weight: "High" },
    { metric: "Overall EV", value: current.ev >= 0 ? "Positive" : "Negative", weight: "Critical" },
  ];

  return {
    action,
    reason,
    newPrice,
    ev: current.ev,
    answers: {
      rewardEligible,
      queueAhead: Math.round(earnedQueue),
      myPosition: Math.round(earnedQueue) + 1,
      etaFillMin: current.etaFillMin,
      snapshotsRemaining: current.expectedSnapshots,
      fill,
      inventoryRisk: invRisk,
      inventoryBalanced: invRisk === "low",
      forecastYes15m: +forecastYes15m.toFixed(1),
      forecastNo15m: +forecastNo15m.toFixed(1),
      forecastImbalanced,
      volatilityChanged: false, // requires stored history; wired via prev later
      competitionIncreased,
      queueGrowthPerMin: +queueGrowthPerMin.toFixed(1),
      rewardExceedsLoss:
        current.expectedRewardUsd > current.fillProbability * current.adverseLossUsd,
      capitalEfficient,
      rewardPerDollarPerDay: +rewardPerDollarPerDay.toFixed(8),
      betterMarketAvailable,
      expectedRemainingRewardUsd: +expectedRemainingRewardUsd.toFixed(4),
    },
    candidates,
    matrix,
  };
}
