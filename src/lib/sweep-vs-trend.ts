// Sweep-vs-Trend flow features — the second layer of the adverse-selection work.
//
// THE QUESTION THIS SERVES
// ------------------------
// "At the instant a leg fills, was it an isolated liquidity sweep (price will
// revert — waiting to hedge is safe) or the start of a real one-directional
// trend (price will keep running — hedge/cut NOW)?" The engine's only existing
// proxy is tapeDrift (raw price displacement), which cannot tell a violent
// revert from a violent trend.
//
// WHAT IS ACTUALLY KNOWABLE AT FILL TIME
// --------------------------------------
// Only the tape LEADING UP TO the fill. Whether the move reverts or continues is
// the FUTURE, and only markout (src/lib/markout.ts) can label it after the fact.
// So this module does NOT claim to classify sweep vs trend on its own. It
// extracts the flow FEATURES that should predict it — one-sidedness, whether the
// aggression is accelerating, and the displacement — so they can be logged next
// to each fill and CALIBRATED against the realized markout. The thresholds that
// turn these features into a live hedge decision must be earned from that data,
// not guessed here.
//
// Pure: no I/O, no clock. Fully unit-tested.
import type { TradePrint } from "./market-data.server";

/** Default lookback for the flow window (ms). ~12 five-second ticks. */
export const FLOW_WINDOW_MS = 60_000;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export type FlowFeatures = {
  /** Number of prints in the window. Low n ⇒ features are noise; treat as weak. */
  n: number;
  /** Total taker volume in the window. */
  totalVol: number;
  /** Volume that LIFTED asks (upward pressure). */
  buyVol: number;
  /** Volume that HIT bids (downward pressure). */
  sellVol: number;
  /** (buyVol − sellVol) / totalVol ∈ [−1, 1]. >0 buy pressure, <0 sell pressure. */
  persistence: number;
  /** recentHalfVol / earlierHalfVol. >1 ⇒ aggression is accelerating into the fill. */
  acceleration: number;
  /** last.price − first.price over the window (signed displacement). */
  drift: number;
};

/**
 * Extract flow features for one token over [nowMs − windowMs, nowMs].
 *
 * `side` on a TradePrint is the TAKER's side: a SELL hit a resting bid (pushes
 * price down), a BUY lifted a resting ask (pushes price up). Persistence is the
 * signed imbalance of that aggression; acceleration compares the second half of
 * the window to the first; drift is the raw price move.
 */
export function flowFeatures(
  trades: TradePrint[],
  tokenId: string,
  opts: { windowMs?: number; nowMs?: number } = {},
): FlowFeatures {
  const windowMs = opts.windowMs ?? FLOW_WINDOW_MS;
  const nowMs = opts.nowMs ?? Date.now();
  const start = nowMs - windowMs;
  const mid = nowMs - windowMs / 2;

  let buyVol = 0;
  let sellVol = 0;
  let earlierVol = 0;
  let recentVol = 0;
  let n = 0;
  let first: TradePrint | null = null;
  let last: TradePrint | null = null;

  for (const t of trades) {
    if (t.asset !== tokenId || t.timestampMs < start || t.timestampMs > nowMs) continue;
    n++;
    if (t.side === "BUY") buyVol += t.size;
    else sellVol += t.size;
    if (t.timestampMs >= mid) recentVol += t.size;
    else earlierVol += t.size;
    if (!first || t.timestampMs < first.timestampMs) first = t;
    if (!last || t.timestampMs >= last.timestampMs) last = t;
  }

  const totalVol = buyVol + sellVol;
  const persistence = totalVol > 0 ? (buyVol - sellVol) / totalVol : 0;
  // No earlier volume ⇒ everything is "recent"; report neutral 1, not Infinity.
  const acceleration = earlierVol > 1e-9 ? recentVol / earlierVol : recentVol > 0 ? 2 : 1;
  const drift = first && last && first !== last ? last.price - first.price : 0;

  return {
    n,
    totalVol: +totalVol.toFixed(4),
    buyVol: +buyVol.toFixed(4),
    sellVol: +sellVol.toFixed(4),
    persistence: +persistence.toFixed(4),
    acceleration: +acceleration.toFixed(4),
    drift: +drift.toFixed(6),
  };
}

/**
 * PROVISIONAL heuristic 0..1: how strongly the flow into this fill was AGAINST
 * us — the toxic direction. For a BUY fill the adverse direction is downward
 * (sell aggression); for a SELL fill it is upward. The score is the adverse
 * one-sidedness, boosted when that aggression is also accelerating and the price
 * drift confirms the direction.
 *
 * This is a starting point for logging and ranking, NOT a calibrated threshold.
 * Its weights are meant to be replaced once markout data shows what actually
 * predicts a negative outcome. Returns 0 when the tape is too thin to judge.
 */
export function adverseTrendScore(
  f: FlowFeatures,
  fillSide: "BUY" | "SELL",
  minPrints = 3,
): number {
  if (f.n < minPrints || f.totalVol <= 0) return 0;
  // >0 ⇒ aggression is against our position.
  const adverseAlignment = fillSide === "BUY" ? -f.persistence : f.persistence;
  const oneSidedness = clamp01(adverseAlignment); // 0..1
  if (oneSidedness <= 0) return 0;

  // Confirmation multipliers, each in [0.5, 1.5]-ish, folded to keep score ≤ 1.
  const accelBoost = clamp01((f.acceleration - 1) / 1); // 0 at accel≤1, 1 at accel≥2
  const driftAgainst = fillSide === "BUY" ? -f.drift : f.drift; // >0 confirms
  const driftBoost = driftAgainst > 0 ? clamp01(driftAgainst / 0.02) : 0; // 2c = full

  // Base is one-sidedness; the two confirmations can add up to half again,
  // capped at 1. Deliberately conservative — provisional until calibrated.
  const score = oneSidedness * (1 + 0.25 * accelBoost + 0.25 * driftBoost);
  return +clamp01(score).toFixed(4);
}
