// Standalone runner — pins the Market Intelligence Engine: analyzers, scorer
// vetoes, configurable weights, ranking, and the DI'd scanner end-to-end with
// fakes (no DB, no network).
import { strict as assert } from "node:assert";
import {
  analyzeBook,
  analyzePrice,
  analyzeLiquidity,
  analyzeCompetition,
  analyzeReward,
  analyzeRisk,
} from "../../engine/market/analyzers";
import { scoreMarketIntelligence, rankMarkets } from "../../engine/market/scorer";
import { createMarketScanner } from "../../engine/market/scanner";
import { DEFAULT_INTELLIGENCE_CONFIG, validateConfig } from "../../engine/market/config";
import type { MarketDataPort } from "../../engine/types";
import type { LiveBook, TradePrint } from "../market-data.server";

const tests: { name: string; run: () => void | Promise<void> }[] = [];
const test = (name: string, run: () => void | Promise<void>) => tests.push({ name, run });

function book(bids: [number, number][], asks: [number, number][]): LiveBook {
  const b = bids.map(([price, size]) => ({ price, size }));
  const a = asks.map(([price, size]) => ({ price, size }));
  return {
    bids: b,
    asks: a,
    bestBid: b[0]?.price ?? 0,
    bestAsk: a[0]?.price ?? 0,
    midpoint: +(((b[0]?.price ?? 0) + (a[0]?.price ?? 0)) / 2).toFixed(4),
    spread: +((a[0]?.price ?? 0) - (b[0]?.price ?? 0)).toFixed(4),
    ts: 0,
  };
}
const YES = "tok_yes";
const NOW = 50_000_000;
const print = (price: number, size: number, minsAgo: number, side: "BUY" | "SELL" = "SELL"): TradePrint => ({
  asset: YES,
  side,
  price,
  size,
  timestampMs: NOW - minsAgo * 60_000,
});

const deepBook = book(
  [
    [0.5, 2000],
    [0.49, 5000],
    [0.48, 9000],
  ],
  [
    [0.52, 2000],
    [0.53, 5000],
    [0.54, 9000],
  ],
);

// ── analyzers ───────────────────────────────────────────────────────────────

test("BOOK: depths, walls, imbalance and pressure from a crafted ladder", () => {
  const b = analyzeBook(deepBook, 0.01);
  assert.equal(b.totalBidDepth, 16000);
  assert.equal(b.totalAskDepth, 16000);
  assert.equal(b.imbalance, 0, "symmetric book has zero imbalance");
  assert.equal(b.largestBidWall, 9000);
  assert.equal(b.depthWithin1Tick, 2000 + 5000 + 2000 + 5000, "±1 tick from the touch");
  assert.ok(Math.abs(b.pressure) < 1e-9);
});

test("PRICE: micro price leans toward the heavier side", () => {
  const skewed = book([[0.5, 9000]], [[0.52, 1000]]);
  const p = analyzePrice(skewed, [], YES);
  // Heavy bid ⇒ true price leans toward the ASK.
  assert.ok(p.microPrice > skewed.midpoint, `micro ${p.microPrice} should exceed mid`);
});

test("PRICE: drift/momentum/volatility measured from the tape", () => {
  const p = analyzePrice(deepBook, [print(0.5, 10, 30), print(0.52, 10, 20), print(0.54, 10, 5)], YES);
  assert.ok(p.drift > 0 && p.momentum > 0 && p.volatility > 0);
});

test("LIQUIDITY: slippage on a known ladder is the vwap premium over mid", () => {
  const l = analyzeLiquidity(deepBook, [], YES, 3000);
  // Taking 3000: 2000@0.52 + 1000@0.53 → vwap 0.5233…, mid 0.51.
  assert.ok(Math.abs(l.expectedSlippage - (0.52333 - 0.51)) < 1e-3);
  assert.equal(l.expectedCapitalLock, 3000);
});

test("RISK: severity bands are monotonic in probability", () => {
  const price = analyzePrice(deepBook, [], YES);
  const liq = analyzeLiquidity(deepBook, [], YES, 500);
  const comp = analyzeCompetition(
    deepBook,
    deepBook,
    { midYes: 0.51, maxSpread: 0.05, minSize: 5 },
    300,
    500,
  );
  const r = analyzeRisk({ price, liquidity: liq, competition: comp, ttlMinutes: 360 });
  for (const item of [r.inventory, r.spread, r.volatility, r.market]) {
    const bands = { low: 0.25, medium: 0.5, high: 0.75 };
    if (item.severity === "low") assert.ok(item.probability < bands.low + 1e-9);
    if (item.severity === "critical") assert.ok(item.probability >= bands.high);
  }
  assert.ok(r.compositeScore >= 0 && r.compositeScore <= 100);
});

// ── scorer: vetoes + configurable weights ───────────────────────────────────

function intelligenceFor(pool: number, competingBooks: LiveBook, cfg = DEFAULT_INTELLIGENCE_CONFIG) {
  const params = { midYes: 0.51, maxSpread: 0.05, minSize: 5 };
  const price = analyzePrice(competingBooks, [print(0.5, 50, 20)], YES);
  const bookA = analyzeBook(competingBooks, 0.01);
  const liq = analyzeLiquidity(competingBooks, [print(0.5, 50, 20)], YES, cfg.plannedShares);
  const comp = analyzeCompetition(competingBooks, competingBooks, params, pool, cfg.plannedShares);
  const rew = analyzeReward(pool, comp.ourShare, cfg.plannedShares, comp.validationScore);
  const risk = analyzeRisk({ price, liquidity: liq, competition: comp, ttlMinutes: 360 });
  return scoreMarketIntelligence({
    marketId: "m1",
    question: "test?",
    book: bookA,
    price,
    liquidity: liq,
    competition: comp,
    reward: rew,
    risk,
    tapePrints: 50,
    cfg,
    nowMs: NOW,
  });
}

test("SCORER: sub-$1/day floor ⇒ AVOID, with the reason spelled out", () => {
  const mi = intelligenceFor(3, deepBook); // tiny pool split across deep competition
  assert.equal(mi.recommendation, "AVOID");
  assert.match(mi.recommendationReason, /floor/);
});

test("SCORER: weights are configurable — flipping them reorders markets", () => {
  const rewardHeavy = validateConfig({
    ...DEFAULT_INTELLIGENCE_CONFIG,
    weights: { reward: 0.7, liquidity: 0.06, competition: 0.06, capitalEfficiency: 0.06, risk: 0.06, spread: 0.06 },
  });
  const riskHeavy = validateConfig({
    ...DEFAULT_INTELLIGENCE_CONFIG,
    weights: { reward: 0.06, liquidity: 0.06, competition: 0.06, capitalEfficiency: 0.06, risk: 0.7, spread: 0.06 },
  });
  const a = intelligenceFor(800, deepBook, rewardHeavy);
  const b = intelligenceFor(800, deepBook, riskHeavy);
  assert.notEqual(a.marketQualityScore, b.marketQualityScore, "weights must matter");
});

test("SCORER: weight sets that don't sum to 1 are refused", () => {
  assert.throws(
    () =>
      validateConfig({
        ...DEFAULT_INTELLIGENCE_CONFIG,
        weights: { reward: 0.9, liquidity: 0.9, competition: 0, capitalEfficiency: 0, risk: 0, spread: 0 },
      }),
    /sum to 1/,
  );
});

test("RANKER: AVOID sinks below everything regardless of raw score", () => {
  const good = intelligenceFor(800, deepBook);
  const avoided = intelligenceFor(3, deepBook);
  const r = rankMarkets([avoided, good]);
  assert.equal(r.ranked[0].marketId, good.marketId);
  assert.ok(r.top10.length === 2 && r.safest.every((m) => m.recommendation !== "AVOID"));
});

// ── scanner end-to-end with fakes (DI, no DB, no network) ───────────────────

const fakeData: MarketDataPort = {
  getBook: async () => deepBook,
  getTape: async () => [print(0.5, 100, 30), print(0.51, 80, 10)],
  getTickSize: async () => 0.01,
};

test("SCANNER: analyzes injected candidates end-to-end and ranks them", async () => {
  const scanner = createMarketScanner({
    loadCandidates: async () => [
      {
        id: "m1",
        name: "Deep pool market",
        conditionId: "0x1",
        yesTokenId: YES,
        noTokenId: "tok_no",
        poolUsdPerDay: 800,
        maxSpread: 0.05,
        minSize: 5,
        midpoint: 0.51,
      },
    ],
    data: fakeData,
    config: { scanIntervalSec: 10 },
  });
  const report = await scanner.scan();
  assert.equal(report.analyzedCount, 1);
  assert.equal(report.ranked[0].question, "Deep pool market");
  assert.ok(report.ranked[0].analysisTimestamp > 0);
  assert.equal(report.scanIntervalSec, 10);
});

test("SCANNER: fresh() serves the cache inside the interval, rescans after", async () => {
  let t = 1_000_000;
  let loads = 0;
  const scanner = createMarketScanner({
    loadCandidates: async () => {
      loads++;
      return [];
    },
    data: fakeData,
    config: { scanIntervalSec: 5 },
    nowMs: () => t,
  });
  await scanner.fresh();
  await scanner.fresh(); // within 5s → cached
  assert.equal(loads, 1, "second call served from cache");
  t += 6_000;
  await scanner.fresh(); // interval elapsed → rescan
  assert.equal(loads, 2);
});

// Wrapped runner (no top-level await in the CJS test bundle).
(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.run();
      console.log(`  ok  ${t.name}`);
    } catch (e) {
      failed++;
      console.error(`  FAIL  ${t.name}\n        ${(e as Error).message}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  if (failed > 0) process.exit(1);
})();
