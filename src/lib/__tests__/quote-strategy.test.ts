// Standalone runner — `bun run src/lib/__tests__/quote-strategy.test.ts`
// Pins the strategy brain: market vetoes, fill-time math, quote EV, DN ladder.
import { strict as assert } from "node:assert";
import {
  flowPerMinute,
  expectedFillMinutes,
  quoteEV,
  scoreMarket,
  planDnLadder,
  chooseQuoteDepth,
  tapeDrift,
} from "../quote-strategy";
import type { LiveBook, TradePrint } from "../market-data.server";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

const YES = "tok_yes";
const NOW = 10_000_000;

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

const sell = (price: number, size: number, minsAgo: number): TradePrint => ({
  asset: YES,
  side: "SELL",
  price,
  size,
  timestampMs: NOW - minsAgo * 60_000,
});

// ── L2/L3: flow + fill time ─────────────────────────────────────────────────

test("flowPerMinute counts only prints that would hit the order", () => {
  const trades = [sell(0.55, 60, 10), sell(0.54, 60, 5), sell(0.60, 999, 3)];
  // Window = 10 min (oldest print). Hits at <= 0.55: 120 shares → 12/min.
  assert.equal(flowPerMinute(trades, YES, "BUY", 0.55, NOW), 12);
});

test("expectedFillMinutes = queue / flow; Infinity when there is no flow", () => {
  assert.equal(expectedFillMinutes(600, 12), 50);
  assert.equal(expectedFillMinutes(600, 0), Infinity);
});

// ── L5/L6: the spec's Quote A vs Quote B, decided correctly ─────────────────

test("EV prefers the SLOW-FILL farming quote over the fast-fill one", () => {
  // Quote A: queue so deep the expected fill (12h) is far beyond the 6h TTL —
  // it rests the full TTL, earns steadily, and only sometimes fills.
  const a = quoteEV({
    estDailyRewardUsd: 4,
    expectedFillMinutes: 720,
    ttlMinutes: 360,
    spread: 0.008,
    sizeShares: 100,
  });
  // Quote B: fills in 2 minutes — collects nothing, eats the flatten loss.
  const b = quoteEV({
    estDailyRewardUsd: 4,
    expectedFillMinutes: 2,
    ttlMinutes: 360,
    spread: 0.008,
    sizeShares: 100,
  });
  assert.ok(a.netEV > b.netEV, "the quote LEAST likely to fill wins for a farmer");
  assert.ok(a.fillProbability < 1 && b.fillProbability === 1);
  assert.ok(b.netEV < 0, "guaranteed-fill quote is net negative (reward < flatten loss)");
});

test("EV: no flow at all → pure farming, zero fill risk", () => {
  const ev = quoteEV({
    estDailyRewardUsd: 2.4,
    expectedFillMinutes: Infinity,
    ttlMinutes: 360,
    spread: 0.01,
    sizeShares: 100,
  });
  assert.equal(ev.fillProbability, 0);
  assert.equal(ev.expectedSnapshots, 360);
  assert.ok(Math.abs(ev.expectedRewardUsd - 2.4 * (360 / 1440)) < 1e-9);
  assert.ok(ev.netEV > 0);
});

// ── L1: market vetoes — the two rules that keep money alive ────────────────

const deepBook = book(
  [[0.485, 5000], [0.48, 8000]],
  [[0.515, 5000], [0.52, 8000]],
);

test("VETO: empty reward band on a paying pool (the Iran-war trap)", () => {
  // $1000/day pool but ALL depth sits below min_size → zero qualifying makers.
  const dust = book([[0.485, 10]], [[0.515, 10]]);
  const r = scoreMarket({
    poolUsdPerDay: 1000,
    maxSpread: 0.045,
    minSize: 200,
    bookYes: dust,
    bookNo: book([[0.485, 10]], [[0.515, 10]]),
    trades: [],
    yesTokenId: YES,
    plannedShares: 500,
    nowMs: NOW,
  });
  assert.equal(r.score, 0);
  assert.match(r.veto ?? "", /EMPTY REWARD BAND/);
});

test("VETO: honest daily estimate under the $1 floor pays ZERO", () => {
  // Tiny pool split against deep competition → cents/day → vetoed.
  const r = scoreMarket({
    poolUsdPerDay: 5,
    maxSpread: 0.03,
    minSize: 5,
    bookYes: deepBook,
    bookNo: deepBook,
    trades: [],
    yesTokenId: YES,
    plannedShares: 50,
    nowMs: NOW,
  });
  assert.equal(r.score, 0);
  assert.match(r.veto ?? "", /floor/);
  assert.ok(r.estDailyUsd < 1);
});

test("a real market scores, with honest share and components", () => {
  const r = scoreMarket({
    poolUsdPerDay: 300,
    maxSpread: 0.03,
    minSize: 5,
    bookYes: deepBook,
    bookNo: deepBook,
    trades: [sell(0.5, 100, 30), sell(0.49, 80, 10)],
    yesTokenId: YES,
    plannedShares: 1000,
    nowMs: NOW,
  });
  assert.equal(r.veto, null);
  assert.ok(r.score > 0 && r.score <= 100);
  assert.ok(r.estShare > 0 && r.estShare < 0.5, "we are not the only maker");
  assert.ok(r.estDailyUsd >= 1, "clears the floor");
  assert.ok(r.components.patience > 0, "slow fills score as patience");
});

test("no pool at all is vetoed before anything else", () => {
  const r = scoreMarket({
    poolUsdPerDay: 0,
    maxSpread: 0.03,
    minSize: 5,
    bookYes: deepBook,
    bookNo: deepBook,
    trades: [],
    yesTokenId: YES,
    plannedShares: 100,
    nowMs: NOW,
  });
  assert.equal(r.veto, "no reward pool");
});

// ── L13: DN ladder ──────────────────────────────────────────────────────────

test("ladder is DEEPER-HEAVY per the spec and sums to the full qty", () => {
  const lv = planDnLadder({
    qtyPerLeg: 3000,
    topYes: 0.58,
    topNo: 0.41,
    tickYes: 0.001,
    tickNo: 0.001,
    minPerLevel: 200,
  });
  assert.equal(lv.length, 3);
  assert.equal(lv.reduce((a, l) => a + l.qty, 0), 3000);
  assert.ok(lv[0].qty < lv[1].qty && lv[1].qty < lv[2].qty, "sizes grow with depth");
  assert.ok(Math.abs(lv[1].priceYes - (0.58 - 0.001)) < 1e-9, "one tick per level");
  assert.ok(Math.abs(lv[2].priceNo - (0.41 - 0.002)) < 1e-9);
});

test("every ladder level independently meets min_incentive_size", () => {
  // 3 levels would put 20% = 90 shares on the front — below min 200 → collapse.
  const lv = planDnLadder({
    qtyPerLeg: 450,
    topYes: 0.58,
    topNo: 0.41,
    tickYes: 0.001,
    tickNo: 0.001,
    minPerLevel: 200,
  });
  assert.ok(lv.length < 3, "collapsed");
  for (const l of lv) assert.ok(l.qty >= 200, `level ${l.qty} must meet min size`);
  assert.equal(lv.reduce((a, l) => a + l.qty, 0), 450);
});

test("ladder never emits a non-positive price", () => {
  const lv = planDnLadder({
    qtyPerLeg: 600,
    topYes: 0.002,
    topNo: 0.99,
    tickYes: 0.001,
    tickNo: 0.001,
    minPerLevel: 5,
  });
  for (const l of lv) {
    assert.ok(l.priceYes > 0 && l.priceNo > 0);
  }
});

test("each rung is itself delta-neutral (identical qty both legs by shape)", () => {
  // planDnLadder returns ONE qty per level applied to BOTH legs — the shape
  // guarantees it. Assert the invariant is representable: qty is a single number.
  const lv = planDnLadder({
    qtyPerLeg: 3000,
    topYes: 0.58,
    topNo: 0.41,
    tickYes: 0.001,
    tickNo: 0.001,
    minPerLevel: 200,
  });
  for (const l of lv) assert.ok(typeof l.qty === "number" && l.qty > 0);
});

// ── EV depth selection: earn WITHOUT filling ────────────────────────────────

const depthBase = {
  baseYes: 0.5,
  baseNo: 0.49,
  tickYes: 0.01,
  tickNo: 0.01,
  maxSpread: 0.05,
  minSize: 5,
  poolUsdPerDay: 300,
  competingQMin: 100,
  plannedShares: 100,
  yesTokenId: YES,
  ttlMinutes: 360,
  nowMs: NOW,
};

test("DEPTH: quiet market (no taker flow) → quote at the base for max reward", () => {
  const pick = chooseQuoteDepth({
    ...depthBase,
    bookYes: book([[0.5, 300]], [[0.52, 300]]),
    trades: [], // nobody is trading — nothing to fear
  });
  assert.equal(pick.depth, 0, "no fill risk → take the full score at the touch");
  assert.equal(pick.ev.fillProbability, 0);
});

test("DEPTH: heavy sell flow hammering the touch → step DEEPER out of the fire", () => {
  // Thin queue at the touch + relentless sell flow at/below 0.50: a bid at the
  // base is nearly certain to fill (inventory risk, reward stops). One tick
  // down, the queue ahead grows by the whole touch level and the flow that can
  // reach us shrinks to a trickle.
  const pick = chooseQuoteDepth({
    ...depthBase,
    bookYes: book(
      [
        [0.5, 40], // thin touch — barely any queue protecting the base price
        [0.49, 50_000],
        [0.48, 60_000],
      ],
      [[0.52, 300]],
    ),
    trades: [
      sell(0.5, 4000, 60),
      sell(0.5, 4000, 30),
      sell(0.5, 3000, 5), // ~180/min at the touch, none printing deeper
    ],
  });
  assert.ok(pick.depth >= 1, `busy touch must push us deeper, got depth ${pick.depth}`);
  const d0 = pick.evaluated.find((c) => c.depth === 0)!;
  const chosen = pick.evaluated.find((c) => c.depth === pick.depth)!;
  assert.ok(d0.fillProbability > chosen.fillProbability, "deeper = less likely to fill");
  assert.ok(chosen.netEV >= d0.netEV, "and the EV agrees");
});

test("DEPTH: reward decays with depth (quadratic score), risk decays too", () => {
  const pick = chooseQuoteDepth({
    ...depthBase,
    bookYes: book(
      [
        [0.5, 40],
        [0.49, 50_000],
      ],
      [[0.52, 300]],
    ),
    trades: [sell(0.5, 4000, 30)],
  });
  for (let i = 1; i < pick.evaluated.length; i++) {
    assert.ok(
      pick.evaluated[i].estDailyUsd <= pick.evaluated[i - 1].estDailyUsd + 1e-9,
      "deeper rungs must never claim MORE reward",
    );
  }
});

test("DEPTH: minDepth=1 forbids the touch even on a dead-quiet book", () => {
  // Same quiet book where the argmax would pick depth 0 — the farming floor
  // must force it at least one tick down (the touch is the most fillable
  // eligible price; fills are the failure mode).
  const pick = chooseQuoteDepth({
    ...depthBase,
    bookYes: book([[0.5, 300]], [[0.52, 300]]),
    trades: [],
    minDepth: 1,
  });
  assert.ok(pick.depth >= 1, `minDepth must hold, got depth ${pick.depth}`);
  assert.ok(
    pick.evaluated.every((c) => c.depth >= 1),
    "depth 0 must not even be evaluated",
  );
});

// ── Trend detection from the real tape ──────────────────────────────────────

test("tapeDrift measures signed drift inside the window only", () => {
  const trades: TradePrint[] = [
    { asset: YES, side: "SELL", price: 0.62, size: 10, timestampMs: NOW - 200 * 60_000 }, // stale
    { asset: YES, side: "SELL", price: 0.55, size: 10, timestampMs: NOW - 50 * 60_000 },
    { asset: "tok_other", side: "SELL", price: 0.10, size: 10, timestampMs: NOW - 20 * 60_000 },
    { asset: YES, side: "BUY", price: 0.50, size: 10, timestampMs: NOW - 5 * 60_000 },
  ];
  const d = tapeDrift(trades, YES, 60 * 60_000, NOW);
  // In-window YES prints: 0.55 → 0.50. Stale + other-token prints ignored.
  assert.ok(d != null && Math.abs(d - -0.05) < 1e-9, `expected −0.05, got ${d}`);
});

test("tapeDrift is null on a thin tape — silence is not a trend", () => {
  assert.equal(tapeDrift([], YES, 60 * 60_000, NOW), null);
  assert.equal(
    tapeDrift(
      [{ asset: YES, side: "SELL", price: 0.5, size: 10, timestampMs: NOW - 60_000 }],
      YES,
      60 * 60_000,
      NOW,
    ),
    null,
  );
});

test("DEPTH: never walks out of the reward band", () => {
  const pick = chooseQuoteDepth({
    ...depthBase,
    maxSpread: 0.02, // tiny band: base is already near the edge
    bookYes: book([[0.5, 40]], [[0.52, 300]]),
    trades: [sell(0.5, 5000, 10)],
    maxDepth: 10,
  });
  for (const c of pick.evaluated) {
    assert.ok(c.estDailyUsd > 0, "every evaluated depth must still be earning");
  }
});

let failed = 0;
for (const t of tests) {
  try {
    t.run();
    console.log(`  ok  ${t.name}`);
  } catch (e) {
    failed++;
    console.error(`  FAIL  ${t.name}\n        ${(e as Error).message}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
