// Market Intelligence configuration — ALL tunables live here, none are
// hardcoded in the analyzers or the scorer. Change weights here (or pass a
// custom config through the DI seam) and every ranking updates.

export type ScanIntervalSec = 5 | 10 | 30 | 60;

export type IntelligenceWeights = {
  /** Honest reward per dollar locked (post pro-rata, post $1-floor). */
  reward: number;
  /** Depth, fill economics, slippage. */
  liquidity: number;
  /** Presence of qualifying competition = professionals accept the risk. */
  competition: number;
  /** Reward per dollar of capital that must be locked to earn it. */
  capitalEfficiency: number;
  /** Inverse of the composite risk score. */
  risk: number;
  /** Tightness/stability of the spread. */
  spread: number;
};

export type IntelligenceConfig = {
  /** How often the scanner refreshes. Supported: 5 / 10 / 30 / 60 seconds. */
  scanIntervalSec: ScanIntervalSec;
  /** How many reward markets to pull per scan. */
  candidateLimit: number;
  /** Shares per leg used for all "at our size" estimates. */
  plannedShares: number;
  /** Quality-score weights — MUST sum to 1 (validated at load). */
  weights: IntelligenceWeights;
  /** Score below this ⇒ recommendation AVOID (vetoes always AVOID). */
  avoidBelowScore: number;
  /** Score at/above this (and no veto) ⇒ recommendation TRADE. */
  tradeAtScore: number;
};

export const DEFAULT_INTELLIGENCE_CONFIG: IntelligenceConfig = {
  scanIntervalSec: 5,
  candidateLimit: 25,
  plannedShares: 500,
  weights: {
    reward: 0.25,
    liquidity: 0.15,
    competition: 0.15,
    capitalEfficiency: 0.15,
    risk: 0.2,
    spread: 0.1,
  },
  avoidBelowScore: 35,
  tradeAtScore: 55,
};

/** Guard: mis-weighted configs silently distort every ranking, so refuse them. */
export function validateConfig(cfg: IntelligenceConfig): IntelligenceConfig {
  const sum = Object.values(cfg.weights).reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > 1e-6) {
    throw new Error(`intelligence weights must sum to 1, got ${sum.toFixed(4)}`);
  }
  if (![5, 10, 30, 60].includes(cfg.scanIntervalSec)) {
    throw new Error(`unsupported scan interval ${cfg.scanIntervalSec}s (5/10/30/60)`);
  }
  return cfg;
}
