// Adaptive Delta-Neutral Repricing Engine (ADNRE) — pure math, no I/O.
//
// The client spec, made executable. This bot is NOT a profit market maker:
// priorities are (1) liquidity rewards, (2) capital preservation, (3) delta
// neutrality, (4) inventory recycling. The state machine:
//
//   NORMAL QUOTING → one leg fills → INVENTORY IMBALANCE
//     → adaptive repricing of the opposite side (escalating hedge bid)
//     → opposite fills → BACK TO NEUTRAL
//     → hedge timeout  → AGGRESSIVE HEDGE (bounded overpay) → NORMAL
//
// One deliberate deviation from the spec's example: the prediction engine
// suggests UNEQUAL sizes (YES 50 / NO 150). That breaks the account's prime
// law — every pair equal quantity — and if both legs fill it IS a directional
// position. Prediction here skews DEPTH (the dangerous side quotes deeper),
// never size.
import type { TradePrint } from "./market-data.server";

// ── Inventory scoring ───────────────────────────────────────────────────────

/** Spec: Inventory Score = ABS(YES value − NO value) — directional $ exposure. */
export function inventoryScoreUsd(yesValueUsd: number, noValueUsd: number): number {
  return Math.abs(yesValueUsd - noValueUsd);
}

/** Spec: heavy / (light + 1). 5×  → reprice aggressively; 1.1× → gently. */
export function inventoryRatio(yesValueUsd: number, noValueUsd: number): number {
  const heavy = Math.max(yesValueUsd, noValueUsd);
  const light = Math.min(yesValueUsd, noValueUsd);
  return heavy / (light + 1);
}

export type InventoryState = "NORMAL" | "WARN" | "EMERGENCY";

export type InventoryAssessment = {
  state: InventoryState;
  score: number;
  /** Score as a fraction of account equity, 0..1. */
  fracOfEquity: number;
  heavySide: "YES" | "NO" | null;
};

/** Spec thresholds: >5% of portfolio → stop adding exposure (WARN);
 *  >10% → EMERGENCY: ignore rewards, only hedge. */
export function assessInventory(opts: {
  yesValueUsd: number;
  noValueUsd: number;
  equityUsd: number;
  warnFrac?: number;
  emergencyFrac?: number;
}): InventoryAssessment {
  const warn = opts.warnFrac ?? 0.05;
  const emergency = opts.emergencyFrac ?? 0.1;
  const score = inventoryScoreUsd(opts.yesValueUsd, opts.noValueUsd);
  const frac = opts.equityUsd > 0 ? score / opts.equityUsd : 0;
  const heavySide =
    score < 1e-9 ? null : opts.yesValueUsd > opts.noValueUsd ? "YES" : "NO";
  const state: InventoryState =
    frac > emergency ? "EMERGENCY" : frac > warn ? "WARN" : "NORMAL";
  return { state, score: +score.toFixed(4), fracOfEquity: +frac.toFixed(6), heavySide };
}

// ── Adaptive repricing ──────────────────────────────────────────────────────

export type HedgePhase = "REST" | "ESCALATE" | "AGGRESSIVE";

/** Which recovery phase an orphan is in, by age. The spec's 2s/30s cadence is
 *  tuned for liquid books; Polymarket's measured fill physics (median hours,
 *  not seconds) makes literal 30s taker-hedging a guaranteed spread donation —
 *  the escalating resting ladder gets the free fill first, THEN we pay up. */
export function hedgePhase(opts: {
  orphanAgeMs: number;
  repriceEveryMs: number;
  aggressiveAfterMs: number;
}): HedgePhase {
  if (opts.orphanAgeMs >= opts.aggressiveAfterMs) return "AGGRESSIVE";
  if (opts.orphanAgeMs >= opts.repriceEveryMs) return "ESCALATE";
  return "REST";
}

/**
 * Spec formula: New Bid = Current Bid + RiskFactor × InventoryRatio × Tick —
 * with the Fill Probability Engine layered on top: a hedge that is 92% likely
 * to fill on its own is left alone; one at 12% escalates up to 3× faster.
 * The result NEVER crosses `capPrice` (the never-lose / overpay ceiling) and
 * always moves a whole number of ticks (≥1 when escalating at all).
 */
export function adaptiveHedgeBid(opts: {
  currentBid: number;
  tickSize: number;
  invRatio: number;
  fillProbability: number;
  capPrice: number;
  riskFactor?: number;
}): { price: number; steps: number } {
  const rf = opts.riskFactor ?? 1;
  const pFill = Math.max(0, Math.min(1, opts.fillProbability));
  const urgency = 1 + (1 - pFill) * 2; // 1× when certain to fill … 3× when hopeless
  const rawSteps = rf * Math.max(1, opts.invRatio) * urgency;
  const steps = Math.max(1, Math.round(rawSteps));
  const target = opts.currentBid + steps * opts.tickSize;
  const price = Math.min(opts.capPrice, target);
  // Snap DOWN to the tick grid so we never quote off-grid or over the cap.
  const snapped = Math.floor(price / opts.tickSize + 1e-9) * opts.tickSize;
  return { price: +snapped.toFixed(6), steps };
}

// ── Fill-side prediction (Inventory Prediction Engine) ──────────────────────

export type FillPressure = {
  /** Taker SELL volume on the YES token (this flow fills YES bids). */
  sellVol: number;
  /** Taker BUY volume on the YES token (≈ pressure that fills NO bids). */
  buyVol: number;
  /** P(YES bid fills first), 0..1 — 0.5 when the tape is silent. */
  probYesFillsFirst: number;
  /** Side whose bid is in danger, when the tape clearly leans; else null. */
  dangerSide: "YES" | "NO" | null;
};

/**
 * Predict which leg of a fresh DN pair fills first, from the REAL tape:
 * a YES bid is consumed by SELL prints, a NO bid (economically the other side
 * of the same book) by BUY prints. `minLean` guards against calling a danger
 * side on noise — below it, the honest answer is "no prediction".
 */
export function predictFillPressure(
  trades: TradePrint[],
  yesTokenId: string,
  windowMs: number,
  nowMs = Date.now(),
  minLean = 0.7,
): FillPressure {
  const cutoff = nowMs - windowMs;
  let sellVol = 0;
  let buyVol = 0;
  for (const t of trades) {
    if (t.asset !== yesTokenId || t.timestampMs < cutoff) continue;
    if (t.side === "SELL") sellVol += t.size;
    else buyVol += t.size;
  }
  const total = sellVol + buyVol;
  const prob = total > 0 ? sellVol / total : 0.5;
  const dangerSide = prob >= minLean ? "YES" : prob <= 1 - minLean ? "NO" : null;
  return {
    sellVol: +sellVol.toFixed(2),
    buyVol: +buyVol.toFixed(2),
    probYesFillsFirst: +prob.toFixed(4),
    dangerSide,
  };
}
