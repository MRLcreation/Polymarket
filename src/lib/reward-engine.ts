// Polymarket-style quadratic liquidity reward engine.
// Pure math, no I/O. See computeReward() for the canonical formula.

export type EngineMode = "delta_neutral" | "directional";

export interface EngineParams {
  /** True market midpoint price in [0,1]. */
  p: number;
  /** Best bid in [0,1]. */
  b: number;
  /** Best ask in [0,1]. */
  a: number;
  /** Bid size (number of shares quoted at b). */
  q_b: number;
  /** Ask size (number of shares quoted at a). */
  q_a: number;
  /** Inventory weight on YES, in [0,1]. 0.5 = perfectly balanced. */
  w: number;
  /** Max acceptable spread (e.g. 0.03). */
  s_max: number;
  /** Min acceptable size on either side. */
  q_min: number;
  /** Mode of operation. */
  mode: EngineMode;
  /** Directional reward multiplier (>1). Applied only in directional mode. */
  lambda_dir: number;
  /** Volatility proxy for adverse-selection loss approximation. */
  sigma?: number;
}

export interface RewardBreakdown {
  m: number;
  s: number;
  d: number;
  S: number;
  Q: number;
  M: number;
  I: number;
  lambda: number;
  effectiveMode: EngineMode;
  R_base: number;
  R: number;
  L: number;
  objective: number;
  extremeOverride: boolean;
  /** True if quotes satisfy market's rewardsMaxSpread AND rewardsMinSize. */
  eligible: boolean;
  /** Human-readable reasons the order is non-compliant. */
  violations: string[];
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export function computeReward(params: EngineParams): RewardBreakdown {
  const { p, b, a, q_b, q_a, w, s_max, q_min, lambda_dir, sigma = 0 } = params;

  const m = (a + b) / 2;
  const s = Math.max(0, a - b);
  const d = Math.abs(m - p);

  const S = Math.max(0, 1 - Math.pow(s / s_max, 2));
  const Q = Math.min(1, Math.min(q_b, q_a) / q_min);
  const M = Math.max(0, 1 - Math.pow(d / s_max, 2));
  const R_base = S * Q * M;

  // Extreme-odds: paper DN skips mids outside 0.15–0.85 for quoting; scoring
  // treats tails as forced DN (no directional boost).
  const extremeOverride = p < 0.15 || p > 0.85;
  const effectiveMode: EngineMode = extremeOverride ? "delta_neutral" : params.mode;

  let I: number;
  let lambda: number;
  if (extremeOverride) {
    I = 1;
    lambda = 1;
  } else if (effectiveMode === "delta_neutral") {
    I = 1 - Math.abs(w - 0.5) * 2; // peaks at 1 when w = 0.5
    lambda = 1;
  } else {
    // directional: never collapses below 0.5
    I = Math.max(0.5, 1 - Math.abs(w - 0.5) * 2);
    lambda = lambda_dir;
  }
  I = clamp(I, 0, 1);

  const R = R_base * I * lambda;

  const q = (q_b + q_a) / 2;
  const L = sigma * q * d;

  // Compliance: must be within rewardsMaxSpread and meet rewardsMinSize on both sides.
  const violations: string[] = [];
  if (s > s_max) violations.push(`spread ${(s * 100).toFixed(2)}¢ > max ${(s_max * 100).toFixed(2)}¢`);
  if (q_b < q_min) violations.push(`bid size ${q_b} < min ${q_min}`);
  if (q_a < q_min) violations.push(`ask size ${q_a} < min ${q_min}`);
  if (extremeOverride && (Math.abs(q_b - q_a) / Math.max(q_b, q_a, 1)) > 0.05) {
    violations.push("extreme odds — one-sided book disallowed (force 50/50)");
  }
  const eligible = violations.length === 0;

  return {
    m, s, d, S, Q, M, I, lambda, effectiveMode,
    R_base, R: eligible ? R : 0, L, objective: (eligible ? R : 0) - L,
    extremeOverride, eligible, violations,
  };
}

/**
 * Suggest tight cancel-and-replace quotes centered on the latest p.
 * In extreme-odds territory (<10¢ or >90¢) the bot MUST quote both sides
 * equally — a perfect 50/50 two-sided book — so callers should use the same
 * size for bid and ask when `forceTwoSided` returns true.
 */
export function suggestQuotes(p: number, halfSpread: number) {
  const half = Math.max(0.0005, halfSpread);
  return {
    bid: clamp(p - half, 0, 1),
    ask: clamp(p + half, 0, 1),
    forceTwoSided: p < 0.15 || p > 0.85,
  };
}

/**
 * Cancel-and-replace trigger. Returns true when the midpoint has drifted
 * far enough from the order center to warrant pulling and re-centering.
 * Threshold defaults to one half-spread of slippage.
 */
export function shouldRebalance(
  currentMidpoint: number,
  orderCenter: number,
  halfSpread: number,
  toleranceMult = 1,
): boolean {
  return Math.abs(currentMidpoint - orderCenter) > halfSpread * toleranceMult;
}
