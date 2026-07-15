// Standalone runner — pins the Master Decision Engine's behavior, including the
// spec's own worked examples and the Professional Principle (anti-churn).
import { strict as assert } from "node:assert";
import {
  evaluateOrder,
  expectedValue,
  fillProbabilities,
  apportionOrderReward,
  DEFAULT_MASTER_CONFIG,
  type ActiveOrderInput,
} from "../../engine/master-decision";
import type { LiveBook, TradePrint } from "../market-data.server";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

const NOW = 90_000_000;
const YES = "tok_yes";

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

/** Baseline: our bid at 0.45, one tick behind the 0.46 touch. Ambient sell
 *  flow prints AT the touch — so improving into it carries real, measured fill
 *  risk, while our current level sees none. (A totally empty tape would make
 *  improvement free, and the engine would rightly climb.) */
const baseInput = (): ActiveOrderInput => ({
  orderId: "o1",
  side: "BUY",
  tokenId: YES,
  price: 0.45,
  size: 300,
  filled: 0,
  ageMs: 10 * 60_000,
  ttlMs: 6 * 60 * 60_000,
  placedQueue: 8000,
  book: book(
    [
      [0.46, 3000],
      [0.45, 5000],
      [0.44, 9000],
    ],
    [
      [0.48, 3000],
      [0.49, 6000],
    ],
  ),
  // 12 prints (clears the evidence gate) totalling ~12k shares at the touch.
  tape: Array.from({ length: 12 }, (_, i) => sell(0.46, 1000, 60 - i * 5)),
  mid: 0.47,
  rewardBand: 0.05,
  minSize: 50,
  tick: 0.01,
  orderRewardUsdPerDay: 6,
  poolUsdPerDay: 400,
  competingQMin: 5000,
  inventoryYes: 1000,
  inventoryNo: 980,
  flowIntoYesPerMin: 0,
  flowIntoNoPerMin: 0,
  bestAlternativeRewardPerDollar: null,
  nowMs: NOW,
});

// ── the pure sub-engines ────────────────────────────────────────────────────

test("EV formula: reward − trading loss − inventory − capital − risk (Engine 12)", () => {
  const ev = expectedValue({
    expectedRewardUsd: 2.0,
    fillProbability: 0.5,
    adverseLossUsd: 1.0,
    unhedgedShares: 20,
    unhedgedPenaltyPerShare: 0.01,
    capitalLockedUsd: 100,
    horizonDays: 0.25,
    capitalCostPerDay: 0.0001,
    riskScore0to100: 40,
    riskPenaltyScale: 0.002,
  });
  // 2 − 0.5 − 0.2 − 0.0025 − 40×0.002×100×0.25(=2) = −0.7025
  assert.ok(Math.abs(ev - -0.7025) < 1e-6, `got ${ev}`);
});

test("Fill probabilities: monotonic horizons, partial = any − full (Engine 6)", () => {
  const f = fillProbabilities({
    queueAhead: 600,
    sizeRemaining: 300,
    flowPerMin: 100,
    ttlRemainingMin: 8,
    snapshotsPerMinute: 1,
  });
  assert.ok(f.in30s <= f.in2min && f.in2min <= f.in5min);
  // ETA first = 6min, ETA full = 9min → within 8min TTL: any=1, full=8/9.
  assert.ok(Math.abs(f.fullWithinTtl - 8 / 9) < 1e-3);
  assert.ok(Math.abs(f.partialWithinTtl - (1 - 8 / 9)) < 1e-3);
});

test("Reward apportioning follows S(v,s)×size — closer + bigger earns more", () => {
  const shares = apportionOrderReward(
    [
      { dist: 0.01, size: 100 },
      { dist: 0.04, size: 100 },
    ],
    0.05,
    10,
  );
  assert.ok(shares[0] > shares[1]);
  assert.ok(Math.abs(shares[0] + shares[1] - 10) < 1e-6, "splits the whole pair reward");
});

// ── the decisions ───────────────────────────────────────────────────────────

test("CALM market, earning, EV>0 → KEEP (never churn a working quote)", () => {
  const r = evaluateOrder(baseInput());
  assert.equal(r.action, "KEEP");
  assert.ok(r.answers.rewardEligible);
  assert.ok(r.ev > 0);
  assert.equal(r.matrix.find((m) => m.metric === "Overall EV")?.value, "Positive");
});

test("SPEC Engine 3: small reward gain for huge fill risk → NOT WORTH IT, KEEP", () => {
  // Heavy sell flow prints exactly at the level ABOVE us (in the baseline
  // tape): improving one tick steps into the line of fire — fresh queue, hot
  // flow — for a modest reward bump. The engine must refuse.
  const input = baseInput();
  const r = evaluateOrder(input);
  assert.equal(r.action, "KEEP", r.reason);
  const improve = r.candidates.find((c) => c.label === "improve+1");
  const current = r.candidates.find((c) => c.label === "current")!;
  if (improve) {
    assert.ok(improve.fillProbability > current.fillProbability, "improving = more fill risk");
    assert.ok(improve.ev <= current.ev * (1 + DEFAULT_MASTER_CONFIG.modifyAdvantageMin));
  }
});

test("PROFESSIONAL PRINCIPLE: incumbent keeps its EARNED queue; a move re-queues at the back", () => {
  const input = baseInput();
  input.placedQueue = 500; // we've been in line a long time
  input.tape = [sell(0.45, 400, 5)]; // 400 of our 500 barrier consumed SINCE placement
  const r = evaluateOrder(input);
  const current = r.candidates.find((c) => c.label === "current")!;
  assert.equal(current.queueAhead, 100, "earned FIFO position = placed − consumed");
  const retreat = r.candidates.find((c) => c.label === "retreat-1");
  if (retreat) {
    assert.ok(
      retreat.queueAhead > current.queueAhead,
      "any reprice goes to the BACK of the displayed book",
    );
  }
});

test("OUT OF BAND → MODIFY re-centres to the current touch (Engine 1)", () => {
  const input = baseInput();
  // The market ran away UP: the book now trades 0.52/0.54 (mid 0.53) while our
  // bid was left behind at 0.45 — 8¢ out of a 5¢ band, earning nothing.
  input.book = book(
    [
      [0.52, 3000],
      [0.51, 5000],
    ],
    [
      [0.54, 3000],
      [0.55, 6000],
    ],
  );
  input.mid = 0.53;
  const r = evaluateOrder(input);
  assert.equal(r.action, "MODIFY", r.reason);
  assert.match(r.reason, /outside band/);
  assert.ok(
    r.newPrice != null && Math.abs(input.mid - r.newPrice) < input.rewardBand,
    "new price is back inside the reward band",
  );
});

test("TTL expired → CANCEL", () => {
  const input = baseInput();
  input.ageMs = input.ttlMs + 1;
  const r = evaluateOrder(input);
  assert.equal(r.action, "CANCEL");
  assert.match(r.reason, /TTL/);
});

test("OPPORTUNITY COST: negative EV + capital demonstrably better elsewhere → CANCEL", () => {
  const input = baseInput();
  // Make the incumbent clearly negative: tiny reward, hot flow at our level.
  input.orderRewardUsdPerDay = 0.05;
  input.placedQueue = 50;
  input.tape = [sell(0.45, 5000, 10), sell(0.44, 5000, 5)];
  input.bestAlternativeRewardPerDollar = 0.05; // vastly better than ours
  const r = evaluateOrder(input);
  assert.equal(r.action, "CANCEL", r.reason);
  assert.match(r.reason, /reallocate|EV/);
  assert.ok(r.answers.betterMarketAvailable);
});

test("OPPORTUNITY COST: better market but incumbent EV is POSITIVE → stay put", () => {
  const input = baseInput();
  input.bestAlternativeRewardPerDollar = 1; // absurdly good elsewhere
  const r = evaluateOrder(input);
  assert.ok(r.answers.betterMarketAvailable);
  assert.equal(r.action, "KEEP", "profitable quotes are not abandoned mid-life");
});

test("INVENTORY: imbalance is flagged and forecast projects measured flow (Engines 7–8)", () => {
  const input = baseInput();
  input.inventoryYes = 12000;
  input.inventoryNo = 2000;
  input.flowIntoYesPerMin = 20;
  const r = evaluateOrder(input);
  assert.equal(r.answers.inventoryRisk, "high");
  assert.equal(r.answers.inventoryBalanced, false);
  assert.ok(r.answers.forecastYes15m > 12000, "forecast adds measured inflow");
});

test("COMPETITION: growth vs previous observation is reported (Engine 9)", () => {
  const input = baseInput();
  input.prev = {
    displayedQueueAhead: 1000,
    competingQMin: 3000,
    atMs: NOW - 5 * 60_000,
  };
  const r = evaluateOrder(input);
  assert.ok(r.answers.competitionIncreased, "5000 > 3000×1.05");
  assert.ok(r.answers.queueGrowthPerMin !== 0);
});

test("ANTI-CHURN: a young quote is never modified, however tempting", () => {
  // 2 minutes old, silent at our level, big reward one tick up — the exact
  // shape that caused live place/cancel flapping every 5 seconds. Must KEEP.
  const input = baseInput();
  input.ageMs = 2 * 60_000;
  input.tape = Array.from({ length: 12 }, (_, i) => sell(0.42, 100, 60 - i * 4)); // evidence, but away
  const r = evaluateOrder(input);
  assert.equal(r.action, "KEEP", r.reason);
});

test("EVIDENCE: improving on a silent tape is refused — silence is not safety", () => {
  // Well-rested (60min), and with no observed flow the improve candidate's EV
  // looks like free money. The evidence gate must refuse the speculation.
  const input = baseInput();
  input.ageMs = 60 * 60_000;
  input.tape = [sell(0.42, 50, 30)]; // 1 print — nowhere near evidence
  const r = evaluateOrder(input);
  assert.equal(r.action, "KEEP", r.reason);
  const improve = r.candidates.find((c) => c.label === "improve+1");
  assert.ok(
    improve && improve.ev > r.ev,
    "the temptation must be real for this test to mean anything",
  );
});

test("ANTI-FLAP: out-of-band re-centre respects its cooldown", () => {
  const input = baseInput();
  input.ageMs = 60_000; // 1 min — inside the 2-min recenter cooldown
  input.book = book([[0.52, 3000]], [[0.54, 3000]]);
  input.mid = 0.53; // 8c out of a 5c band
  const r = evaluateOrder(input);
  assert.equal(r.action, "KEEP");
  assert.match(r.reason, /cooling/);
});

test("DECISION MATRIX: all ten spec rows present with weights", () => {
  const r = evaluateOrder(baseInput());
  const metrics = r.matrix.map((m) => m.metric);
  for (const m of [
    "Reward Eligibility",
    "Queue Position",
    "Fill Probability",
    "Expected Reward",
    "Expected Trading Loss",
    "Inventory Risk",
    "Capital Efficiency",
    "Competition",
    "Quote Lifetime",
    "Overall EV",
  ]) {
    assert.ok(metrics.includes(m), `matrix missing ${m}`);
  }
  assert.equal(r.matrix.find((m) => m.metric === "Overall EV")?.weight, "Critical");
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
