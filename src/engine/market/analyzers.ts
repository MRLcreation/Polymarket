// Market Intelligence analyzers — six single-responsibility, PURE calculators.
//
// Each takes measured market data (books, tape, reward config) and returns a
// typed analysis object. No fetch, no DB, no clock: the scanner measures the
// world; these turn measurements into judgement. All reward math is DELEGATED
// to the verified official implementation in src/lib — nothing is re-derived.
//
// Honesty notes, applying to several metrics:
//  • "Historical" metrics are computed over the TRADE-TAPE WINDOW we actually
//    hold (~last 500 prints). True long-horizon history needs the snapshot
//    recorder (persistence deferred — see docs/ARCHITECTURE.md).
//  • Per-maker competition cannot be observed from an aggregated public book;
//    competition metrics are conservative estimates (they overstate the
//    competition, understating our share — the safe direction).
import {
  adjustedMidpoint,
  competingQMin,
  computeQScores,
  dnQuoteSet,
  qNormal,
  MIN_DAILY_PAYOUT_USD,
  type RewardParams,
} from "@/lib/reward-engine";
import { expectedFillMinutes, flowPerMinute } from "@/lib/quote-strategy";
import { queueAheadOf, simulateFill } from "@/lib/paper-matcher.server";
import type { LiveBook, TradePrint } from "@/lib/market-data.server";

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

// ── 1. Order Book Analyzer ──────────────────────────────────────────────────

export type BookAnalysis = {
  totalBidDepth: number;
  totalAskDepth: number;
  depthWithin1Tick: number;
  depthWithin2Ticks: number;
  depthWithin5Ticks: number;
  largestBidWall: number;
  largestAskWall: number;
  /** (bidDepth − askDepth) / total ∈ [−1, 1]; >0 = buy-side heavier. */
  imbalance: number;
  avgQueueSize: number;
  largestQueue: number;
  /** Shares per price level — how packed the book is. */
  queueDensity: number;
  /** Near-touch imbalance ∈ [−1, 1]: where the shoving is happening. */
  pressure: number;
};

export function analyzeBook(book: LiveBook, tick: number): BookAnalysis {
  const bidDepth = book.bids.reduce((a, l) => a + l.size, 0);
  const askDepth = book.asks.reduce((a, l) => a + l.size, 0);
  const within = (n: number) => {
    const lo = book.bestBid - n * tick;
    const hi = book.bestAsk + n * tick;
    return (
      book.bids.filter((l) => l.price >= lo).reduce((a, l) => a + l.size, 0) +
      book.asks.filter((l) => l.price <= hi).reduce((a, l) => a + l.size, 0)
    );
  };
  const levels = [...book.bids, ...book.asks];
  const nearBid = book.bids.filter((l) => l.price >= book.bestBid - 2 * tick);
  const nearAsk = book.asks.filter((l) => l.price <= book.bestAsk + 2 * tick);
  const nb = nearBid.reduce((a, l) => a + l.size, 0);
  const na = nearAsk.reduce((a, l) => a + l.size, 0);
  return {
    totalBidDepth: bidDepth,
    totalAskDepth: askDepth,
    depthWithin1Tick: within(1),
    depthWithin2Ticks: within(2),
    depthWithin5Ticks: within(5),
    largestBidWall: Math.max(0, ...book.bids.map((l) => l.size)),
    largestAskWall: Math.max(0, ...book.asks.map((l) => l.size)),
    imbalance: bidDepth + askDepth > 0 ? (bidDepth - askDepth) / (bidDepth + askDepth) : 0,
    avgQueueSize: mean(levels.map((l) => l.size)),
    largestQueue: Math.max(0, ...levels.map((l) => l.size)),
    queueDensity: levels.length ? (bidDepth + askDepth) / levels.length : 0,
    pressure: nb + na > 0 ? (nb - na) / (nb + na) : 0,
  };
}

// ── 2. Price Analyzer ───────────────────────────────────────────────────────

export type PriceAnalysis = {
  midpoint: number;
  spread: number;
  /** spread / midpoint. */
  relativeSpread: number;
  /** Size-weighted mid: where the true price leans given book weights. */
  microPrice: number;
  weightedMid: number;
  /** Std-dev of tape prices over the window. */
  volatility: number;
  /** Last − first tape price (window drift). */
  drift: number;
  /** Drift over the most recent third of the window. */
  momentum: number;
  /** Fraction of consecutive tape returns that FLIP sign ∈ [0,1];
   *  high = choppy/mean-reverting (good for makers), low = trending (bad). */
  meanReversionScore: number;
  /** 1 = tape prices hugged the current mid; 0 = wandered ≥5% away. */
  spreadStability: number;
};

export function analyzePrice(book: LiveBook, tape: TradePrint[], yesTokenId: string): PriceAnalysis {
  const bidSz = book.bids[0]?.size ?? 0;
  const askSz = book.asks[0]?.size ?? 0;
  const micro =
    bidSz + askSz > 0
      ? (book.bestBid * askSz + book.bestAsk * bidSz) / (bidSz + askSz)
      : book.midpoint;
  const prices = tape
    .filter((t) => t.asset === yesTokenId)
    .sort((a, b) => a.timestampMs - b.timestampMs)
    .map((t) => t.price);
  const mu = mean(prices);
  const vol = prices.length >= 3 ? Math.sqrt(mean(prices.map((p) => (p - mu) ** 2))) : 0;
  const drift = prices.length >= 2 ? prices[prices.length - 1] - prices[0] : 0;
  const tail = prices.slice(-Math.max(2, Math.floor(prices.length / 3)));
  const momentum = tail.length >= 2 ? tail[tail.length - 1] - tail[0] : 0;
  let flips = 0;
  let moves = 0;
  for (let i = 2; i < prices.length; i++) {
    const r1 = prices[i - 1] - prices[i - 2];
    const r2 = prices[i] - prices[i - 1];
    if (r1 !== 0 && r2 !== 0) {
      moves++;
      if (Math.sign(r1) !== Math.sign(r2)) flips++;
    }
  }
  const range = prices.length ? Math.max(...prices) - Math.min(...prices) : 0;
  return {
    midpoint: book.midpoint,
    spread: book.spread,
    relativeSpread: book.midpoint > 0 ? book.spread / book.midpoint : 0,
    microPrice: +micro.toFixed(6),
    weightedMid: +micro.toFixed(6),
    volatility: +vol.toFixed(6),
    drift: +drift.toFixed(6),
    momentum: +momentum.toFixed(6),
    meanReversionScore: moves > 0 ? +(flips / moves).toFixed(4) : 0.5,
    spreadStability: clamp01(1 - range / Math.max(0.01, book.midpoint) / 0.05),
  };
}

// ── 3. Liquidity Analyzer ───────────────────────────────────────────────────

export type LiquidityAnalysis = {
  /** 0–100, log-scaled total depth. */
  liquidityScore: number;
  depthScore: number;
  avgFillSize: number;
  /** Minutes for touch-queue to be consumed at measured flow. */
  expectedFillDelayMin: number;
  /** Cost above mid to TAKE plannedShares now (per share). */
  expectedSlippage: number;
  /** $ that must rest to farm at plannedShares (≈ shares, sets ≈ $1). */
  expectedCapitalLock: number;
  /** 1 − largest-wall concentration: depth spread across hands is stabler. */
  liquidityStability: number;
};

export function analyzeLiquidity(
  book: LiveBook,
  tape: TradePrint[],
  yesTokenId: string,
  plannedShares: number,
): LiquidityAnalysis {
  const depth = book.bids.reduce((a, l) => a + l.size, 0) + book.asks.reduce((a, l) => a + l.size, 0);
  const queue = queueAheadOf(book, "BUY", book.bestBid);
  const flow = flowPerMinute(tape, yesTokenId, "BUY", book.bestBid);
  const take = simulateFill({ side: "BUY", limitPrice: 1, size: plannedShares, book });
  const slippage = take.filledSize > 0 ? Math.max(0, take.vwap - book.midpoint) : 1;
  const wall = Math.max(0, ...book.bids.map((l) => l.size), ...book.asks.map((l) => l.size));
  const fills = tape.filter((t) => t.asset === yesTokenId).map((t) => t.size);
  return {
    liquidityScore: Math.round(clamp01(Math.log10(depth + 1) / 6) * 100),
    depthScore: Math.round(clamp01(Math.log10(queue + 1) / 5) * 100),
    avgFillSize: +mean(fills).toFixed(2),
    expectedFillDelayMin: expectedFillMinutes(queue, flow),
    expectedSlippage: +slippage.toFixed(4),
    expectedCapitalLock: plannedShares,
    liquidityStability: depth > 0 ? +(1 - wall / depth).toFixed(4) : 0,
  };
}

// ── 4. Competition Analyzer ─────────────────────────────────────────────────

export type CompetitionAnalysis = {
  /** Σ competing Q_min (official scoring of the whole visible book). */
  competingQMin: number;
  /** Our pro-rata share at plannedShares ∈ [0,1]. */
  ourShare: number;
  /** 0–100: how hard it is to keep a competitive quote. */
  crowdednessScore: number;
  /** Competing score-units per $ of daily pool: crowding relative to prize. */
  makerDensity: number;
  /** 0–100: qualifying competition VALIDATES the market's safety. */
  validationScore: number;
};

export function analyzeCompetition(
  bookYes: LiveBook,
  bookNo: LiveBook,
  params: RewardParams,
  poolUsdPerDay: number,
  plannedShares: number,
): CompetitionAnalysis {
  const competing = competingQMin(bookYes, bookNo, params);
  const mid = params.midYes;
  const ours = computeQScores(
    dnQuoteSet(bookYes.bestBid, 1 - mid - (mid - bookYes.bestBid), plannedShares),
    params,
  );
  const share = qNormal(ours.qMin, competing);
  return {
    competingQMin: +competing.toFixed(2),
    ourShare: +share.toFixed(6),
    crowdednessScore: Math.round(clamp01(Math.log10(competing + 1) / Math.log10(200_000)) * 100),
    makerDensity: poolUsdPerDay > 0 ? +(competing / poolUsdPerDay).toFixed(2) : 0,
    validationScore: Math.round(clamp01(Math.log10(competing + 1) / Math.log10(50_000)) * 100),
  };
}

// ── 5. Reward Analyzer ──────────────────────────────────────────────────────

export type RewardAnalysis = {
  rewardPoolUsdPerDay: number;
  /** Honest $/day at plannedShares AFTER the pro-rata split. */
  estDailyUsd: number;
  rewardPerHour: number;
  /** $/day per $ locked. */
  rewardPerDollar: number;
  /** Clears Polymarket's $1/day floor at our size (below it: pays ZERO). */
  clearsDailyFloor: boolean;
  /** 0–100 attractiveness, saturating at 25% APY-equivalent. */
  attractivenessScore: number;
  /** 0–100: crowded pools persist; abandoned pools signal danger, not value. */
  sustainabilityScore: number;
};

export function analyzeReward(
  pool: number,
  ourShare: number,
  plannedShares: number,
  validationScore: number,
): RewardAnalysis {
  const daily = pool * ourShare;
  const perDollar = plannedShares > 0 ? daily / plannedShares : 0;
  return {
    rewardPoolUsdPerDay: pool,
    estDailyUsd: +daily.toFixed(4),
    rewardPerHour: +(daily / 24).toFixed(4),
    rewardPerDollar: +perDollar.toFixed(6),
    clearsDailyFloor: daily >= MIN_DAILY_PAYOUT_USD,
    attractivenessScore: Math.round(clamp01((perDollar * 365) / 0.25) * 100),
    sustainabilityScore: validationScore,
  };
}

// ── 6. Risk Analyzer ────────────────────────────────────────────────────────

export type RiskItem = { score: number; probability: number; severity: "low" | "medium" | "high" | "critical" };
export type RiskAnalysis = {
  inventory: RiskItem;
  capitalLock: RiskItem;
  resolution: RiskItem;
  spread: RiskItem;
  liquidity: RiskItem;
  competition: RiskItem;
  volatility: RiskItem;
  market: RiskItem;
  /** 0–100 composite; higher = riskier. */
  compositeScore: number;
};

function riskItem(probability: number): RiskItem {
  const p = clamp01(probability);
  return {
    score: Math.round(p * 100),
    probability: +p.toFixed(4),
    severity: p >= 0.75 ? "critical" : p >= 0.5 ? "high" : p >= 0.25 ? "medium" : "low",
  };
}

export function analyzeRisk(args: {
  price: PriceAnalysis;
  liquidity: LiquidityAnalysis;
  competition: CompetitionAnalysis;
  ttlMinutes: number;
}): RiskAnalysis {
  const { price, liquidity, competition, ttlMinutes } = args;
  // Inventory risk = chance a resting quote fills within the TTL (linear hazard,
  // same model the EV engine uses).
  const inv = riskItem(
    Number.isFinite(liquidity.expectedFillDelayMin)
      ? Math.min(1, ttlMinutes / Math.max(0.01, liquidity.expectedFillDelayMin))
      : 0,
  );
  const lock = riskItem(
    Number.isFinite(liquidity.expectedFillDelayMin)
      ? Math.min(1, liquidity.expectedFillDelayMin / (ttlMinutes * 4))
      : 0.1,
  );
  // Resolution proxy: mids parked near a tail are markets the world has nearly
  // decided (true end-dates need the recorder/sync — documented limitation).
  const res = riskItem(Math.abs(price.midpoint - 0.5) * 2 * 0.6);
  const spr = riskItem(clamp01(price.relativeSpread / 0.1));
  const liq = riskItem(1 - liquidity.liquidityScore / 100);
  // Near-abandoned band on a paying pool = pros refusing the risk.
  const comp = riskItem(1 - competition.validationScore / 100);
  const vol = riskItem(clamp01(price.volatility / 0.03) * (1 - price.meanReversionScore * 0.5));
  const market = riskItem(mean([res.probability, vol.probability, comp.probability]));
  const items = [inv, lock, res, spr, liq, comp, vol, market];
  return {
    inventory: inv,
    capitalLock: lock,
    resolution: res,
    spread: spr,
    liquidity: liq,
    competition: comp,
    volatility: vol,
    market,
    compositeScore: Math.round(mean(items.map((i) => i.score))),
  };
}

export { adjustedMidpoint };
