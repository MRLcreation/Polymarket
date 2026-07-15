// Market Scorer + Market Ranker.
//
// The scorer folds the six analyses into ONE MarketIntelligence object — the
// only shape the Decision Engine is allowed to consume ("never raw API data").
// Weights come exclusively from IntelligenceConfig: nothing here is hardcoded.
import type { IntelligenceConfig } from "./config";
import type {
  BookAnalysis,
  CompetitionAnalysis,
  LiquidityAnalysis,
  PriceAnalysis,
  RewardAnalysis,
  RiskAnalysis,
} from "./analyzers";

export type Recommendation = "TRADE" | "MONITOR" | "AVOID";

/** The contract promised to the Decision Engine (spec §OUTPUT), plus the full
 *  sub-analyses for the dashboard and research. */
export type MarketIntelligence = {
  marketId: string;
  question: string;
  marketQualityScore: number;
  rewardScore: number;
  liquidityScore: number;
  competitionScore: number;
  capitalEfficiency: number;
  riskScore: number;
  recommendation: Recommendation;
  /** Why — vetoes and threshold reasons, human-readable. */
  recommendationReason: string;
  /** 0–1: how much measured data backed this analysis. */
  confidence: number;
  analysisTimestamp: number;
  detail: {
    book: BookAnalysis;
    price: PriceAnalysis;
    liquidity: LiquidityAnalysis;
    competition: CompetitionAnalysis;
    reward: RewardAnalysis;
    risk: RiskAnalysis;
    poolUsdPerDay: number;
    midpoint: number;
    spread: number;
  };
};

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function scoreMarketIntelligence(args: {
  marketId: string;
  question: string;
  book: BookAnalysis;
  price: PriceAnalysis;
  liquidity: LiquidityAnalysis;
  competition: CompetitionAnalysis;
  reward: RewardAnalysis;
  risk: RiskAnalysis;
  tapePrints: number;
  cfg: IntelligenceConfig;
  nowMs?: number;
}): MarketIntelligence {
  const { cfg } = args;

  // Component scores, all 0–100 with "higher = better".
  const rewardScore = args.reward.attractivenessScore;
  const liquidityScore = args.liquidity.liquidityScore;
  const competitionScore = args.competition.validationScore;
  const capitalEfficiency = Math.round(
    clamp01((args.reward.rewardPerDollar * 365) / 0.25) * 100,
  );
  const riskScore = args.risk.compositeScore; // higher = riskier
  const spreadScore = Math.round(
    clamp01(1 - args.price.relativeSpread / 0.1) * 60 + args.price.spreadStability * 40,
  );

  const w = cfg.weights;
  const marketQualityScore = Math.round(
    w.reward * rewardScore +
      w.liquidity * liquidityScore +
      w.competition * competitionScore +
      w.capitalEfficiency * capitalEfficiency +
      w.risk * (100 - riskScore) +
      w.spread * spreadScore,
  );

  // Recommendation: hard vetoes first (measured this session on live data),
  // then the configurable thresholds.
  let recommendation: Recommendation;
  let reason: string;
  if (args.competition.competingQMin <= 0 && args.reward.rewardPoolUsdPerDay > 0) {
    recommendation = "AVOID";
    reason = "EMPTY reward band on a paying pool — professionals refused this risk";
  } else if (!args.reward.clearsDailyFloor) {
    recommendation = "AVOID";
    reason = `under the $1/day floor at our size ($${args.reward.estDailyUsd.toFixed(2)}/day) — pays ZERO`;
  } else if (marketQualityScore < cfg.avoidBelowScore) {
    recommendation = "AVOID";
    reason = `quality ${marketQualityScore} < avoid threshold ${cfg.avoidBelowScore}`;
  } else if (marketQualityScore >= cfg.tradeAtScore) {
    recommendation = "TRADE";
    reason = `quality ${marketQualityScore} ≥ trade threshold ${cfg.tradeAtScore}`;
  } else {
    recommendation = "MONITOR";
    reason = `quality ${marketQualityScore} between thresholds — watch, don't commit`;
  }

  // Confidence: how much real data backed the judgement. Books are mandatory
  // (no books ⇒ the scanner never got here); the tape is the variable part.
  const confidence = +clamp01(0.4 + 0.6 * Math.min(1, args.tapePrints / 50)).toFixed(2);

  return {
    marketId: args.marketId,
    question: args.question,
    marketQualityScore,
    rewardScore,
    liquidityScore,
    competitionScore,
    capitalEfficiency,
    riskScore,
    recommendation,
    recommendationReason: reason,
    confidence,
    analysisTimestamp: args.nowMs ?? Date.now(),
    detail: {
      book: args.book,
      price: args.price,
      liquidity: args.liquidity,
      competition: args.competition,
      reward: args.reward,
      risk: args.risk,
      poolUsdPerDay: args.reward.rewardPoolUsdPerDay,
      midpoint: args.price.midpoint,
      spread: args.price.spread,
    },
  };
}

// ── Market Ranker ───────────────────────────────────────────────────────────

export type IntelligenceRanking = {
  /** All analyzed markets, best quality first; AVOID sinks below everything. */
  ranked: MarketIntelligence[];
  top10: MarketIntelligence[];
  top20: MarketIntelligence[];
  bestReward: MarketIntelligence[];
  safest: MarketIntelligence[];
  highestCapitalEfficiency: MarketIntelligence[];
};

export function rankMarkets(all: MarketIntelligence[]): IntelligenceRanking {
  const orderable = (m: MarketIntelligence) =>
    m.recommendation === "AVOID" ? m.marketQualityScore - 1000 : m.marketQualityScore;
  const ranked = [...all].sort((a, b) => orderable(b) - orderable(a));
  const tradable = ranked.filter((m) => m.recommendation !== "AVOID");
  return {
    ranked,
    top10: ranked.slice(0, 10),
    top20: ranked.slice(0, 20),
    bestReward: [...tradable].sort((a, b) => b.detail.reward.estDailyUsd - a.detail.reward.estDailyUsd).slice(0, 10),
    safest: [...tradable].sort((a, b) => a.riskScore - b.riskScore).slice(0, 10),
    highestCapitalEfficiency: [...tradable]
      .sort((a, b) => b.capitalEfficiency - a.capitalEfficiency)
      .slice(0, 10),
  };
}
